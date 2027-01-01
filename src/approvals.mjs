import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {isAbsolute,join,relative,sep} from 'node:path';
import {defaults,inspectAction,interactiveMode,projectRoot,sameTarget,taskFingerprint} from './approval-policy.mjs';
import {codeDefault,hookStatus,localText,object,projectHook,publish,updateCodeDefault,updateProjectHook,updateUserHooks,userHooks} from './approval-settings.mjs';
import {startChannel} from './approval-channel.mjs';
import {approvalPicker} from './approval-picker.mjs';

const id=value=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);
const decision=x=>['allow','ask','deny'].includes(x);
const validMode=x=>['cautious','development','autonomous'].includes(x);
const validChoice=mode=>validMode(mode)||mode==='follow';
const dependsOnGlobal=p=>p.via==='global'||p.mode==='follow';
const validRules=x=>object(x)&&Object.keys(x).length===Object.keys(defaults).length&&
  Object.keys(defaults).every(k=>decision(x[k])||defaults[k]==='mode'&&x[k]==='mode');
const canSave=r=>['read','edit','test'].includes(r.kind)&&typeof r.target==='string'&&
  r.target.length>0&&r.target.length<=260&&(r.kind!=='test'||!!r.fingerprint);
const validRule=r=>object(r)&&id(r.id)&&canSave(r)&&decision(r.decision)&&
  (r.scope==='day'?Number.isSafeInteger(r.expiresAt):r.scope===undefined||r.scope==='project');
const visible=({fingerprint,session,...fields})=>fields;
const active=r=>r.scope!=='day'||r.expiresAt>Date.now();
const scopeRank={once:0,session:1,day:2,project:3};
const emptyCounts=()=>({allow:0,ask:0,deny:0});
function validProject(p){
  return object(p)&&id(p.id)&&typeof p.root==='string'&&typeof p.enabled==='boolean'&&
    (p.via===undefined||p.via==='global')&&(p.mode===undefined||validChoice(p.mode))&&
    validRules(p.rules)&&Array.isArray(p.exceptions)&&
    p.exceptions.length<=100&&p.exceptions.every(validRule);
}

