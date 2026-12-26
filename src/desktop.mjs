import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { legacyPort, managedPort } from './ports.mjs';

const run = promisify(execFile);
async function desktopRunning(){
  // 进程检查失败时禁止写入。独立的同名 CLI 也会保守地阻止同步。
  const {stdout}=await run(join(process.env.SystemRoot,'System32','tasklist.exe'),
    ['/FO','CSV','/NH'],{windowsHide:true,timeout:5000});
  if(!/^"[^"]+","\d+"/m.test(stdout))throw Error();
  return /^"claude\.exe",/im.test(stdout);
}

async function regularFile(path){
  const stat=await lstat(path);
  if(!stat.isFile() || stat.nlink!==1 || stat.size>1024*1024)throw Error();
  return readFile(path);
}

// 只读指定目录，不递归搜索用户文件。拒绝软链接、目录联接和非本地路径。
async function inspect(library){
  try{
    if(typeof library!=='string'||!isAbsolute(library)||/^[\\/]{2}/.test(library)||
       (process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(library)))return {status:'manual'};
    if(!(await lstat(library)).isDirectory() ||
       (await realpath(library)).toLowerCase()!==resolve(library).toLowerCase())return {status:'manual'};
    const index=join(library,'_meta.json');
    const meta=await regularFile(index);
    const {entries,appliedId}=JSON.parse(meta);
    const matches=entries.filter(e=>e.name==='OpenRouter-Free');
    if(!matches.length)return {status:'missing'};
    if(matches.length!==1 || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(matches[0].id))
      return {status:'manual'};
    if(matches[0].id!==appliedId)return {status:'inactive'};
    const file=join(library,appliedId+'.json');
    const bytes=await regularFile(file);
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const profile=JSON.parse(text);
    const url=profile.inferenceGatewayBaseUrl;
    const old=Number(/^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url)?.[1]);
    if(profile.inferenceProvider!=='gateway'||profile.inferenceCredentialKind!=='static'||
       (!managedPort(old)&&old!==legacyPort))return {status:'manual'};

    // 限定唯一的原始 URL 字段，避免序列化改写大整数、转义、密钥或其他设置。
    const fields=[...text.matchAll(/"inferenceGatewayBaseUrl"\s*:\s*"http:\/\/127\.0\.0\.1:(\d+)"/g)];
    if(fields.length!==1 || Number(fields[0][1])!==old)return {status:'manual'};
    const pos=fields[0].index+fields[0][0].length-1-fields[0][1].length;
    return {library,index,meta,file,bytes,text,pos,old,length:fields[0][1].length};
  }catch(error){return {status:error.code==='ENOENT'?'missing':'manual'};}
}

async function applyPort(port,profile,running){
  if(profile.status)return {status:profile.status};
  const {library,index,meta,file,bytes,text,pos,old,length}=profile;
  if(old===port)return {status:'matched',port};
  try{
    const next=text.slice(0,pos)+port+text.slice(pos+length);
    if(JSON.parse(next).inferenceGatewayBaseUrl!=='http://127.0.0.1:'+port)return {status:'manual'};
    if(await running())return {status:'pending',port:old};
    const temp=join(library,'.gateway-'+randomUUID()+'.tmp');
    try{
      await writeFile(temp,next,{flag:'wx',mode:0o600});
      if(await running() || !(await regularFile(index)).equals(meta) || !(await regularFile(file)).equals(bytes))
        return {status:'changed'};
      await rename(temp,file);
      if(!(await regularFile(file)).equals(Buffer.from(next)))return {status:'changed'};
      return {status:'updated',port};
    }finally{await unlink(temp).catch(()=>{});}
  }catch(error){return {status:error.code==='ENOENT'?'missing':'manual'};}
}

// 仅枚举 Claude 应用包名和固定候选路径，保留 Windows 本地与漫游数据布局。
async function candidates({LOCALAPPDATA:local,APPDATA:roaming}){
  const roots=[local,roaming].filter(Boolean);
  if(local){
    const packages=join(local,'Packages');
    const entries=await readdir(packages,{withFileTypes:true}).catch(error=>{
      if(error.code==='ENOENT')return [];
      throw error;
    });
    for(const entry of entries){
      if(!entry.isDirectory()||!/^Claude_[a-z0-9]+$/i.test(entry.name))continue;
      const cache=join(packages,entry.name,'LocalCache');
      roots.push(join(cache,'Local'),join(cache,'Roaming'));
    }
  }
  const paths=new Map();
  for(const root of roots)for(const app of ['Claude-3p','Claude']){
    const path=join(root,app,'configLibrary');
    paths.set(path.toLowerCase(),path);
  }
  return [...paths.values()];
}

