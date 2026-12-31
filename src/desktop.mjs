import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { childEnvironment } from './credentials.mjs';
import { legacyPort, managedPort } from './ports.mjs';
import { managedModels } from './routes.mjs';

const run = promisify(execFile);
// Check the client end of this still-open loopback connection. Neither a
// browser header nor a PID supplied by a caller proves Windows account identity.
export async function sameWindowsUser(socket,signal){
  if(process.platform!=='win32'||socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1'||
      !Number.isInteger(socket.localPort)||!Number.isInteger(socket.remotePort))return false;
  const script=`
    $ErrorActionPreference='Stop'
    $connections=@(Get-NetTCPConnection -State Established -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -LocalPort $env:GATEWAY_CLIENT_PORT -RemotePort $env:GATEWAY_SERVER_PORT)
    if ($connections.Count -ne 1) {exit 1}
    $client=Get-CimInstance Win32_Process -Filter ("ProcessId=" + $connections[0].OwningProcess)
    if ($client.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId) {exit 0}
    $owner=Invoke-CimMethod -InputObject $client -MethodName GetOwnerSid
    if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
      [Console]::Write('matched')
    }
  `;
  const {stdout}=await run(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:20000,signal,env:{...childEnvironment(),
      GATEWAY_CLIENT_PORT:String(socket.remotePort),GATEWAY_SERVER_PORT:String(socket.localPort)}});
  return stdout==='matched'&&!socket.destroyed;
}

let lastClaudePid;
async function desktopRunning(){
  // Signal 0 only checks existence. A cached PID can delay an update, never
  // authorize one. Confirm absence with a fresh Windows query before writing.
  if(lastClaudePid){
    try{process.kill(lastClaudePid,0);return true}catch{lastClaudePid=undefined}
  }
  // A CLI with the same executable name also blocks updates. Avoid listing
  // every process on each retry, and fail closed on a missing/invalid result.
  const script=`$ErrorActionPreference='Stop'
    $matchesByName=[Diagnostics.Process]::GetProcessesByName('claude')
    if($matchesByName.Length){[Console]::Write($matchesByName[0].Id)}else{[Console]::Write('0')}`;
  const {stdout}=await run(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000,env:childEnvironment()});
  if(!/^\d+$/.test(stdout))throw Error();
  lastClaudePid=Number(stdout);
  return lastClaudePid!==0;
}

// Bound reads before parsing. A hard-linked file might also be used outside
// the selected library, so it is never eligible for automatic replacement.
async function regularFile(path){
  const stat=await lstat(path);
  if(!stat.isFile() || stat.nlink!==1 || stat.size>1024*1024)throw Error();
  return readFile(path);
}

// Inspect only the specified directory. Reject links, junctions and UNC paths.
async function inspect(library,multi=false){
  try{
    if(typeof library!=='string'||!isAbsolute(library)||/^[\\/]{2}/.test(library)||
       (process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(library)))return {status:'manual'};
    if(!(await lstat(library)).isDirectory() ||
       (await realpath(library)).toLowerCase()!==resolve(library).toLowerCase())return {status:'manual'};
    const index=join(library,'_meta.json');
    const meta=await regularFile(index);
    const {entries,appliedId}=JSON.parse(meta);
    // The display name selects a profile and appliedId confirms it is active.
    // Never rewrite a similarly named profile in an inactive library.
    const matches=entries.filter(e=>e.name===(multi?'Claude-Gateway':'OpenRouter-Free'));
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
    const kind=profile.inferenceCredentialKind;
    if(profile.inferenceProvider!=='gateway'||(kind!=='static'&&!(multi&&kind==='helper-script'))||
       (!managedPort(old)&&old!==legacyPort))return {status:'manual'};

    // Replace only the unique port substring to preserve large numbers, escapes, credentials and formatting.
    // Require one literal match whose digits agree with the parsed value. Ambiguous
    // or escaped representations need manual review to preserve unrelated bytes.
    const fields=[...text.matchAll(/"inferenceGatewayBaseUrl"\s*:\s*"http:\/\/127\.0\.0\.1:(\d+)"/g)];
    if(fields.length!==1 || Number(fields[0][1])!==old)return {status:'manual'};
    const pos=fields[0].index+fields[0][0].length-1-fields[0][1].length;
      return {library,index,meta,file,bytes,text,pos,old,length:fields[0][1].length,models:profile.inferenceModels};
  }catch(error){return {status:error.code==='ENOENT'?'missing':'manual'};}
}

// Only generated lists contain these flat, bracket-free strings. Edit the
// exact array span so escapes, secrets and large numbers elsewhere survive.
function replaceModels(text,models) {
  const before=JSON.parse(text);
  const value=JSON.stringify(models);
  let next;
  if(!Object.hasOwn(before,'inferenceModels')){
    const end=text.lastIndexOf('}');
    next=text.slice(0,end)+',"inferenceModels":'+value+text.slice(end);
  }else{
    const fields=[...text.matchAll(/"inferenceModels"\s*:\s*/g)];
    if(fields.length!==1)throw Error();
    const start=fields[0].index+fields[0][0].length;
    const end=text.indexOf(']',start)+1;
    if(!isDeepStrictEqual(JSON.parse(text.slice(start,end)),before.inferenceModels))throw Error();
    next=text.slice(0,start)+value+text.slice(end);
  }
  if(!isDeepStrictEqual(JSON.parse(next),{...before,inferenceModels:models}))throw Error();
  return next;
}

