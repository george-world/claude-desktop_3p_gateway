import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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

// 只返回有限状态和端口。配置、解析异常、密钥及其加密表示均不得进入日志或响应。
export async function syncDesktop(port,library, running=desktopRunning){
  if(!managedPort(port))return {status:'unsupported'};
  if(!library){
    if(process.platform!=='win32'||!process.env.LOCALAPPDATA)return {status:'unsupported'};
    library=join(process.env.LOCALAPPDATA,'Claude-3p','configLibrary');
  }
  try{
    if(!(await lstat(library)).isDirectory())return {status:'manual'};
    const index=join(library,'_meta.json');
    const meta=await regularFile(index);
    const {entries,appliedId}=JSON.parse(meta);
    const matches=entries.filter(e=>e.name==='OpenRouter-Free');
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
    if(old===port)return {status:'matched',port};

    // 限定唯一的原始 URL 字段，避免序列化改写大整数、转义、密钥或其他设置。
    const fields=[...text.matchAll(/"inferenceGatewayBaseUrl"\s*:\s*"http:\/\/127\.0\.0\.1:(\d+)"/g)];
    if(fields.length!==1 || Number(fields[0][1])!==old)return {status:'manual'};
    const pos=fields[0].index+fields[0][0].length-1-fields[0][1].length;
    const next=text.slice(0,pos)+port+text.slice(pos+fields[0][1].length);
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
