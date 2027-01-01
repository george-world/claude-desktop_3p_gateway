import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,copyFileSync,lstatSync,mkdirSync,openSync,readFileSync,readSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {projectRoot} from './approval-policy.mjs';

export const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const runner=fileURLToPath(new URL('./approval-hook.mjs',import.meta.url));
const executable=realpathSync.native(process.execPath);
// Packaged Windows Desktop can see neither an nvm link nor its AppData
// target. Use the gateway's own directory, never a selected project or PATH.
const virtualized=path=>/[\\/]AppData[\\/]/i.test(path);
function launcher(directory){
  return process.platform==='win32'&&virtualized(executable)&&!virtualized(directory)
    ?join(directory,'approval-node.local.exe'):executable;
}

function digest(path){
  const hash=createHash('sha256'),block=Buffer.allocUnsafe(1024*1024);
  const fd=openSync(path,'r');
  try{
    let size;
    while((size=readSync(fd,block)))hash.update(block.subarray(0,size));
    return hash.digest('hex');
  }finally{closeSync(fd)}
}

// Status is checked on every tool call. Recheck the bytes only when either
// file changes. Never follow a replacement link or write during a status read.
let verified;
function runtimeReady({command,args}){
  if(command===executable)return true;
  if(command!==launcher(args[1])||projectRoot(dirname(command))!==dirname(command))throw Error('folder');
  const copy=lstatSync(command,{bigint:true,throwIfNoEntry:false});
  if(!copy)return false;
  if(!copy.isFile()||copy.nlink!==1n)throw Error('file');
  const source=lstatSync(executable,{bigint:true});
  if(!source.isFile()||source.size!==copy.size)return false;
  const stamp=[command,...[source,copy].flatMap(s=>[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs])];
  if(isDeepStrictEqual(verified,stamp))return true;
  if(digest(command)!==digest(executable))return false;
  verified=stamp;
  return true;
}

function ensureRuntime(hook){
  if(runtimeReady(hook))return;
  const temp=hook.command+'.'+randomUUID()+'.tmp';
  copyFileSync(executable,temp,constants.COPYFILE_EXCL);
  try{
    if(digest(temp)!==digest(executable))throw Error('file');
    renameSync(temp,hook.command);
    if(!runtimeReady(hook))throw Error('file');
  }finally{try{unlinkSync(temp)}catch{}}
}

// The project stores only a reference to the installed gateway. No shell
// interpolation, gateway credentials, provider keys or copies of user settings.
export function projectHook(directory,id) {
  return {matcher:'^(Read|Edit|Write|Grep|Glob|Bash|PowerShell|WebSearch|WebFetch)$',hooks:[{
    type:'command',command:launcher(directory),args:[runner,directory,id],timeout:8,onFailure:'continue'
  }]};
}

export function localText(path,limit=1024*1024) {
  const info=lstatSync(path,{throwIfNoEntry:false});
  if(!info)return;
  if(!info.isFile()||info.nlink!==1||info.size>limit)throw Error('file');
  const raw=readFileSync(path);
  if(Buffer.byteLength(raw.toString())!==raw.length||!Buffer.from(raw.toString()).equals(raw))throw Error('encoding');
  return raw.toString();
}

export function publish(path,text,expected) {
  const temp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(temp,text,{flag:'wx',mode:0o600});
  try{
    if(arguments.length>2&&localText(path)!==expected)throw Error('changed');
    renameSync(temp,path);
  }finally{try{unlinkSync(temp)}catch{}}
}

// The same editor handles the project file and the user's shared settings.
// The caller selects the location. No path from a Dashboard request can name
// a user settings file.
export function userHooks(directory){
  const PreToolUse=projectHook(directory,'global');
  const {hooks}=PreToolUse;
  return {PreToolUse,UserPromptSubmit:{hooks},PostToolUse:{matcher:'^AskUserQuestion$',hooks}};
}