async function applyProfile(port,profile,running,models){
  if(profile.status)return {status:profile.status};
  const {library,index,meta,file,bytes,text,pos,old,length}=profile;
  if(old===port&&!models)return {status:'matched',port};
  try{
    let next=text.slice(0,pos)+port+text.slice(pos+length);
    if(models)next=replaceModels(next,models);
    if(Buffer.byteLength(next)>1024*1024||JSON.parse(next).inferenceGatewayBaseUrl!=='http://127.0.0.1:'+port)return {status:'manual'};
    if(await running())return {status:'pending',port:old};
    // Claude can start or change profiles while we stage the edit. Recheck
    // both the active profile index and its exact bytes just before rename.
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

// Check fixed local, roaming and package locations without scanning user files recursively.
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
  // Cache roots can overlap. Deduplicate Windows paths before counting valid libraries.
  const paths=new Map();
  for(const root of roots)for(const app of ['Claude-3p','Claude']){
    const path=join(root,app,'configLibrary');
    paths.set(path.toLowerCase(),path);
  }
  return [...paths.values()];
}

// Multiple valid installations require an explicit choice. Directory order
// alone cannot tell us which instance the user intends to configure.
async function detect(env,multi){
  const results=await Promise.all((await candidates(env)).map(library=>inspect(library,multi)));
  const valid=results.filter(item=>!item.status);
  if(valid.length>1)return {status:'ambiguous'};
  return valid[0]??results.find(item=>item.status==='manual')??
    results.find(item=>item.status==='inactive')??{status:'missing'};
}

// Return only status and port. Never expose profile contents, parser errors or credentials.
export async function syncDesktop(port,library,running=desktopRunning){
  if(!managedPort(port))return {status:'unsupported'};
  return applyProfile(port,await inspect(library),running);
}

// Use the Windows file dialog in folder mode. The browser cannot provide a filesystem path.
export function pickProject(language){
  return pickLibrary('',language,true);
}

async function pickLibrary(current,language,project=false){
  const file=language==='zh-CN'?'zh-CN.json':'en.json';
  const labels=JSON.parse(await readFile(new URL('./dashboard/locales/'+file,import.meta.url),'utf8'));
  const script=`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class GatewayFolderPicker {
    // Keep these COM slots in IFileDialog order, including all unused methods.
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
        dialog.SetTitle(Environment.GetEnvironmentVariable("GATEWAY_PICKER_TITLE"));
        dialog.SetOkButtonLabel(Environment.GetEnvironmentVariable("GATEWAY_PICKER_OK"));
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
    # Use a transparent topmost owner because the background process has no foreground window.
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
  // Keep translated text and paths out of the script source. Only the fixed
  // script is encoded for PowerShell, and the selected path returns via stdout.
  const {stdout}=await run(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-STA','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:120000,env:{...childEnvironment(),GATEWAY_PICKER_START:current||'',
      GATEWAY_PICKER_TITLE:project?labels.approvalPick:labels.pickerTitle,GATEWAY_PICKER_OK:labels.pickerOk}});
  return stdout;
}

// Selecting a folder does not update the port. Never fall back if the saved folder becomes invalid.
export function desktopManager({
  env=process.env, preference=fileURLToPath(new URL('../config/desktop.local.json',import.meta.url)),
  pick=pickLibrary, running=desktopRunning, multi=false
}={}){
  let current;
  return async (port,action='sync',language='en',models)=>{
    if(!managedPort(port)||(!env.LOCALAPPDATA&&!env.APPDATA))return {status:'unsupported'};
    let mode='auto';
    try{
      let profile;
      // Validate a new selection before replacing the preference. Cancellation and
      // invalid selections must leave the last working choice intact.
      if(action==='choose'){
        let library;
        try{library=await pick(current,language)}
        catch(error){return {notice:error.killed?'pickerTimeout':'pickerError'}}
        if(!library)return {notice:'cancelled'};
        profile=await inspect(library,multi);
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
          profile=await inspect(JSON.parse(saved).library,multi);
        }else profile=await detect(env,multi);
      }
      // Expose only the verified directory, never candidate lists or profile contents.
      current=profile.library;
      if(profile.status)return {mode,status:profile.status};
      // Choosing a folder or rescanning only reports readiness. The sync action
      // performs the additional running-process and file consistency checks.
      const map=multi&&models?.length;
      const custom=map&&!managedModels(profile.models);
      const changed=map&&!custom&&!isDeepStrictEqual(profile.models,models);
      const result=action==='sync'?await applyProfile(port,profile,running,changed?models:undefined):
        {status:profile.old===port&&!changed?'matched':'ready',port:profile.old};
      if(map)result.models=custom?'custom':!changed||result.status==='updated'?'synced':result.status;
      return {mode,library:current,...result};
    }catch{
      if(action==='choose')return {notice:'saveError'};
      current=undefined;
      return {mode,status:'manual'};
    }
  };
}