// All project mutations are synchronous and serialized on the gateway event
// loop. Only the authenticated Dashboard receives paths, rules or history.
export function createApprovals(directory,config=directory,userDir=process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude')){
  const file=join(config,'approvals.local.json');
  const audit=join(directory,'approval-history.local.json');
  const hooks=userHooks(directory);
  const picker=approvalPicker();
  const userStatus=()=>hookStatus(userDir,hooks,true);
  let global={enabled:false,mode:'development',language:'en'};
  let raw,projects=[],revision=randomUUID(),version=0,port,channel,warning;
  let history=[],historyWarning=false;
  let day=new Date().toDateString(),counts={};
  function refreshTime(){
    const today=new Date().toDateString();
    if(today!==day){day=today;counts={};version++}
    for(const p of projects)if(p.exceptions.some(r=>!active(r))){
      p.exceptions=p.exceptions.filter(active);
      version++;
    }
  }
  // Session IDs never enter either file or any Dashboard response.
  const sessions=new Map();
  let temporary=[];
  function grants(p){
    return [...temporary.filter(r=>r.project===p.id),...p.exceptions.filter(active)]
      .sort((a,b)=>scopeRank[a.scope??'project']-scopeRank[b.scope??'project']);
  }
  function changed(){
    revision=randomUUID();
    version++;
  }
  const hook=p=>projectHook(directory,p.id);
  const status=p=>p.via==='global'?userStatus():hookStatus(p.root,hook(p));
  const mode=p=>p.mode==='follow'?global.mode:p.mode;
  const enabled=p=>p.enabled&&(!dependsOnGlobal(p)||global.enabled);
  // Installed project hooks still need an "inherit" reply while paused.
  const needsChannel=()=>global.enabled||projects.some(p=>p.enabled&&!p.via);
  try{
    raw=localText(file);
    if(raw!==undefined){
      const data=JSON.parse(raw);
      if(![1,2,3].includes(data.version)||!Array.isArray(data.projects)||!data.projects.every(validProject))throw Error();
      if(data.version===3){
        if(!object(data.global)||typeof data.global.enabled!=='boolean'||!validMode(data.global.mode)||
          !['en','zh-CN'].includes(data.global.language))throw Error();
        global=data.global;
      }
      // Existing folders retain their original scope until the owner opts in.
      projects=data.projects.map(p=>({mode:'cautious',...p}));
    }
  }catch{warning='storage'}
  try{
    const log=JSON.parse(localText(audit)??'[]');
    const saved=Array.isArray(log)?log:log.history;
    if(!Array.isArray(saved)||saved.some(r=>!object(r)||!id(r.project)||!id(r.id)))throw Error();
    history=saved.filter(r=>projects.some(p=>p.id===r.project)).slice(0,200);
    if(log.day===day&&object(log.counts)){
      for(const p of projects){
        const c=log.counts[p.id];
        if(c&&Object.keys(emptyCounts()).every(key=>Number.isSafeInteger(c[key])&&c[key]>=0))
          counts[p.id]={allow:c.allow,ask:c.ask,deny:c.deny};
      }
    }else if(Array.isArray(log)){
      for(const r of history)if(new Date(r.time).toDateString()===day)count(r);
    }
  }catch{historyWarning=true}
  function count({project,decision}){
    if(['allow','ask','deny'].includes(decision))(counts[project]??=emptyCounts())[decision]++;
  }
  // Only policy summaries are written. No commands, URLs, transcripts, input
  // bodies, credentials or hook envelopes. Ignore stale projects on reload.
  function record(rows){
    history=rows.slice(0,200);
    for(const row of sessions.keys())if(!history.some(item=>item.id===row))sessions.delete(row);
    version++;
    try{publish(audit,JSON.stringify({day,counts,history})+'\n');historyWarning=false}
    catch{historyWarning=true}
  }
  function save(next,settings=global){
    const text=JSON.stringify({version:3,global:settings,projects:next})+'\n';
    if(Buffer.byteLength(text)>1024*1024)throw Error('limit');
    publish(file,text,raw);
    raw=text;
    projects=next;
    global=settings;
    changed();
  }
  function addProject(p){
    save([...projects,p]);
    picker.forgetFolder(p.root);
  }
  function snapshot(notice){
    const shared=userStatus();
    return [200,{revision,version,warning,historyWarning,notice,folderPicker:process.platform==='win32',
      codeDefault:codeDefault(userDir),
      global:{enabled:global.enabled,mode:global.mode,language:global.language,hook:shared},
      projects:projects.map(p=>{
        const hook=p.via==='global'?shared:status(p);
        return {...p,today:counts[p.id]??emptyCounts(),hook,
          customRules:Object.keys(defaults).some(k=>p.rules[k]!==defaults[k]),
          effectiveMode:enabled(p)&&!warning&&hook==='installed'&&(!dependsOnGlobal(p)||shared==='installed')?mode(p):null,
          exceptions:grants(p).map(r=>({scope:'project',...visible(r),
            changed:r.kind==='test'&&taskFingerprint(p.root,r.target,mode(p))!==r.fingerprint}))};
      }),
      history:history.map(r=>({...visible(r),canSave:canSave(r),canSession:sessions.has(r.id)}))}];
  }
  function eligible(root){
    const path=relative(userDir,root);
    return !!relative(root,homedir())&&(isAbsolute(path)||path==='..'||path.startsWith('..'+sep));
  }
  function globalProject(session,event){
    if(!global.enabled||!session||!interactiveMode(event?.permission_mode)||typeof event.cwd!=='string')return;
    const root=projectRoot(event.root);
    if(!isAbsolute(event.cwd)||relative(root,event.cwd)||!eligible(root))return;
    const p=projects.find(item=>!relative(item.root,root));
    if(p)return p.via==='global'?p:undefined;
    if(event.hook_event_name==='PreToolUse'||warning||localText(file)!==raw||userStatus()!=='installed')return;
    if(event.hook_event_name==='UserPromptSubmit')picker.register(session,root,event.permission_mode);
    if(event.hook_event_name==='PostToolUse'){
      const choice=picker.answer(session,root,event);
      if(choice)addProject({id:randomUUID(),via:'global',root,enabled:true,mode:choice,rules:{...defaults},exceptions:[]});
    }
  }
  function review(project,event){
    refreshTime();
    try{
      const session=typeof event?.session_id==='string'&&/^[\w.-]{1,160}$/.test(event.session_id)?event.session_id:undefined;
      const p=project==='global'?globalProject(session,event):projects.find(item=>item.id===project&&!item.via);
      if(!p||!enabled(p)||event.hook_event_name!=='PreToolUse')return;
      if(warning||localText(file)!==raw||status(p)!=='installed'||
        !p.via&&p.mode==='follow'&&userStatus()!=='installed')return 'ask';
      const exceptions=grants(p).filter(r=>!r.session||r.session===session);
      const result=inspectAction({...p,mode:mode(p),exceptions},event);
      if(!result)return;
      const {applied,...summary}=result;
      if(applied&&temporary.some(r=>r.id===applied&&r.scope==='once')){
        temporary=temporary.filter(r=>r.id!==applied);
        changed();
      }
      const row={id:randomUUID(),project:p.id,time:new Date().toISOString(),...summary};
      if(session&&canSave(row))sessions.set(row.id,session);
      count(row);
      record([row,...history]);
      return result.decision;
    }catch{return 'ask'}
  }
  function listen(bound){
    port=bound;
    if(!warning&&needsChannel()){
      try{channel=startChannel(directory,port,review)}catch{warning='channel'}
    }
  }
  function close(){
    channel?.close();
    channel=undefined;
  }
  function stopIfIdle(){
    if(!needsChannel()){
      close();
      warning=undefined;
    }
  }
  function setGlobal(body){
    if(typeof body.enabled!=='boolean')return [400];
    if(!body.enabled){
      save(projects,{...global,enabled:false});
      picker.clear();
      const paused=new Set(projects.filter(dependsOnGlobal).map(p=>p.id));
      temporary=temporary.filter(r=>!paused.has(r.project));
      for(const row of history)if(paused.has(row.project))sessions.delete(row.id);
      stopIfIdle();
      try{updateUserHooks(userDir,hooks,false,global.retain)}catch{return snapshot('globalDetach')}
    }else{
      if(!validMode(body.mode)||!['zh-CN','en'].includes(body.language))return [400];
      if(localText(file)!==raw)return [409];
      const installed=userStatus();
      let retain=global.retain;
      channel??=startChannel(directory,port,review);
      try{
        retain=updateUserHooks(userDir,hooks,true,retain);
        save(projects,{enabled:true,mode:body.mode,language:body.language,retain});
        picker.clear();
      }catch(e){
        if(installed==='missing')try{updateUserHooks(userDir,hooks,false,retain)}catch{}
        stopIfIdle();
        throw e;
      }
    }
    return snapshot();
  }
  function command(body){
    refreshTime();
    if(body.action==='list')return snapshot();
    if(warning&&!(warning==='channel'&&(body.action==='disable'||body.action==='global'&&body.enabled===false)))return [503];
    if(body.confirmed!==true)return [400];
    if(body.revision!==revision)return [409];
    const p=projects.find(item=>item.id===body.project);
    if(!p&&!['add','global','codeDefault'].includes(body.action))return [404];
    const replace=next=>save(projects.map(item=>item===p?next:item));
    try{
      switch(body.action){
        case 'codeDefault':
          if(!['default','unset'].includes(body.mode)||typeof body.previous!=='string')return [400];
          if(!updateCodeDefault(userDir,body.previous,body.mode))return [409];
          changed();
          return snapshot();
        case 'global':return setGlobal(body);
        case 'add':{
          const root=projectRoot(body.root);
          if(projects.some(item=>!relative(root,item.root)))return [409];
          const project={id:randomUUID(),root,mode:'development',rules:{...defaults},enabled:false,exceptions:[]};
          if(body.via==='global'){
            if(!global.enabled||userStatus()!=='installed')return [409];
            if(!eligible(root)||!validChoice(body.mode))return [422];
            Object.assign(project,{via:'global',mode:body.mode,enabled:true});
          }else if(body.via!==undefined||status(project)!=='missing')return [422];
          addProject(project);
          break;
        }
        case 'enable':{
          if(p.via==='global'){
            if(!global.enabled||userStatus()!=='installed')return [409];
            replace({...p,enabled:true});
            break;
          }
          const installed=status(p)==='installed';
          channel??=startChannel(directory,port,review);
          let retain=p.retain;
          try{
            retain=updateProjectHook(p.root,hook(p),true,retain);
            replace({...p,enabled:true,retain});
          }catch(e){
            if(!installed)try{updateProjectHook(p.root,hook(p),false,retain)}catch{}
            stopIfIdle();
            throw e;
          }
          break;
        }
        case 'disable':
          // Revoke the grant before touching a file another program can change.
          replace({...p,enabled:false});
          temporary=temporary.filter(r=>r.project!==p.id);
          for(const row of history)if(row.project===p.id)sessions.delete(row.id);
          stopIfIdle();
          if(!p.via)try{updateProjectHook(p.root,hook(p),false,p.retain)}catch{return snapshot('detach')}
          break;
        case 'remove':
          if(p.enabled||!p.via&&status(p)==='installed')return [409];
          save(projects.filter(item=>item!==p));
          delete counts[p.id];
          record(history.filter(r=>r.project!==p.id));
          break;
        case 'rules':
          if(!validRules(body.rules)||(body.mode!==undefined&&!validChoice(body.mode)))return [400];
          if(body.mode==='follow'&&p.mode!=='follow'&&(!global.enabled||userStatus()!=='installed'))return [409];
          replace({...p,rules:body.rules,mode:body.mode??p.mode});
          break;
        case 'remember':{
          const r=history.find(row=>row.project===p.id&&row.id===body.record);
          if(!r||!canSave(r)||!decision(body.decision))return [400];
          if(r.kind==='test'&&taskFingerprint(p.root,r.target,mode(p))!==r.fingerprint)return [409];
          const {kind,tool,target,fingerprint}=r;
          const scope=body.scope===undefined?'project':body.scope;
          const session=sessions.get(r.id);
          if(!['once','session','day','project'].includes(scope)||(scope==='session'&&!session))return [400];
          const rule={id:randomUUID(),kind,tool,target,fingerprint,decision:body.decision,scope};
          const memory=scope==='once'||scope==='session';
          if(memory&&!enabled(p))return [400];
          const remaining=item=>!sameTarget(item,r)||(item.scope??'project')!==scope||(memory&&item.session!==session);
          if(grants(p).filter(remaining).length>=100)return [409];
          if(memory){
            temporary=[{...rule,project:p.id,session},...temporary.filter(x=>x.project!==p.id||remaining(x))];
            changed();
          }else{
            if(scope==='day')rule.expiresAt=Date.now()+86400000;
            const others=p.exceptions.filter(active).filter(remaining);
            replace({...p,exceptions:[rule,...others]});
          }
          break;
        }
        case 'forget':
          if(temporary.some(r=>r.project===p.id&&r.id===body.rule)){
            temporary=temporary.filter(r=>r.id!==body.rule);
            changed();
            break;
          }
          if(!p.exceptions.some(r=>r.id===body.rule))return [404];
          replace({...p,exceptions:p.exceptions.filter(r=>r.id!==body.rule)});
          break;
        case 'clear':
          delete counts[p.id];
          record(history.filter(r=>r.project!==p.id));
          break;
        default:return [400];
      }
      return snapshot();
    }catch{return [422]}
  }
  const offer=(session,input)=>global.enabled&&!warning&&picker.offer(session,input,global);
  return {listen,close,command,offer,handle:data=>channel?.handle(data),get version(){refreshTime();return version}};
}
