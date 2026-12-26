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

// 后台网关没有可见的父窗口。用置顶的透明窗体承载选择器，避免对话框留在浏览器后方。
// 初始目录只使用上次已验证的本机路径，不把路径拼入命令行。
async function pickLibrary(current){
  const script=`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $owner=New-Object System.Windows.Forms.Form
    $owner.StartPosition='CenterScreen'
    $owner.ShowInTaskbar=$true
    $owner.Text='Claude Gateway'
    $owner.Opacity=0
    $owner.TopMost=$true
    $dialog=New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description='请选择包含 _meta.json 的 Claude 配置目录（configLibrary）'
    $dialog.ShowNewFolderButton=$false
    if($env:GATEWAY_PICKER_START){$dialog.SelectedPath=$env:GATEWAY_PICKER_START}
    try {
      $owner.Show()
      $owner.Activate()
      if($dialog.ShowDialog($owner) -eq 'OK'){[Console]::Write($dialog.SelectedPath)}
    } finally {$dialog.Dispose();$owner.Dispose()}
  `;
  const {stdout}=await run(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-STA','-NonInteractive','-Command',script],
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
