import {locale,t} from './i18n.js';

const $=name=>document.getElementById('approval'+name);
const categories=['read','edit','test','external','sensitive','exposure'];
const decisions=['allow','ask','deny'];
const actionLabel={enable:'approvalEnable',disable:'approvalDisable',remove:'approvalRemove',
  rules:'save',clear:'approvalClear',remember:'approvalRemember',forget:'approvalForget',mode:'approvalChangeMode'};
const el=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
const badge=value=>el('span',t(`decision_${value}`),'badge decision-'+value);
const options=(select,values,current)=>{
  select.replaceChildren(...values.map(value=>new Option(t(value?'decision_'+value:'approvalAll'),value)));
  select.value=current;
};

export function approvalPage(history,project,filter,page){
  const entries=history.filter(r=>r.project===project&&(!filter||r.decision===filter));
  const pages=Math.max(1,Math.ceil(entries.length/10));
  page=Math.max(1,Math.min(pages,page));
  return {page,pages,rows:entries.slice((page-1)*10,page*10)};
}

export function approvalPanel(admin){
  const dialog=$('Dialog'),editor=$('Editor');
  let state,selected,draft,stale=false,page=1,request,confirmation,lastVersion;
  const project=()=>state?.projects.find(p=>p.id===selected);
  const edited=()=>draft?categories.filter(k=>draft[k]!==project()?.rules[k]):[];
  const message=(key,error=false)=>{
    $('Message').textContent=key?t(key):'';
    $('Message').hidden=!key;
    $('Message').classList.toggle('problem',error);
  };

  function reset(){
    request=state=selected=draft=confirmation=lastVersion=undefined;
    stale=false;
    page=1;
    if(dialog.open)dialog.close();
    editor.hidden=$('Reload').hidden=$('Add').hidden=true;
    editor.disabled=$('Reload').disabled=false;
    $('Unlock').hidden=false;
    $('Unlock').disabled=admin.unlocking;
    $('Root').value='';
    $('Submit').disabled=true;
    for(const name of ['Scope','Description','Risk','Project','FullPath','Rows','Log','Filter','Exceptions','Warning',
      'ModeHint','Allowed','Asked','Denied','DurationHint'])
      $(name).replaceChildren();
    $('Warning').hidden=true;
    message();
  }

  function editState(){
    const dirty=edited().length>0;
    $('Discard').disabled=!dirty;
    $('Save').disabled=!dirty||stale;
    for(const name of ['New','Project','Mode','Enable','Remove','Disable','Browse','Submit'])
      $(name).disabled=dirty||(name==='Submit'&&!$('Root').value.trim());
    for(const b of editor.querySelectorAll('.individual'))b.disabled=dirty;
    if(dirty)message(stale?'approvalStale':'approvalUnsaved',stale);
    else message();
  }
  function renderRules(p){
    $('Rows').replaceChildren(...categories.map(kind=>{
      const row=el('div',undefined,'approvalRow');
      const label=el('label',t(`rule_${kind}`)),description=el('p',t(`hint_${kind}`)),select=el('select');
      label.htmlFor=select.id='rule-'+kind;
      description.id='hint-'+kind;
      select.setAttribute('aria-describedby',description.id);
      const modes=['external','sensitive'].includes(kind);
      options(select,modes?['mode',...decisions]:decisions,draft[kind]);
      select.onchange=()=>{draft[kind]=select.value;editState()};
      row.append(label,description,select);
      return row;
    }));
  }
  function overview(p){
    $('Mode').value=p.mode;
    $('ModeHint').textContent=t(`modeHint_${p.mode}`);
    $('Allowed').textContent=t('approvalAllowed',{count:p.today.allow});
    $('Asked').textContent=t('approvalAsked',{count:p.today.ask});
    $('Denied').textContent=t('approvalDenied',{count:p.today.deny});
    $('Exceptions').replaceChildren(...p.exceptions.map(r=>entry(r,'forget')));
  }
  function entry(r,action){
    const row=el('div',undefined,'approvalEntry');
    const detail=el('div');
    const target=el('bdi',r.target||t(`rule_${r.kind}`));
    detail.append(el('strong',r.tool+' · '),target);
    if(r.time){
      const time=el('time',new Date(r.time).toLocaleString(locale,{hour12:false}));
      time.dateTime=r.time;
      row.append(time);
      detail.append(el('p',t(`reason_${r.reason}`)));
    }else{
      const duration=r.expiresAt?t('approvalUntil',{time:new Date(r.expiresAt).toLocaleString(locale,{hour12:false})}):t(`scope_${r.scope}`);
      detail.append(el('p',duration));
      if(r.changed)detail.append(el('p',t('reason_changed'),'problem'));
    }
    row.append(detail,badge(r.decision));
    if(action==='forget'||r.canSave){
      const button=el('button',t(actionLabel[action]),'individual'+(action==='forget'?' remove':''));
      button.disabled=edited().length>0;
      button.onclick=()=>confirmChange(action,r);
      row.append(button);
    }
    return row;
  }
  function renderHistory(){
    const result=approvalPage(state.history,selected,$('Filter').value,page);
    page=result.page;
    $('Empty').hidden=!!result.rows.length;
    $('Log').replaceChildren(...result.rows.map(r=>entry(r,'remember')));
    $('Count').textContent=page+' / '+result.pages;
    $('Prev').disabled=page<=1;
    $('Next').disabled=page>=result.pages;
    $('Clear').disabled=!state.history.some(r=>r.project===selected);
  }
  function render(){
    const p=project();
    const warn={storage:'approvalStorage',channel:'approvalChannel'}[state.warning]||
      (state.notice==='detach'?'approvalDetach':state.historyWarning?'approvalAuditError':null);
    $('Warning').hidden=!warn;
    $('Warning').textContent=warn?t(warn):'';
    const unavailable=state.warning==='channel';
    editor.hidden=state.warning==='storage';
    $('New').hidden=$('Tabs').hidden=$('Overview').hidden=unavailable;
    if(unavailable)$('Add').hidden=true;
    for(const tab of ['Rules','History','Trust'])
      $(tab).hidden=unavailable||$(tab+'Tab').getAttribute('aria-selected')!=='true';
    $('Browse').hidden=!state.folderPicker;
    $('Cancel').hidden=!p;
    $('Select').hidden=$('Detail').hidden=!p||!$('Add').hidden;
    if(!p){$('Add').hidden=false;return}
    $('Project').replaceChildren(...state.projects.map(item=>new Option(item.root.split(/[\\/]/).at(-1)+' · '+item.root,item.id)));
    $('Project').value=p.id;
    $('FullPath').textContent=$('Project').title=p.root;
    const installed=p.hook==='installed',broken=['blocked','invalid'].includes(p.hook);
    const good=p.enabled&&installed,needsHelp=unavailable||broken||p.enabled!==installed;
    $('State').className='badge '+(needsHelp?'decision-ask':good?'ok':'decision-inherit');
    $('State').textContent=t(needsHelp?'approvalCheck':good?'approvalActive':'approvalInactive');
    $('Hint').textContent=unavailable?'':t(broken?'approvalInvalid':good?'approvalOnHint':
      p.enabled?'approvalMissing':installed?'approvalDetach':'approvalOffHint');
    $('Enable').hidden=unavailable||good||broken;
    $('Enable').className='primary';
    $('Enable').textContent=t(p.enabled?'approvalRepair':'approvalEnable');
    $('Disable').hidden=!p.enabled&&!installed;
    $('Remove').hidden=unavailable||p.enabled||installed;
    options($('Filter'),['',...decisions,'inherit'],$('Filter').value);
    draft??={...p.rules};
    overview(p);
    renderRules(p);
    renderHistory();
    editState();
  }

  function apply(next,action,poll){
    const changed=next.revision!==state?.revision;
    if(action==='list'&&changed&&edited().length){
      stale=true;
      message('approvalStale',true);
      return;
    }
    state=next;
    if(action==='add'||!project()){
      selected=action==='add'?next.projects.at(-1).id:next.projects[0]?.id;
      page=1;
      $('Filter').value='';
      $('Add').hidden=true;
      $('Root').value='';
      $('Submit').disabled=true;
    }
    if(changed){draft=undefined;stale=false}
    if(poll&&!changed&&project()){
      // New audit rows must never reset a rule in progress.
      overview(project());
      renderHistory();
      if(!next.historyWarning&&!next.notice&&!next.warning&&!$('Warning').textContent)return;
    }
    render();
    if(action!=='list')message(action==='disable'?'approvalNewSession':'approvalDone');
  }

  async function send(action,fields={},poll=false){
    if(!admin.authenticated)return;
    const read=action==='list',choose=action==='choose';
    if(request&&(read||request.action!=='list'))return;
    const owner=request={action};
    const body=read?{action}:choose?{action,language:locale}:
      {action,project:selected,revision:state.revision,confirmed:true,...fields};
    if(!read)editor.disabled=true;
    $('Reload').disabled=true;
    if(!state||!read)message('loading');
    try{
      const response=await admin.post('approvals',body,choose?130000:8000);
      if(!response.ok)throw Error(response.status);
      const data=await response.json();
      if(owner!==request||!admin.authenticated)return;
      if(choose){
        if(data.root)$('Root').value=data.root;
        $('Submit').disabled=!$('Root').value.trim();
        message();
      }else{
        if(read&&!state)message();
        apply(data,action,poll);
      }
    }catch(error){
      if(owner===request)message(choose?'approvalPickerError':error.message==='409'?'approvalConflict':
        read?'approvalFailed':'approvalWriteError',true);
    }finally{
      if(owner===request){
        request=undefined;
        editor.disabled=$('Reload').disabled=false;
      }
    }
  }

  function confirmChange(action,row,mode){
    const saved=project();
    if(action!=='rules'&&edited().length)return message('approvalUnsaved');
    const rules=action==='rules'?draft:saved.rules;
    const changes=edited().map(k=>t(`rule_${k}`)+' · '+t(`decision_${saved.rules[k]}`)+' → '+t(`decision_${rules[k]}`)).join('\n');
    const title=action==='enable'?$('Enable').textContent:t(actionLabel[action]);
    $('DialogTitle').textContent=$('Confirm').textContent=title;
    $('Scope').textContent=saved.root+(row?'\n'+row.tool+' · '+row.target:'');
    const from=t(`mode_${saved.mode}`),to=mode?t(`mode_${mode}`):from;
    $('Description').textContent=t(`approvalDialog_${action}`,{changes,from,to});
    if(action==='mode'||action==='enable')$('Description').textContent+='\n'+t(`modeHint_${mode??saved.mode}`);
    const highRisk=['rules','enable'].includes(action)&&['external','sensitive','exposure'].some(k=>rules[k]==='allow');
    const autonomous=(action==='mode'&&mode==='autonomous')||(action==='enable'&&saved.mode==='autonomous');
    $('Risk').textContent=autonomous?t('approvalAutoRisk'):highRisk?t('approvalRisk'):
      action==='remember'&&row.kind==='test'?t('approvalTaskTrust'):'';
    $('Risk').hidden=!$('Risk').textContent;
    $('DecisionRow').hidden=action!=='remember';
    if(action==='remember'){
      options($('Choice'),decisions,row.decision==='ask'?'allow':row.decision);
      const scopes=['once','session','day','project'];
      $('Duration').replaceChildren(...scopes.map(scope=>{
        const option=new Option(t(`scope_${scope}`),scope);
        option.disabled=scope==='session'?!row.canSession||!saved.enabled:scope==='once'&&!saved.enabled;
        return option;
      }));
      $('Duration').value=!saved.enabled?'day':row.canSession?'session':'once';
      $('Duration').onchange=()=>$('DurationHint').textContent=t(`scopeHint_${$('Duration').value}`);
      $('Duration').onchange();
    }
    confirmation={action,revision:state.revision,rule:row?.id,mode};
    dialog.returnValue='';
    dialog.showModal();
  }
  dialog.onclose=()=>{
    const current=confirmation;
    confirmation=undefined;
    if(dialog.returnValue!=='confirm'||!current)return;
    const {action,revision,rule}=current;
    if(revision!==state?.revision)return message('approvalConflict',true);
    if(action==='mode')return send('rules',{rules:project().rules,mode:current.mode});
    send(action,action==='rules'?{rules:draft}:action==='remember'?{record:rule,decision:$('Choice').value,scope:$('Duration').value}:
      action==='forget'?{rule}:{});
  };

  $('Unlock').onclick=()=>admin.requireSession();
  $('Reload').onclick=()=>send('list');
  $('Mode').onchange=()=>{
    const mode=$('Mode').value;
    $('Mode').value=project().mode;
    if(mode!==project().mode)confirmChange('mode',undefined,mode);
  };
  $('Project').onchange=()=>{
    selected=$('Project').value;
    draft=undefined;
    page=1;
    $('Filter').value='';
    render();
  };
  $('New').onclick=()=>{
    $('Add').hidden=false;
    $('Select').hidden=$('Detail').hidden=true;
    message();
    $('Root').focus();
  };
  $('Cancel').onclick=()=>{
    $('Root').value='';
    $('Submit').disabled=$('Add').hidden=true;
    $('Select').hidden=$('Detail').hidden=false;
    message();
    $('New').focus();
  };
  $('Browse').onclick=()=>send('choose');
  $('Root').oninput=()=>{$('Submit').disabled=!$('Root').value.trim()};
  $('Add').onsubmit=e=>{
    e.preventDefault();
    if(!$('Submit').disabled)send('add',{root:$('Root').value.trim()});
  };
  $('Discard').onclick=()=>{
    draft=undefined;
    render();
    if(stale){stale=false;send('list')}
  };
  for(const [name,action] of Object.entries({Enable:'enable',Disable:'disable',Remove:'remove',Save:'rules',Clear:'clear'})){
    $(name).onclick=()=>confirmChange(action);
  }
  $('Filter').onchange=()=>{page=1;renderHistory()};
  $('Prev').onclick=()=>{page--;renderHistory()};
  $('Next').onclick=()=>{page++;renderHistory()};

  function update(version,force=false){
    if(!admin.authenticated||!admin.available()||version==null){
      if(state||request||force||$('Unlock').hidden)reset();
      $('Unlock').disabled=admin.unlocking||!admin.available()||version==null;
      $('Unlock').textContent=t(admin.unlocking?'checking':'approvalView');
      return;
    }
    if(document.getElementById('approvals').hidden)return;
    $('Unlock').hidden=true;
    $('Reload').hidden=false;
    if(force&&state)render();
    if((force||lastVersion!==version)&&!stale&&!dialog.open&&!request){
      lastVersion=version;
      send('list',{},!force);
    }
  }
  function open(version){
    update(version,true);
    // Verify only when the owner explicitly opens this tab. Background polls
    // must neither renew expired sessions nor unlock model editing.
    if(!admin.authenticated&&!$('Unlock').disabled)admin.requireSession();
  }
  window.addEventListener('pagehide',reset);
  return {update,open};
}