function settings(root,user){
  const folder=user?root:join(root,'.claude');
  if(!user&&(projectRoot(root)!==root||!relative(homedir(),root)))throw Error('folder');
  if(!isAbsolute(folder))throw Error('folder');
  const existing=lstatSync(folder,{throwIfNoEntry:false})?folder:dirname(folder);
  if(projectRoot(existing)!==existing)throw Error('folder');
  const file=join(folder,user?'settings.json':'settings.local.json');
  const raw=localText(file),text=raw??'{}\n';
  const data=JSON.parse(text.replace(/^\ufeff/,''));
  if(!object(data)||('hooks' in data&&!object(data.hooks)))throw Error('format');
  return {folder,file,raw,text,data};
}

const current=(entry,hook)=>isDeepStrictEqual(entry,hook)||
  (hook.matcher?.includes('|Grep|Glob')&&isDeepStrictEqual(entry,{...hook,matcher:hook.matcher.replace('|Grep|Glob','')}));
// Recognize the former real path and launcher link only for exact gateway entries.
function owned(entry,hook){
  const command=entry?.hooks?.[0]?.command;
  return current(entry,hook)||[executable,process.execPath].includes(command)&&
    current(entry,{...hook,hooks:[{...hook.hooks[0],command}]});
}

function entries(data,event){
  if(data.hooks&&event in data.hooks&&!Array.isArray(data.hooks[event]))throw Error('format');
  return data.hooks?.[event]??[];
}

export function hookStatus(root,hook,user=false) {
  try{
    const {data}=settings(root,user);
    if(data.disableAllHooks||data.allowManagedHooksOnly)return 'blocked';
    const matches=Object.entries(user?hook:{PreToolUse:hook}).map(([event,entry])=>{
      const found=entries(data,event).filter(e=>owned(e,entry));
      if(found.length)return found.length===1&&current(found[0],entry)?'installed':'partial';
    });
    if(!matches.every(s=>s==='installed'))return matches.some(Boolean)?'partial':'missing';
    return runtimeReady((user?hook.PreToolUse:hook).hooks[0])?'installed':'partial';
  }catch{return 'invalid'}
}

// Insert at the start of the relevant JSON container. Verify the edited tree
// before publishing. This preserves unrelated formatting and numeric literals.
function insert(text,pattern,fragment,nonempty) {
  const matches=[...text.matchAll(pattern)];
  if(matches.length!==1)throw Error('ambiguous');
  const at=matches[0].index+matches[0][0].length;
  return text.slice(0,at)+fragment+(nonempty?',':'')+text.slice(at);
}

