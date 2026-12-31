import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {projectRoot} from './approval-policy.mjs';

export const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const runner=fileURLToPath(new URL('./approval-hook.mjs',import.meta.url));

// The project stores only a reference to the installed gateway. No shell
// interpolation, gateway credentials, provider keys or copies of user settings.
export function projectHook(directory,id) {
  return {matcher:'^(Read|Edit|Write|Grep|Glob|Bash|PowerShell|WebSearch|WebFetch)$',hooks:[{
    type:'command',command:process.execPath,args:[runner,directory,id],timeout:8,onFailure:'continue'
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

function settings(root) {
  if(projectRoot(root)!==root||!relative(homedir(),root))throw Error('folder');
  const folder=join(root,'.claude'),file=join(folder,'settings.local.json');
  if(lstatSync(folder,{throwIfNoEntry:false})&&projectRoot(folder)!==folder)throw Error('folder');
  const raw=localText(file);
  const text=raw??'{}\n';
  const data=JSON.parse(text.replace(/^\ufeff/,''));
  if(!object(data)||('hooks' in data&&!object(data.hooks))||
    (data.hooks&&'PreToolUse' in data.hooks&&!Array.isArray(data.hooks.PreToolUse)))throw Error('format');
  return {folder,file,raw,text,data,entries:data.hooks?.PreToolUse??[]};
}

// Older installations have the same command but a narrower tool matcher.
const owned=(entry,hook)=>isDeepStrictEqual(entry,hook)||
  isDeepStrictEqual(entry,{...hook,matcher:hook.matcher.replace('|Grep|Glob','')});

export function hookStatus(root,hook) {
  try{
    const {entries,data}=settings(root);
    if(data.disableAllHooks||data.allowManagedHooksOnly)return 'blocked';
    return entries.some(e=>owned(e,hook))?'installed':'missing';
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

export function updateProjectHook(root,hook,enable,retain) {
  const {folder,file,raw,text,data,entries}=settings(root);
  const matches=e=>owned(e,hook);
  if(enable&&(data.disableAllHooks||data.allowManagedHooksOnly))throw Error('blocked');
  if(entries.some(matches)===enable)return retain;
  const encoded=JSON.stringify(enable?hook:entries.find(matches));
  let next;
  if(enable){
    // Remember only which empty containers belonged to the user. Never copy
    // the contents of a project's settings into gateway storage.
    retain=data.hooks?.PreToolUse?'entries':data.hooks?'hooks':undefined;
    if(!data.hooks)next=insert(text,/^\s*\{/g,'"hooks":{"PreToolUse":['+encoded+']}',Object.keys(data).length);
    else if(!data.hooks.PreToolUse)next=insert(text,/"hooks"\s*:\s*\{/g,'"PreToolUse":['+encoded+']',Object.keys(data.hooks).length);
    else next=insert(text,/"PreToolUse"\s*:\s*\[/g,encoded,entries.length);
    data.hooks??={};
    data.hooks.PreToolUse=[hook,...entries];
  }else{
    data.hooks.PreToolUse=entries.filter(e=>!matches(e));
    next=text.replace(encoded+(entries.length>1?',':''),'');
    if(!data.hooks.PreToolUse.length&&retain!=='entries'){
      delete data.hooks.PreToolUse;
      next=next.replace('"PreToolUse":[]'+(Object.keys(data.hooks).length?',':''),'');
      if(!Object.keys(data.hooks).length&&retain!=='hooks'){
        delete data.hooks;
        next=next.replace('"hooks":{}'+(Object.keys(data).length?',':''),'');
      }
    }
    // A user or another tool may have reformatted the settings while active.
    if(!equivalent(next,data)){
      const original=JSON.parse(text.replace(/^\ufeff/,''),(_,value,context)=>
        typeof value==='number'?JSON.rawJSON(context.source):value);
      if(!data.hooks)delete original.hooks;
      else if(!data.hooks.PreToolUse)delete original.hooks.PreToolUse;
      else original.hooks.PreToolUse=original.hooks.PreToolUse.filter((_,i)=>!matches(entries[i]));
      next=(text.startsWith('\ufeff')?'\ufeff':'')+JSON.stringify(original,null,2)+'\n';
    }
  }
  if(!equivalent(next,data)||Buffer.byteLength(next)>1024*1024)throw Error('format');
  if(!lstatSync(folder,{throwIfNoEntry:false}))mkdirSync(folder,{mode:0o700});
  if(projectRoot(folder)!==folder)throw Error('folder');
  publish(file,next,raw);
  return retain;
}

function equivalent(text,expected) {
  try{return isDeepStrictEqual(JSON.parse(text.replace(/^\ufeff/,'')),expected)}
  catch{return false}
}
