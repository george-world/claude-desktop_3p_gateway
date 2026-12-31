import {dirname,join} from 'node:path';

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
export function localCommand(args,path){
  const [program,...rest]=args;
  const dir=name=>path('Directory',name);
  const inside=name=>dir(name)||path('Read',name);
  if(program==='git')return gitAction(rest,path);
  if(['pwd','Get-Location'].includes(program)&&!rest.length)return 'search';
  if(['ls','dir','Get-ChildItem'].includes(program)){
    const targets=rest.filter(x=>!['-a','-l','-la','-al','-Path','-LiteralPath','-Name'].includes(x));
    if(targets.length<=1&&targets.every(x=>!x.startsWith('-')&&dir(x)))return 'search';
  }
  if(program==='rg'||program==='grep'){
    const terms=rest.filter(x=>!['-n','-i','-l','-r','-R','-F','--files','--line-number','--ignore-case'].includes(x));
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
