import {dirname,join,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import {lstatSync,readdirSync} from 'node:fs';

// Only literal arguments. No interpreters, expansions, redirection or command
// separators. Unrecognized expressions never inherit a partial match.
export function words(command){
  if(!command||command.length>2048||/[\x00-\x1f]/.test(command))return;
  const token=/(?:"([^"]+)"|'([^']+)'|([^ '"]+))(?: +|$)/gy;
  const args=[];
  while(token.lastIndex<command.length){
    const match=token.exec(command);
    if(!match||args.length>=24)return;
    const arg=match[1]??match[2]??match[3];
    if(!/^[-\p{L}\p{N}_./:+@= ]+$/u.test(arg)||arg.startsWith('@')&&!/^@[\w-]+\//.test(arg))return;
    args.push(arg);
  }
  return args;
}

function gitAction([action,...args],path){
  if(action==='status'&&args.every(x=>['-s','-b','-sb','--short','--branch','--porcelain'].includes(x)))return 'gitRead';
  if(action==='log'&&args.every(x=>['--oneline','--graph','--decorate','--all','--stat','-n'].includes(x)||/^-?\d{1,3}$/.test(x)))return 'gitRead';
  if(action==='diff'){
    for(const arg of args){
      if(['--stat','--name-only','--name-status','--cached','--staged','--check','--','HEAD'].includes(arg))continue;
      if(arg.startsWith('-')||!path('Read',arg))return;
    }
    return 'gitRead';
  }
  if(action==='add'&&args.length&&args.every(arg=>!arg.startsWith('-')&&path('Read',arg)))return 'gitWrite';
  if(action==='commit'&&args.length===2&&args[0]==='-m'&&args[1].trim())return 'gitWrite';
}

// Use the same path checks for native file tools and shell operations.
export function localCommand(args,path,project){
  const [program,...rest]=args;
  if(['rm','Remove-Item'].includes(program))return deletion(program,rest,path,project);
  if(project.mode==='autonomous'&&install(args))return 'install';
  const dir=name=>path('Directory',name);
  const inside=name=>dir(name)||path('Read',name);
  if(program==='git')return gitAction(rest,path);
  if(['pwd','Get-Location'].includes(program)&&!rest.length)return 'search';
  if(['ls','dir','Get-ChildItem'].includes(program)){
    const targets=rest.filter(x=>!['-a','-l','-la','-al','-Path','-LiteralPath','-Name'].includes(x));
    if(targets.length<=1&&targets.every(x=>!x.startsWith('-')&&dir(x)))return 'search';
  }
  if(program==='rg'||program==='grep'){
    const terms=rest.filter(x=>!['-n','-i','-l','-r','-F','--files','--line-number','--ignore-case'].includes(x));
    if(terms.some(x=>x.startsWith('-')))return;
    if(program==='rg'&&rest.includes('--files'))return terms.every(inside)?'search':undefined;
    if(terms.length&&terms.slice(1).every(inside))return 'search';
  }
  if(['mkdir','New-Item'].includes(program)){
    const target=rest.at(-1);
    if(!target||target.startsWith('-')||!path('NewDirectory',target))return;
    const flags=rest.slice(0,-1).join(' ');
    if(program==='mkdir'?['','-p'].includes(flags):['-ItemType Directory','-ItemType Directory -Path'].includes(flags))return 'organize';
  }
  if(['mv','Move-Item','Rename-Item'].includes(program)){
    const names=rest.filter(x=>!['-LiteralPath','-Path','-Destination','-NewName'].includes(x));
    if(names.length!==2||names.some(x=>x.startsWith('-'))||!path('Read',names[0]))return;
    if(program==='mv'&&rest.length!==2)return;
    if(program==='Rename-Item'&&names[1].includes('/'))return;
    const result=program==='Rename-Item'?join(dirname(names[0]),names[1]):names[1];
    if(path('NewFile',result))return 'organize';
  }
}

function install([manager,action,...packages]){
  if(!['npm','pnpm','yarn'].includes(manager))return false;
  if(manager==='npm'&&action==='ci')return !packages.length;
  if(!['install','i',...(manager==='npm'?[]:['add'])].includes(action))return false;
  return packages.every(arg=>['--save-dev','-D','--save','--frozen-lockfile'].includes(arg)||
    /^(?:@[a-z0-9][\w-]*\/)?[a-z0-9][\w.-]*(?:@(?:[a-z]+|\d+(?:\.\d+){0,2}))?$/i.test(arg));
}

// Never execute the proposed command. Ask Git only for index data and raw file
// hashes, without smudge/clean filters, optional locks or a filesystem monitor.
function git(root,...args){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
  return execFileSync('git',['--no-optional-locks','-C',root,'-c','core.fsmonitor=false',...args],{
    windowsHide:true,timeout:650,maxBuffer:65536,encoding:'utf8',stdio:['ignore','pipe','ignore'],
    env:{...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_NO_LAZY_FETCH:'1'}
  }).trimEnd();
}

function generated(root,name){
  if(!/^(?:dist|build|coverage|out)$/.test(name))return false;
  git(root,'check-ignore','-q','--',name+'/');
  if(git(root,'ls-files','--',name+'/'))return false;
  const dirs=[join(root,name)];
  let count=0;
  while(dirs.length){
    const folder=dirs.pop();
    for(const item of readdirSync(folder,{withFileTypes:true})){
      if(++count>4000||item.isSymbolicLink()||/^\.|credential|password|secret|token|\.(?:key|pem|pfx)$/i.test(item.name))return false;
      if(item.isDirectory())dirs.push(join(folder,item.name));
      else if(!item.isFile()||lstatSync(join(folder,item.name)).nlink!==1)return false;
    }
  }
  return true;
}

function deletion(program,args,path,project){
  const flags=args.slice(0,-1).join(' ');
  const recursive=program==='rm'?['-r','-rf','-fr'].includes(flags):
    ['-Recurse','-Recurse -Force','-Force -Recurse','-Recurse -Force -LiteralPath'].includes(flags);
  const files=program==='Remove-Item'&&args[0]==='-LiteralPath'?args.slice(1):args;
  if(!recursive&&(project.mode!=='autonomous'||!files.length||files.length>3||
      files.some(file=>file.startsWith('-')||!path('Read',file))))return;
  const {root}=project;
  try{
    const folder=recursive&&path('Directory',args.at(-1));
    if(recursive&&!folder)return;
    if(relative(root,git(root,'rev-parse','--show-toplevel')))return;
    if(recursive)return generated(root,folder)?'cleanup':undefined;
    const hashes=git(root,'hash-object','--no-filters','--',...files).split(/\r?\n/);
    const staged=git(root,'--literal-pathspecs','ls-files','--stage','-z','--',...files)
      .split('\0').filter(Boolean);
    if(staged.length!==files.length||hashes.length!==files.length)return;
    if(files.every((file,i)=>staged.some(line=>line.match(/^100(?:644|755) /)&&
        line.slice(7)===hashes[i]+' 0\t'+path('Read',file).replaceAll('\\','/'))))return 'tracked';
  }catch{/* Any missing evidence keeps deletion interactive. */}
}
