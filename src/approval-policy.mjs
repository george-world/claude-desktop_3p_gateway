import {lstatSync,realpathSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute,join,parse,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export const defaults=Object.freeze({
  read:'allow',edit:'allow',test:'allow',external:'ask',sensitive:'ask',exposure:'deny'
});

const source=/\.(?:[cm]?[jt]sx?|css|scss|less|html?|vue|svelte|md|py|go|java|kt|swift|rb|rs|cs|cpp|hpp|c|h|php|sql)$/i;
const runtime=fileURLToPath(new URL('./',import.meta.url));
const privateName=/^\.|^(?:node_modules|vendor|logs|config|settings|dist|build|hooks|scripts|bin|id_rsa|id_ed25519)$|(?:config|credential|password|passwd|secret|token|api[-_]?key|private[-_]?key)|\.(?:pem|key|cert|pfx|p12|kdbx)$/i;
const ambiguous=/[\x00-\x1f:*?"<>|]|[. ]$|^(?:nul|con|prn|aux|com\d|lpt\d)(?:\.|$)/i;
const localPath=value=>typeof value==='string'&&value.length>0&&value.length<=2048&&
  !/^(?:[\\/]{2}|~|\$|%|[a-z]:(?![\\/]))/i.test(value)&&!value.split(/[\\/]/).includes('..');

// A project must be a concrete local directory, never a volume root or an alias.
export function projectRoot(path) {
  if(!localPath(path)||!isAbsolute(path))throw Error('folder');
  const root=resolve(path);
  if(root===parse(root).root||!lstatSync(root).isDirectory()||relative(root,realpathSync.native(root)))throw Error('folder');
  return root;
}

// Only existing regular files or a new file under an existing directory qualify.
// Check each parent so a link or junction cannot move a decision outside the project.
function ordinaryFile(root,tool,path) {
  if(!localPath(path))return;
  const target=relative(root,resolve(root,path));
  if(!target||target.length>260||isAbsolute(target))return;
  const parts=target.split(sep);
  if(parts.some(name=>privateName.test(name)||ambiguous.test(name)))return;
  // Other text data is sensitive by default. Unknown formats, executables and
  // the gateway's own runtime never qualify for automatic file permissions.
  if(!source.test(target)&&!/\.(?:txt|csv|tsv)$/i.test(target))return;
  const fromRuntime=relative(runtime,join(root,target));
  if(!isAbsolute(fromRuntime)&&!fromRuntime.startsWith('..'+sep))return;
  let current=root;
  try{
    if(projectRoot(root)!==root)return;
    for(const part of parts.slice(0,-1)){
      current=join(current,part);
      if(!lstatSync(current).isDirectory())return;
    }
    const file=join(root,target);
    const info=lstatSync(file,{throwIfNoEntry:false});
    if(info?(!info.isFile()||info.nlink!==1):tool!=='Write')return;
    if(relative(info?file:current,realpathSync.native(info?file:current)))return;
    return target;
  }catch{return}
}

// Indicators help triage familiar actions. An unrecognized shell program is never
// trusted just because these expressions did not match.
const outbound=/\b(?:curl|wget|scp|sftp|rsync|ssh|upload|invoke-(?:webrequest|restmethod)|iwr|irm|git\s+(?:push|fetch|pull|clone)|(?:npm|pnpm|yarn|pip\d*|bun|cargo)\s+(?:i|install|add|update|publish))\b|https?:\/\//i;
const destructive=/\b(?:rm|rmdir|del|erase|rd|remove-item|clear-content|format-volume|chmod|chown|git\s+(?:clean|reset|restore)|git\s+push\b[^\n]*\s(?:-f|--force))\b/i;
const secret=/\b(?:sk-[a-z\d_-]{12,}|gh[pousr]_[a-z\d]{12,}|AKIA[A-Z0-9]{16}|Bearer\s+\S{8,})|-----BEGIN [\w ]*PRIVATE KEY|(?:^|[\\/ @'"])\.env\b|(?:api[_-]?key|access[_-]?token|private[_-]?key|password|id_rsa)\b/i;

const tasks=new Set(['npm test','npm run test','npm run build','node --test']);
const directNetwork=new Set(['git fetch','git pull','git push','npm install']);
const plainShell=input=>!input.dangerouslyDisableSandbox&&!input.run_in_background&&
  Object.keys(input).every(k=>['command','description','timeout','run_in_background','dangerouslyDisableSandbox'].includes(k));

// Pin the whole manifest, including pre/post scripts. This is a trust decision
// about the project, not a sandbox for the code that the command executes.
export function taskFingerprint(root,command) {
  if(!tasks.has(command))return;
  try{
    if(projectRoot(root)!==root)return;
    const file=join(root,'package.json');
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>1024*1024))return;
    const data=stat?readFileSync(file):Buffer.alloc(0);
    if(command!=='node --test'){
      const script=command.endsWith('build')?'build':'test';
      if(typeof JSON.parse(data).scripts?.[script]!=='string')return;
    }
    return createHash('sha256').update(data).digest('hex');
  }catch{return}
}

export const sameTarget=(a,b)=>a.kind===b.kind&&a.tool===b.tool&&a.target===b.target;

// Keyword matches can make a decision stricter. They cannot prove that an
// arbitrary shell expression or a path outside the reviewed scope is safe.
function guarded(result){
  return result.decision==='allow'?{...result,decision:'ask',reason:'guarded'}:result;
}

function review(project,kind,tool,target,fingerprint) {
  const item={kind,tool,target,fingerprint};
  const action=project.rules[kind]??'inherit';
  const saved=target&&project.exceptions.find(rule=>sameTarget(item,rule));
  if(action==='deny')return {...item,decision:action,reason:'category'};
  if(saved?.decision==='deny')return {...item,decision:'deny',reason:'exception'};
  if(kind==='test'){
    if(!fingerprint||!saved||fingerprint!==saved.fingerprint)
      return {...item,decision:'ask',reason:saved?'changed':'unconfirmed'};
    if(action!=='allow')return {...item,decision:action,reason:'category'};
  }
  if(saved)return {...item,decision:saved.decision,reason:'exception'};
  return {...item,decision:action,reason:kind==='other'?'unmatched':'category'};
}

export function inspectAction(project,event) {
  if(event?.hook_event_name!=='PreToolUse'||event.permission_mode!=='default'||
     !localPath(event.cwd)||!isAbsolute(event.cwd)||relative(project.root,event.cwd)!=='')return;
  const {tool_name:tool,tool_input:input}=event;
  if(!input||typeof input!=='object'||Array.isArray(input))return;
  if(['Read','Write','Edit'].includes(tool)&&typeof input.file_path==='string'){
    const target=ordinaryFile(project.root,tool,input.file_path);
    if(!target)return guarded(review(project,'sensitive',tool));
    if(!source.test(target))return review(project,'sensitive',tool);
    return review(project,tool==='Read'?'read':'edit',tool,target);
  }
  const web=tool==='WebFetch'||tool==='WebSearch';
  const shell=tool==='Bash'||tool==='PowerShell';
  if(web||shell){
    const value=web?JSON.stringify(input):input.command;
    if(typeof value!=='string')return;
    if(shell&&tasks.has(value)&&plainShell(input))
      return review(project,'test',tool,value,taskFingerprint(project.root,value));
    const network=web||outbound.test(value);
    const kind=network&&secret.test(value)?'exposure':
      shell&&(destructive.test(value)||secret.test(value))?'sensitive':network?'external':'other';
    const result=review(project,kind,tool);
    return shell&&(!directNetwork.has(value)||!plainShell(input))?guarded(result):result;
  }
  return review(project,'other','other');
}