function edit(text,data,event,hook,enable,retain){
  const list=entries(data,event),matches=e=>owned(e,hook);
  const found=list.filter(matches);
  if(enable&&found.length){
    if(found.length===1&&current(found[0],hook))return {text,retain};
    // Reuse the lossless removal and insertion paths. The original container
    // ownership must survive repairs so disabling can restore user settings.
    const removed=edit(text,data,event,hook,false,retain);
    return {text:edit(removed.text,data,event,hook,true,retain).text,retain};
  }
  if(!enable&&!found.length)return {text,retain};
  const encoded=JSON.stringify(enable?hook:found[0]);
  let next;
  if(enable){
    retain=data.hooks?.[event]?'entries':data.hooks?'hooks':undefined;
    const field='"'+event+'":['+encoded+']';
    if(!data.hooks)next=insert(text,/^\s*\{/g,'"hooks":{'+field+'}',Object.keys(data).length);
    else if(!data.hooks[event])next=insert(text,/"hooks"\s*:\s*\{/g,field,Object.keys(data.hooks).length);
    else next=insert(text,new RegExp('"'+event+'"\\s*:\\s*\\[','g'),encoded,list.length);
    data.hooks??={};
    data.hooks[event]=[hook,...list];
  }else{
    data.hooks[event]=list.filter(e=>!matches(e));
    next=text.replace(encoded+(list.length>1?',':''),'');
    if(!data.hooks[event].length&&retain!=='entries'){
      delete data.hooks[event];
      next=next.replace('"'+event+'":[]'+(Object.keys(data.hooks).length?',':''),'');
      if(!Object.keys(data.hooks).length&&retain!=='hooks'){
        delete data.hooks;
        next=next.replace('"hooks":{}'+(Object.keys(data).length?',':''),'');
      }
    }
    // If another program formatted the file, remove only the exact owned
    // entries and keep all other keys, including integers beyond JS precision.
    if(!equivalent(next,data)){
      const original=JSON.parse(text.replace(/^\ufeff/,''),(_,value,context)=>
        typeof value==='number'?JSON.rawJSON(context.source):value);
      if(!data.hooks)delete original.hooks;
      else if(!data.hooks[event])delete original.hooks[event];
      else original.hooks[event]=original.hooks[event].filter((_,i)=>!matches(list[i]));
      next=(text.startsWith('\ufeff')?'\ufeff':'')+JSON.stringify(original,null,2)+'\n';
    }
  }
  if(!equivalent(next,data)||Buffer.byteLength(next)>1024*1024)throw Error('format');
  return {text:next,retain};
}

function writeSettings(file,text){
  if(Buffer.byteLength(text)>1024*1024||!equivalent(text,file.data))throw Error('format');
  if(text===file.text)return;
  if(!lstatSync(file.folder,{throwIfNoEntry:false}))mkdirSync(file.folder,{mode:0o700});
  if(projectRoot(file.folder)!==file.folder)throw Error('folder');
  publish(file.file,text,file.raw);
}

function update(root,hooks,enable,retain,user){
  const file=settings(root,user);
  if(enable&&(file.data.disableAllHooks||file.data.allowManagedHooksOnly))throw Error('blocked');
  const saved={...retain};
  const names=Object.keys(hooks);
  let text=file.text;
  for(const event of enable?names:names.reverse()){
    const result=edit(text,file.data,event,hooks[event],enable,saved[event]);
    text=result.text;
    saved[event]=result.retain;
  }
  if(enable)ensureRuntime(hooks.PreToolUse.hooks[0]);
  writeSettings(file,text);
  return saved;
}

export function updateProjectHook(root,hook,enable,retain){
  return update(root,{PreToolUse:hook},enable,{PreToolUse:retain},false).PreToolUse;
}

export function updateUserHooks(folder,hooks,enable,retain){
  return update(folder,hooks,enable,retain,true);
}

// Claude calls Manual "default". Absence of a setting lets the client decide.
function permissionMode(data){
  if('permissions' in data&&!object(data.permissions))return 'invalid';
  if(!Object.hasOwn(data.permissions??{},'defaultMode'))return 'unset';
  const mode=data.permissions.defaultMode;
  return ['default','acceptEdits','auto','plan','dontAsk','bypassPermissions'].includes(mode)?mode:'invalid';
}

export function codeDefault(folder){
  try{return permissionMode(settings(folder,true).data)}catch{return 'invalid'}
}

function removeField(text,field){
  const match=field.exec(text);
  if(!match)throw Error('format');
  const left=text.slice(0,match.index),right=text.slice(match.index+match[0].length);
  if(/^\s*,/.test(right))return left+right.replace(/^\s*,/,'');
  return left.replace(/,\s*$/,'')+right;
}

export function updateCodeDefault(folder,previous,mode){
  const file=settings(folder,true);
  const {data,text}=file,current=permissionMode(data);
  if(current==='invalid'||data.disableAllHooks||data.allowManagedHooksOnly)throw Error('blocked');
  if(current!==previous)return false;
  if(current==='default'&&mode==='default')return true;
  const field='"defaultMode":"default"';
  let next;
  if(mode==='default'){
    if(!data.permissions)next=insert(text,/^\s*\{/g,'"permissions":{'+field+'}',Object.keys(data).length);
    else if(current==='unset')next=insert(text,/"permissions"\s*:\s*\{/g,field,Object.keys(data.permissions).length);
    else next=text.replace(/("defaultMode"\s*:\s*)"[^"]*"/,'$1"default"');
    data.permissions??={};
    data.permissions.defaultMode='default';
  }else if(mode==='unset'&&current==='default'){
    delete data.permissions.defaultMode;
    if(Object.keys(data.permissions).length){
      next=removeField(text,/"defaultMode"\s*:\s*"default"/);
    }else{
      delete data.permissions;
      next=removeField(text,/"permissions"\s*:\s*\{\s*"defaultMode"\s*:\s*"default"\s*\}/);
    }
  }else throw Error('mode');
  writeSettings(file,next);
  return true;
}

function equivalent(text,expected) {
  try{return isDeepStrictEqual(JSON.parse(text.replace(/^\ufeff/,'')),expected)}
  catch{return false}
}
