import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstatSync, constants } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRaw, inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { childEnvironment } from './credentials.mjs';

const compress=promisify(deflateRaw), decompress=promisify(inflateRaw);
const maxBody=128*1024*1024;

// Legacy mode has no gateway token. Its Dashboard unlock is Windows-only.
// Protect the independent archive key with the current Windows user's DPAPI.
// Do not pass a secret in the process arguments or environment.
async function legacyKey(dir) {
  if(process.platform!=='win32')throw Error();
  const file=join(dir,'debug.key');
  checkFile(file,4096);
  const script=[
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$path=$env:DEBUG_KEY_PATH",
    "$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser",
    "if([IO.File]::Exists($path)){",
    "  $key=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path),$null,$scope)",
    "}else{",
    "  $key=New-Object byte[] 32",
    "  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($key)",
    "  $wrapped=[Security.Cryptography.ProtectedData]::Protect($key,$null,$scope)",
    "  $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew)",
    "  try{$stream.Write($wrapped,0,$wrapped.Length)}finally{$stream.Dispose()}",
    "}",
    "[Console]::Write([Convert]::ToBase64String($key))"
  ].join('\n');
  const {stdout}=await promisify(execFile)(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:15000,env:{...childEnvironment(),DEBUG_KEY_PATH:file}});
  return Buffer.from(stdout,'base64');
}

function checkFile(path,max=Infinity) {
  try{
    const info=lstatSync(path);
    if(!info.isFile()||info.nlink!==1||info.size>max)throw Error();
    return info.size;
  }catch(error){if(error.code==='ENOENT')return 0;throw error}
}

// Each JSONL row contains an encrypted summary and a separately authenticated
// body. Listing needs only the summary. Bind the body to its request ID.
function seal(key,scope,data) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(scope));
  const encrypted=Buffer.concat([cipher.update(data),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
}
function unseal(key,scope,text) {
  const data=Buffer.from(text,'base64');
  const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  cipher.setAAD(Buffer.from(scope));
  cipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]);
}

function blank(path) {
  return {path,size:0,rows:new Map(),needsBreak:false,damaged:false};
}

// All mutations and reads run on the capture's serial queue. Keep only byte
// positions and summaries in memory after a record has reached disk.
export function debugLog(dir,deriveKey,limit=2*1024*1024) {
  const currentPath=join(dir,'debug.jsonl'), previousPath=join(dir,'debug.previous.jsonl');
  let current=blank(currentPath), previous=blank(previousPath), key, ready=false;
  function checkDirectory() {
    if(!lstatSync(dir).isDirectory())throw Error();
  }
  try{
    checkDirectory();
    for(const file of [current,previous])file.size=checkFile(file.path,limit);
  }catch{current.damaged=true}
  function stats() {
    return {bytes:current.size+previous.size,cap:2*limit,fileLimit:limit,warning:current.damaged||previous.damaged};
  }
  async function load(path) {
    const file=blank(path);
    file.size=checkFile(path,limit);
    if(!file.size)return file;
    const text=await readFile(path,'latin1');
    if(text.length!==file.size)throw Error();
    let offset=0;
    for(const line of text.split('\n')){
      if(line)try{
        const [header,body]=JSON.parse(line);
        const item=JSON.parse(unseal(key,'summary',header));
        if(!item?.id||typeof body!=='string')throw Error();
        file.rows.set(item.id,{item,offset,length:line.length});
      }catch{file.damaged=true}
      offset+=line.length+1;
    }
    file.needsBreak=!text.endsWith('\n');
    return file;
  }
  async function prepare() {
    if(ready)return;
    checkDirectory();
    key=await (deriveKey?deriveKey():legacyKey(dir));
    if(key.length!==32)throw Error();
    current=await load(currentPath);
    previous=await load(previousPath);
    ready=true;
  }
  async function encode(item,bodies) {
    const raw=Buffer.from(JSON.stringify(bodies));
    if(raw.length>maxBody)return;
    const data=await compress(raw,{level:1});
    if(data.length>limit)return;
    const header=seal(key,'summary',JSON.stringify(item));
    // Base64 is ASCII, so this length includes every stored byte and newline.
    const line=JSON.stringify([header,seal(key,'body:'+item.id,data)])+'\n';
    if(line.length<=limit)return line;
  }
  async function append(item,bodies) {
    let line=await encode(item,bodies);
    if(!line){
      // Bound a single oversized exchange without dropping its short reply.
      // Only shorten already masked text, never an encrypted record.
      item.truncated=true;
      const preview=Math.floor(limit/16);
      for(const name of Object.keys(bodies)){
        bodies[name]=bodies[name].slice(0,preview).replace(/[\uD800-\uDBFF]$/,'');
      }
      line=await encode(item,bodies)??await encode(item,{});
    }
    if(!line)throw Error();
    checkDirectory();
    if(checkFile(currentPath,limit)!==current.size)throw Error();
    if(current.size+Number(current.needsBreak)+line.length>limit){
      if(checkFile(previousPath,limit)!==previous.size)throw Error();
      await rename(currentPath,previousPath);
      previous={...current,path:previousPath};
      current=blank(currentPath);
    }
    const offset=current.size+Number(current.needsBreak);
    const file=await open(currentPath,constants.O_APPEND|constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
    try{
      const info=await file.stat();
      if(!info.isFile()||info.nlink!==1||info.size!==current.size)throw Error();
      await file.writeFile((current.needsBreak?'\n':'')+line,'ascii');
      current.size=offset+line.length;
      current.needsBreak=false;
      current.rows.set(item.id,{item,offset,length:line.length-1});
    }finally{await file.close()}
  }
  function list() {
    return [...previous.rows.values(),...current.rows.values()].reverse().map(row=>row.item);
  }
  async function read(id) {
    const file=current.rows.has(id)?current:previous;
    const row=file.rows.get(id);
    if(!row)return;
    checkDirectory();
    if(checkFile(file.path,limit)!==file.size)throw Error();
    const input=await open(file.path,constants.O_RDONLY|constants.O_NOFOLLOW);
    const data=Buffer.alloc(row.length);
    try{
      for(let start=0;start<row.length;){
        const {bytesRead}=await input.read(data,start,row.length-start,row.offset+start);
        if(!bytesRead)throw Error();
        start+=bytesRead;
      }
    }finally{await input.close()}
    const [,payload]=JSON.parse(data);
    const raw=await decompress(unseal(key,'body:'+id,payload),{maxOutputLength:maxBody});
    return {...row.item,...JSON.parse(raw)};
  }
  async function clear() {
    checkDirectory();
    for(const path of [previousPath,currentPath]){
      checkFile(path);
      try{await unlink(path)}catch(error){if(error.code!=='ENOENT')throw error}
      if(path===previousPath)previous=blank(path);
      else current=blank(path);
    }
  }
  return {prepare,stats,append,list,read,clear};
}
