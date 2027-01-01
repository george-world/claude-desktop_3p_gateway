import {lstatSync,realpathSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute,join,parse,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isIP} from 'node:net';
import {localCommand,words} from './approval-commands.mjs';

export const defaults=Object.freeze({
  read:'allow',edit:'allow',test:'allow',external:'mode',sensitive:'mode',exposure:'deny'
});

const source=/\.(?:[cm]?[jt]sx?|css|scss|less|html?|vue|svelte|md|py|go|java|kt|swift|rb|rs|cs|cpp|hpp|c|h|php|sql)$/i;
const runtime=fileURLToPath(new URL('./',import.meta.url));
const dataFile=/\.(?:jsonc?|ya?ml|toml|xml|txt|csv|tsv|ini|properties|mdx|rst|graphql|gql|css|scss|svg|less|vue|svelte|sh|ps1|bat|cmd|gradle|dart|lua|r|ipynb|proto|tsx?)$/i;
const development=p=>p.mode==='development'||p.mode==='autonomous';
const privateName=/^\.|^(?:node_modules|vendor|logs|config|settings|dist|build|hooks|scripts|bin|id_rsa|id_ed25519)$|(?:config|credential|password|passwd|secret|token|api[-_]?key|private[-_]?key)|\.(?:pem|key|cert|pfx|p12|kdbx)$/i;
const ambiguous=/[\x00-\x1f:*?"<>|]|[. ]$|^(?:nul|con|prn|aux|com\d|lpt\d)(?:\.|$)/i;
const protectedName=/^\.|^(?:node_modules|vendor|logs|hooks|id_rsa|id_ed25519|auth|ssh|certs?|keyring|keys?)$|credential|password|passwd|secret|token|api[-_]?key|private[-_]?key|(?:^|[-_.])(?:auth|key|kubeconfig|netrc)(?:[-_.]|$)|\.(?:pem|key|cert|pfx|p12|kdbx)$/i;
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
function checkedPath(project,tool,path) {
  const {root}=project,dev=development(project);
  if(!localPath(path))return;
  const target=relative(root,resolve(root,path));
  if(!target&&tool==='Directory')return '.';
  if(!target||target.length>260||isAbsolute(target))return;
  const parts=target.split(sep);
  if(parts.some(name=>(dev?protectedName:privateName).test(name)||ambiguous.test(name)))return;
  // Other text data is sensitive by default. Unknown formats, executables and
  // the gateway's own runtime never qualify for automatic file permissions.
  const directory=tool==='Directory'||tool==='NewDirectory';
  if(!directory&&!source.test(target)&&!(dev?dataFile:/\.(?:txt|csv|tsv)$/i).test(target))return;
  const fromRuntime=relative(runtime,join(root,target));
  if(!isAbsolute(fromRuntime)&&!fromRuntime.startsWith('..'+sep))return;
  let current=root;
  try{
    if(projectRoot(root)!==root)return;
    for(const part of parts.slice(0,-1)){
      current=join(current,part);
      const parent=lstatSync(current,{throwIfNoEntry:false});
      if(!parent&&tool==='NewDirectory')return target;
      if(!parent?.isDirectory())return;
    }
    const file=join(root,target);
    const info=lstatSync(file,{throwIfNoEntry:false});
    if(directory){
      if(info?!info.isDirectory():tool!=='NewDirectory')return;
    }else if(info?(!info.isFile()||info.nlink!==1||tool==='NewFile'):!['Write','NewFile'].includes(tool))return;
    if(relative(info?file:current,realpathSync.native(info?file:current)))return;
    return target;
  }catch{return}
}

// Indicators help triage familiar actions. An unrecognized shell program is never
// trusted just because these expressions did not match.
const outbound=/\b(?:curl|wget|scp|sftp|rsync|ssh|upload|invoke-(?:webrequest|restmethod)|iwr|irm|git\s+(?:push|fetch|pull|clone)|(?:npm|pnpm|yarn|pip\d*|bun|cargo)\s+(?:i|install|add|update|publish))\b|https?:\/\//i;
const destructive=/\b(?:rm|rmdir|del|erase|rd|remove-item|clear-content|format-volume|chmod|chown|git\s+(?:clean|reset|restore)|git\s+push\b[^\n]*\s(?:-f|--force))\b/i;
const secret=/\b(?:sk-[a-z\d_-]{12,}|gh[pousr]_[a-z\d]{12,}|AKIA[A-Z0-9]{16}|Bearer\s+\S{8,})|-----BEGIN [\w ]*PRIVATE KEY|(?:^|[\\/ @'"])\.env\b|(?:api[_-]?key|access[_-]?token|private[_-]?key|password|id_rsa)\b/i;

// A documentation search can mention a credential name without including its value.
const exposedValue=/\b(?:sk-[a-z\d_-]{12,}|gh[pousr]_[a-z\d]{12,}|AKIA[A-Z0-9]{16}|Bearer\s+\S{8,})|-----BEGIN [\w ]*PRIVATE KEY|(?:api[_-]?key|access[_-]?token|token|private[_-]?key|password|secret)\s*(?:=|:|%3d)\s*[^&\s"]+/i;
const tasks=new Set(['npm test','npm run test','npm run build','node --test']);
const projectTasks=new Set([...tasks,'npm run lint','npm run format']);
function taskName(project,value){
  if(!development(project))return tasks.has(value)?value:undefined;
  const args=words(value);
  if(!args)return;
  const size=args[0]==='npm'&&args[1]==='run'?3:2;
  const base=args.slice(0,size).join(' ');
  if(!projectTasks.has(base)||!value.startsWith(base))return;
  const files=args.slice(size);
  if(files[0]==='--')files.shift();
  if(files.some(path=>path.startsWith('-')||!checkedPath(project,'Read',path)))return;
  return base==='npm run test'?'npm test':base;
}
const directNetwork=new Set(['git fetch','git pull','git push','npm install']);
function publicPage(url){
  try{
    const page=new URL(url),host=page.hostname.replace(/\.$/,'');
    return page.protocol==='https:'&&!page.username&&!page.password&&!page.port&&
      host.includes('.')&&!isIP(host)&&!host.includes(':')&&!/\.(?:local|localhost|localdomain|internal|lan|home|arpa)$/i.test(host);
  }catch{return false}
}
const plainShell=input=>!input.dangerouslyDisableSandbox&&!input.run_in_background&&
  Object.keys(input).every(k=>['command','description','timeout','run_in_background','dangerouslyDisableSandbox'].includes(k));

// Legacy grants pin the entire manifest. New modes ignore unrelated edits
// such as a version bump but invalidate on script or dependency changes.
export function taskFingerprint(root,command,mode='cautious') {
  if(!(mode==='cautious'?tasks:projectTasks).has(command))return;
  try{
    if(projectRoot(root)!==root)return;
    const file=join(root,'package.json');
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>1024*1024))return;
    const data=stat?readFileSync(file):Buffer.alloc(0);
    const pkg=stat?JSON.parse(data):{},name=command.split(' ').at(-1);
    const scripts=command==='node --test'?[]:['pre'+name,name,'post'+name].map(k=>pkg.scripts?.[k]);
    if(scripts.length&&typeof scripts[1]!=='string')return;
    const relevant=[scripts,pkg.type,pkg.packageManager,pkg.dependencies,pkg.devDependencies,pkg.optionalDependencies,pkg.overrides];
    return createHash('sha256').update(mode==='cautious'?data:JSON.stringify(relevant)).digest('hex');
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
  const action=project.rules[kind]==='mode'?'ask':project.rules[kind]??'inherit';
  const matches=target?project.exceptions.filter(rule=>sameTarget(item,rule)):[];
  const saved=matches.find(r=>r.decision==='deny')??matches[0];
  if(action==='deny')return {...item,decision:action,reason:'category'};
  if(saved?.decision==='deny')return {...item,decision:'deny',reason:'exception',applied:saved.id};
  if(kind==='test'){
    if(fingerprint&&!saved&&project.mode==='autonomous'&&action==='allow')
      return {...item,decision:'allow',reason:'mode'};
    if(!fingerprint||!saved||fingerprint!==saved.fingerprint)
      return {...item,decision:'ask',reason:saved?'changed':'unconfirmed'};
    if(action!=='allow')return {...item,decision:action,reason:'category'};
  }
  if(saved)return {...item,decision:saved.decision,reason:'exception',applied:saved.id};
  return {...item,decision:action,reason:kind==='other'?'unmatched':'category'};
}

export const interactiveMode=mode=>['default','acceptEdits','auto'].includes(mode);

export function inspectAction(project,event) {
  if(event?.hook_event_name!=='PreToolUse'||!interactiveMode(event.permission_mode)||
     !localPath(event.cwd)||!isAbsolute(event.cwd)||relative(project.root,event.cwd)!=='')return;
  const result=inspectTool(project,event);
  // Never turn a local allow into a bypass of Desktop's own checks. In
  // particular, don't spend a one-use allow when Claude still decides.
  if(event.permission_mode!=='default'&&result?.decision==='allow')
    return {...result,decision:'inherit',reason:'native',applied:undefined};
  return result;
}

function inspectTool(project,event){
  const {tool_name:tool,tool_input:input}=event;
  if(!input||typeof input!=='object'||Array.isArray(input))return;
  if(['Read','Write','Edit'].includes(tool)&&typeof input.file_path==='string'){
    const target=checkedPath(project,tool,input.file_path);
    if(!target)return guarded(review(project,'sensitive',tool));
    if(!development(project)&&!source.test(target))return review(project,'sensitive',tool);
    return review(project,tool==='Read'?'read':'edit',tool,target);
  }
  const path=(type,value)=>checkedPath(project,type,value);
  if(development(project)&&(tool==='Grep'||tool==='Glob')){
    const base=input.path??'.';
    const glob=tool==='Glob'?input.pattern:input.glob??'';
    if(typeof glob!=='string'||/(?:^|[\\/])\.|[:\\]|^\/|secret|password|credential|token/i.test(glob)||
      !(path('Directory',base)||path('Read',base)))return guarded(review(project,'sensitive',tool));
    return {kind:'search',tool,decision:project.rules.read,reason:'mode'};
  }
  const web=tool==='WebFetch'||tool==='WebSearch';
  const shell=tool==='Bash'||tool==='PowerShell';
  if(web||shell){
    const value=web?JSON.stringify(input):input.command;
    if(typeof value!=='string')return;
    const literal=tool==='PowerShell'?value.replaceAll('\\','/'):value;
    const task=shell&&plainShell(input)&&taskName(project,literal);
    if(task)return review(project,'test',tool,task,taskFingerprint(project.root,task,project.mode));
    if(shell&&development(project)&&plainShell(input)&&!secret.test(value)){
      const args=words(literal);
      const kind=args&&localCommand(args,path,project);
      if(kind){
        const rule=['search','gitRead'].includes(kind)?'read':'edit';
        const restriction=kind==='install'?project.rules.external:
          ['cleanup','tracked'].includes(kind)?project.rules.sensitive:undefined;
        const decision=[project.rules[rule],restriction].includes('deny')?'deny':
          restriction==='ask'?'ask':project.rules[rule];
        return {kind,tool,decision,reason:decision==='allow'?'mode':'category'};
      }
    }
    const network=web||outbound.test(value);
    const rejectedPath=shell&&development(project)&&/^(?:ls|dir|mkdir|mv|rg|grep|Get-ChildItem|Move-Item|New-Item|Rename-Item|git +(?:diff|add|commit|log|status))\s/i.test(value);
    const kind=network&&(web?exposedValue:secret).test(value)?'exposure':
      shell&&(destructive.test(value)||secret.test(value)||rejectedPath&&!network)?'sensitive':network?'external':'other';
    const result=review(project,kind,tool);
    if(web&&development(project)&&kind==='external'&&result.decision!=='deny'&&project.rules.external!=='ask'){
      const safe=tool==='WebSearch'?typeof input.query==='string'&&input.query.trim():publicPage(input.url);
      return safe?{...result,kind:'web',decision:'allow',reason:'mode'}:guarded(result);
    }
    return shell&&(development(project)||!directNetwork.has(value)||!plainShell(input))?guarded(result):result;
  }
  return review(project,'other','other');
}
