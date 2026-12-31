import {randomUUID} from 'node:crypto';
import {join,relative} from 'node:path';
import {defaults,inspectAction,projectRoot,sameTarget,taskFingerprint} from './approval-policy.mjs';
import {hookStatus,localText,object,projectHook,publish,updateProjectHook} from './approval-settings.mjs';
import {startChannel} from './approval-channel.mjs';

const id=value=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);
const decision=x=>['allow','ask','deny'].includes(x);
const validMode=x=>['cautious','development','autonomous'].includes(x);
const validRules=x=>object(x)&&Object.keys(x).length===Object.keys(defaults).length&&
  Object.keys(defaults).every(k=>decision(x[k]));
const canSave=r=>['read','edit','test'].includes(r.kind)&&typeof r.target==='string'&&
  r.target.length>0&&r.target.length<=260&&(r.kind!=='test'||!!r.fingerprint);
const validRule=r=>object(r)&&id(r.id)&&canSave(r)&&decision(r.decision);
const visible=({fingerprint,...fields})=>fields;
function validProject(p){
  return object(p)&&id(p.id)&&typeof p.root==='string'&&typeof p.enabled==='boolean'&&
    (p.mode===undefined||validMode(p.mode))&&validRules(p.rules)&&Array.isArray(p.exceptions)&&
    p.exceptions.length<=100&&p.exceptions.every(validRule);
}

// All project mutations are synchronous and serialized on the gateway event
// loop. Only the authenticated Dashboard receives paths, rules or history.
export function createApprovals(directory,config=directory){
  const file=join(config,'approvals.local.json');
  const audit=join(directory,'approval-history.local.json');
  let raw,projects=[],revision=randomUUID(),version=0,port,channel,warning;
  let history=[],historyWarning=false;
  const hook=p=>projectHook(directory,p.id);
  const status=p=>hookStatus(p.root,hook(p));
  try{
    raw=localText(file);
    if(raw!==undefined){
      const data=JSON.parse(raw);
      if(data.version!==1||!Array.isArray(data.projects)||!data.projects.every(validProject))throw Error();
      // Existing folders retain their original scope until the owner opts in.
      projects=data.projects.map(p=>({mode:'cautious',...p}));
    }
  }catch{warning='storage'}
  try{
    const saved=JSON.parse(localText(audit)??'[]');
    if(!Array.isArray(saved)||saved.some(r=>!object(r)||!id(r.project)||!id(r.id)))throw Error();
    history=saved.filter(r=>projects.some(p=>p.id===r.project)).slice(0,200);
  }catch{historyWarning=true}
  // Only policy summaries are written. No commands, URLs, transcripts, input
  // bodies, credentials or hook envelopes. Ignore stale projects on reload.
  function record(rows){
    history=rows.slice(0,200);
    version++;
    try{publish(audit,JSON.stringify(history)+'\n');historyWarning=false}
    catch{historyWarning=true}
  }
  function save(next){
    const text=JSON.stringify({version:1,projects:next})+'\n';
    if(Buffer.byteLength(text)>1024*1024)throw Error('limit');
    publish(file,text,raw);
    raw=text;
    projects=next;
    revision=randomUUID();
    version++;
  }
  function snapshot(notice){
    return [200,{revision,version,warning,historyWarning,notice,folderPicker:process.platform==='win32',
      projects:projects.map(p=>({...p,hook:status(p),exceptions:p.exceptions.map(r=>({...visible(r),
        changed:r.kind==='test'&&taskFingerprint(p.root,r.target,p.mode)!==r.fingerprint}))})),
      history:history.map(r=>({...visible(r),canSave:canSave(r)}))}];
  }
  function review(project,event){
    const p=projects.find(item=>item.id===project);
    if(!p?.enabled)return;
    try{
      if(warning||localText(file)!==raw||status(p)!=='installed')return 'ask';
      const result=inspectAction(p,event);
      if(!result)return;
      record([{id:randomUUID(),project,time:new Date().toISOString(),...result},...history]);
      return result.decision;
    }catch{return 'ask'}
  }
  function listen(bound){
    port=bound;
    if(!warning&&projects.some(p=>p.enabled)){
      try{channel=startChannel(directory,port,review)}catch{warning='channel'}
    }
  }
  function close(){
    channel?.close();
    channel=undefined;
  }
  function command(body){
    if(body.action==='list')return snapshot();
    if(warning&&!(warning==='channel'&&body.action==='disable'))return [503];
    if(body.confirmed!==true)return [400];
    if(body.revision!==revision)return [409];
    const p=projects.find(item=>item.id===body.project);
    if(!p&&body.action!=='add')return [404];
    const replace=next=>save(projects.map(item=>item===p?next:item));
    try{
      switch(body.action){
        case 'add':{
          const root=projectRoot(body.root);
          if(projects.some(item=>!relative(root,item.root)))return [409];
          const project={id:randomUUID(),root,mode:'development',rules:{...defaults},enabled:false,exceptions:[]};
          if(status(project)!=='missing')return [422];
          save([...projects,project]);
          break;
        }
        case 'enable':{
          const installed=status(p)==='installed';
          channel??=startChannel(directory,port,review);
          let retain=p.retain;
          try{
            retain=updateProjectHook(p.root,hook(p),true,retain);
            replace({...p,enabled:true,retain});
          }catch(e){
            if(!installed)try{updateProjectHook(p.root,hook(p),false,retain)}catch{}
            if(!projects.some(item=>item.enabled))close();
            throw e;
          }
          break;
        }
        case 'disable':
          // Revoke the grant before touching a file another program can change.
          replace({...p,enabled:false});
          if(!projects.some(item=>item.enabled)){
            close();
            warning=undefined;
          }
          try{updateProjectHook(p.root,hook(p),false,p.retain)}catch{return snapshot('detach')}
          break;
        case 'remove':
          if(p.enabled||status(p)==='installed')return [409];
          save(projects.filter(item=>item!==p));
          record(history.filter(r=>r.project!==p.id));
          break;
        case 'rules':
          if(!validRules(body.rules)||(body.mode!==undefined&&!validMode(body.mode)))return [400];
          replace({...p,rules:body.rules,mode:body.mode??p.mode});
          break;
        case 'remember':{
          const r=history.find(row=>row.project===p.id&&row.id===body.record);
          if(!r||!canSave(r)||!decision(body.decision))return [400];
          if(r.kind==='test'&&taskFingerprint(p.root,r.target,p.mode)!==r.fingerprint)return [409];
          const {kind,tool,target,fingerprint}=r;
          const others=p.exceptions.filter(item=>!sameTarget(item,r));
          if(others.length>=100)return [409];
          replace({...p,exceptions:[{id:randomUUID(),kind,tool,target,fingerprint,decision:body.decision},...others]});
          break;
        }
        case 'forget':
          if(!p.exceptions.some(r=>r.id===body.rule))return [404];
          replace({...p,exceptions:p.exceptions.filter(r=>r.id!==body.rule)});
          break;
        case 'clear':
          record(history.filter(r=>r.project!==p.id));
          break;
        default:return [400];
      }
      return snapshot();
    }catch{return [422]}
  }
  return {listen,close,command,handle:data=>channel?.handle(data),get version(){return version}};
}