async function detect(env){
  const results=await Promise.all((await candidates(env)).map(inspect));
  const valid=results.filter(item=>!item.status);
  if(valid.length>1)return {status:'ambiguous'};
  return valid[0]??results.find(item=>item.status==='manual')??
    results.find(item=>item.status==='inactive')??{status:'missing'};
}

// 只返回有限状态和端口。配置、路径、解析异常和密钥均不得进入日志或响应。
export async function syncDesktop(port,library,running=desktopRunning){
  if(!managedPort(port))return {status:'unsupported'};
  return applyPort(port,await inspect(library),running);
}

// 调用 Windows 通用打开对话框的文件夹模式。路径只通过环境变量传入，浏览器不能指定写入位置。
async function pickLibrary(current){
  const script=`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class GatewayFolderPicker {
    // IFileDialog 的 COM 方法必须按系统接口顺序声明，保留未用的方法槽。
    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex();
        void Advise(); void Unadvise();
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder();
        void SetFolder(IShellItem item);
        void GetFolder(); void GetCurrentSelection(); void SetFileName(); void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel();
        void GetResult(out IShellItem result);
    }
    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(); void GetParent();
        void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

    public static string Choose(IntPtr owner,string start) {
        var dialog=(IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7")));
        const uint PickFolders=0x20, ForceFileSystem=0x40, PathMustExist=0x800, DontAddToRecent=0x2000000;
        uint options;
        dialog.GetOptions(out options);
        dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist | DontAddToRecent);
        dialog.SetTitle("选择配置目录 · Claude Gateway");
        dialog.SetOkButtonLabel("选择文件夹");
        var iid=typeof(IShellItem).GUID;
        IShellItem folder;
        if(!String.IsNullOrEmpty(start) && SHCreateItemFromParsingName(start,IntPtr.Zero,ref iid,out folder)==0)
            dialog.SetFolder(folder);
        int result=dialog.Show(owner);
        if(result==unchecked((int)0x800704C7))return null;
        Marshal.ThrowExceptionForHR(result);
        dialog.GetResult(out folder);
        string path;
        folder.GetDisplayName(0x80058000,out path); // SIGDN_FILESYSPATH
        return path;
    }
}
'@
    # 后台进程没有前台窗口，使用透明的置顶宿主。
    $owner=New-Object System.Windows.Forms.Form
    $owner.StartPosition='CenterScreen'
    $owner.Opacity=0
    $owner.ShowInTaskbar=$false
    $owner.TopMost=$true
    try {
      $owner.Show()
      $owner.Activate()
      [Console]::Write([GatewayFolderPicker]::Choose($owner.Handle,$env:GATEWAY_PICKER_START))
    } finally {$owner.Dispose()}
  `;
  const {stdout}=await run(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-STA','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:120000,env:{...process.env,GATEWAY_PICKER_START:current||''}});
  return stdout;
}

// 目录选择与端口写入分开。手动目录失效时不自动切换到另一份配置。
export function desktopManager({
  env=process.env, preference=fileURLToPath(new URL('../config/desktop.local.json',import.meta.url)),
  pick=pickLibrary, running=desktopRunning
}={}){
  let current;
  return async (port,action='sync')=>{
    if(!managedPort(port)||(!env.LOCALAPPDATA&&!env.APPDATA))return {status:'unsupported'};
    let mode='auto';
    try{
      let profile;
      if(action==='choose'){
        let library;
        try{library=await pick(current)}
        catch(error){return {notice:error.killed?'pickerTimeout':'pickerError'}}
        if(!library)return {notice:'cancelled'};
        profile=await inspect(library);
        if(profile.status)return {notice:'invalid'};
        const temp=preference+'.'+randomUUID()+'.tmp';
        try{
          await writeFile(temp,JSON.stringify({library})+'\n',{flag:'wx',mode:0o600});
          await rename(temp,preference);
        }finally{await unlink(temp).catch(()=>{});}
        mode='custom';
      }else{
        if(action==='auto')await unlink(preference).catch(error=>{if(error.code!=='ENOENT')throw error});
        let saved;
        try{saved=await regularFile(preference)}
        catch(error){if(error.code!=='ENOENT')throw error}
        if(saved){
          mode='custom';
          profile=await inspect(JSON.parse(saved).library);
        }else profile=await detect(env);
      }
      // 不返回配置内容或候选目录列表。仅展示通过配置校验的唯一目录。
      current=profile.library;
      if(profile.status)return {mode,status:profile.status};
      const result=action==='sync'?await applyPort(port,profile,running):
        {status:profile.old===port?'matched':'ready',port:profile.old};
      return {mode,library:current,...result};
    }catch{
      if(action==='choose')return {notice:'saveError'};
      current=undefined;
      return {mode,status:'manual'};
    }
  };
}
