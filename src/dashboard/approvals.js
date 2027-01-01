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

  const globalModes=[...$('GlobalChoices').querySelectorAll('input')];
  const globalReady=()=>state.global?.enabled&&state.global.hook==='installed'&&!state.warning;
  const selectedMode=()=>globalModes.find(r=>r.checked).value;
  const modeName=m=>m==='follow'?t('approvalFollowing',{mode:t(`mode_${state.global.mode}`)}):t(`mode_${m}`);
  const modeOptions=(select,follow,choice)=>{
    const values=globalModes.map(m=>m.value);
    if(follow)values.unshift('follow');
    select.replaceChildren(...values.map(value=>new Option(modeName(value),value)));
    select.value=choice;
  };
  let globalDraft;
  function compareModes(){
    const yes='automatic',ask='confirmAction',no='blockAction';
    const rows=[
      ['actionSource',yes,yes,yes],
      ['actionConfig',ask,yes,yes],
      ['actionWeb',ask,yes,yes],
      ['actionGit','claudeChecks',yes,yes],
      ['actionTask','checkExact','checkTask',yes],
      ['actionInstall',ask,ask,yes],
      ['actionClean',ask,yes,yes],
      ['actionRecoverable',ask,ask,yes],
      ['actionProtected',ask,ask,ask],
      ['actionExposure',no,no,no]
    ];
    $('CompareRows').replaceChildren(...rows.map(([action,...values])=>{
      const tr=el('tr'),th=el('th',t(action));
      th.scope='row';
      tr.append(th,...values.map(value=>el('td',t(value),value)));
      return tr;
    }));
  }
  function renderCodeDefault(dirty){
    const current=state.codeDefault,manual=current==='default';
    $('CodeDefault').hidden=!current;
    if(!current)return;
    const labels={default:'Manual',acceptEdits:'Accept edits',auto:'Auto',plan:'Plan',
      dontAsk:"Don't ask",bypassPermissions:'Bypass permissions'};
    const blocked=current==='invalid'||['invalid','blocked'].includes(state.global?.hook);
    $('CodeState').textContent=labels[current]??t(blocked?'approvalCheck':'approvalCodeUnset');
    $('CodeState').className='badge '+(manual?'ok':blocked?'decision-ask':'decision-inherit');
    $('CodeHelp').textContent=t(blocked?'approvalGlobalInvalid':'approvalCodeHelp');
    $('CodeApply').hidden=blocked||!!state.warning;
    $('CodeApply').disabled=dirty||!!globalDraft;
    $('CodeApply').textContent=t(manual?'approvalCodeClear':'approvalCodeSet');
  }
  $('CodeApply').onclick=()=>{
    const previous=state.codeDefault,clear=previous==='default';
    showConfirmation({action:'codeDefault',fields:{previous,mode:clear?'unset':'default'}},
      $('CodeApply').textContent,t('approvalGlobalScope'),
      t(clear?'approvalCodeClearPrompt':'approvalCodeSetPrompt',{mode:$('CodeState').textContent}));
  };
  function renderGlobal(){
    const g=state.global;
    $('Global').hidden=!g;
    if(!g)return;
    const dirty=edited().length>0;
    renderCodeDefault(dirty);
    const blocked=['blocked','invalid'].includes(g.hook);
    const repair=g.enabled&&!globalReady()||!g.enabled&&['installed','partial'].includes(g.hook);
    const changing=g.enabled&&globalDraft&&globalDraft!==g.mode;
    const needsHelp=blocked||repair;
    $('GlobalState').className='badge '+(needsHelp?'decision-ask':g.enabled?'ok':'decision-inherit');
    $('GlobalState').textContent=t(needsHelp?'approvalCheck':g.enabled?'approvalGlobalState':'approvalInactive',{mode:modeName(g.mode)});
    $('GlobalHelp').textContent=t(blocked?'approvalGlobalInvalid':repair?'approvalGlobalMissing':changing?'approvalGlobalDirty':
      g.enabled?'approvalGlobalOn':'approvalGlobalOff',{mode:modeName(g.mode)});
    $('GlobalHelp').classList.toggle('problem',needsHelp||!!changing);
    for(const radio of globalModes){
      radio.checked=radio.value===(globalDraft??g.mode);
      radio.disabled=dirty||blocked||!!state.warning;
    }
    $('GlobalApply').textContent=t(repair?'approvalGlobalRepair':g.enabled?'approvalGlobalApply':'approvalGlobalEnable');
    $('GlobalApply').hidden=!!state.warning||blocked||g.enabled&&!changing&&!repair;
    $('GlobalDisable').hidden=!!changing||!g.enabled&&!repair;
    $('GlobalCancel').hidden=!changing;
    for(const name of ['GlobalApply','GlobalDisable','GlobalCancel'])$(name).disabled=dirty;
    $('Guide').textContent=t(globalReady()?'approvalGuideOn':'approvalGuideOff');
  }
  function globalConfirm(enable){
    const g=state.global,mode=selectedMode();
    const title=$(enable?'GlobalApply':'GlobalDisable').textContent;
    const change=enable&&globalReady();
    const description=t(!enable?'approvalGlobalStop':change?'approvalGlobalChange':'approvalGlobalInvite',
      {mode:modeName(mode),from:modeName(g.mode),to:modeName(mode)});
    showConfirmation({action:'global',fields:enable?{enabled:true,mode,language:locale}:{enabled:false}},
      title,t('approvalGlobalScope'),description+(enable?'\n'+t(`modeHint_${mode}`):''),
      enable&&mode==='autonomous'?t('approvalAutoRisk'):'');
  }
  for(const radio of globalModes)radio.onchange=()=>{
    message();
    globalDraft=selectedMode()===state.global.mode?undefined:selectedMode();
    renderGlobal();
  };
  $('GlobalCancel').onclick=()=>{globalDraft=undefined;renderGlobal();globalModes.find(r=>r.checked).focus()};
  $('GlobalApply').onclick=()=>globalConfirm(true);
  $('GlobalDisable').onclick=()=>globalConfirm(false);

  function reset(){
    globalDraft=undefined;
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
    $('Project').removeAttribute('title');
    $('GlobalState').textContent=$('GlobalHelp').textContent=$('Guide').textContent='';
    $('CodeDefault').hidden=true;
    $('CodeState').textContent=$('CodeHelp').textContent=$('CodeApply').textContent='';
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
    renderGlobal();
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
    const active=p.mode==='follow'?state.global.mode:p.mode;
    $('ModeHint').textContent=t(`modeHint_${active}`)+(p.exceptions.length||p.customRules?' '+t('approvalLocalRules'):'');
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
      ({detach:'approvalDetach',globalDetach:'approvalGlobalDetach'}[state.notice])||
      (state.historyWarning?'approvalAuditError':!state.global?'approvalGlobalUnavailable':null);
    $('Warning').hidden=!warn;
    $('Warning').textContent=warn?t(warn):'';
    const unavailable=state.warning==='channel';
    editor.hidden=state.warning==='storage';
    compareModes();
    renderGlobal();
    $('New').hidden=$('Tabs').hidden=$('Overview').hidden=unavailable;
    if(unavailable)$('Add').hidden=true;
    for(const tab of ['Rules','History','Trust'])
      $(tab).hidden=unavailable||$(tab+'Tab').getAttribute('aria-selected')!=='true';
    const shared=globalReady();
    $('Browse').hidden=!state.folderPicker;
    $('Select').hidden=!$('Add').hidden;
    $('Project').hidden=$('FullPath').hidden=!p;
    $('NoProjects').hidden=!!p;
    $('NoProjects').textContent=t(shared?'approvalNoShared':'approvalNoProjects');
    $('Preset').hidden=!shared;
    $('New').textContent=t(shared?'approvalPreset':'approvalAdd');
    $('Submit').textContent=t(shared?'approvalPresetSave':'approvalAdd');
    $('AddHint').textContent=t(shared?'approvalPresetHint':'approvalAddHint');
    if(shared)modeOptions($('AddMode'),true,$('AddMode').value||'follow');
    $('Detail').hidden=!p||!$('Add').hidden;
    if(!p){$('Project').replaceChildren();$('FullPath').textContent='';return}
    $('Project').replaceChildren(...state.projects.map(item=>{
      const label=item.enabled?modeName(item.mode):t('approvalInactive');
      return new Option(item.root.split(/[\\/]/).at(-1)+' · '+label+' · '+item.root,item.id);
    }));
    $('Project').value=p.id;
    $('FullPath').textContent=$('Project').title=p.root;
    const linked=p.via==='global';
    const installed=p.hook==='installed',broken=['blocked','invalid'].includes(p.hook);
    const follows=p.mode==='follow';
    const paused=(linked||follows)&&!state.global.enabled&&p.enabled;
    const good=!!(p.effectiveMode??(!state.global&&p.enabled&&installed));
    const needsHelp=unavailable||((linked||follows)&&state.global.enabled&&!shared)||(!linked&&(broken||p.enabled!==installed));
    const actual=p.effectiveMode??p.mode;
    $('State').className='badge '+(needsHelp?'decision-ask':good?'ok':'decision-inherit');
    $('State').textContent=t(needsHelp?'approvalCheck':paused?'approvalPaused':good?'approvalCurrentMode':'approvalInactive',
      {mode:modeName(actual)});
    const sharedHint=needsHelp?'approvalGlobalHint':paused?'approvalPausedHint':
      !p.enabled?'approvalSharedOff':p.mode==='follow'?'approvalLinked':'approvalFixed';
    $('Hint').textContent=unavailable?'':t(linked||follows&&installed?sharedHint:broken?'approvalInvalid':good?
      (shared?'approvalLocalOnly':'approvalOnHint'):p.enabled?'approvalMissing':installed?'approvalDetach':'approvalOffHint');
    $('Enable').hidden=unavailable||good||broken||(linked||follows)&&!shared;
    $('Enable').className='primary';
    $('Enable').textContent=t(p.enabled?'approvalRepair':'approvalEnable');
    $('Disable').hidden=!p.enabled&&(linked||!installed);
    $('Remove').hidden=unavailable||p.enabled||!linked&&installed;
    options($('Filter'),['',...decisions,'inherit'],$('Filter').value);
    draft??={...p.rules};
    modeOptions($('Mode'),shared||follows,p.mode);
    overview(p);
    renderRules(p);
    renderHistory();
    editState();
  }

  function apply(next,action,poll){
    const changed=next.revision!==state?.revision;
    const changingDefault=action==='global'&&globalReady()&&next.global?.enabled;
    if(action==='list'&&changed&&edited().length){
      stale=true;
      message('approvalStale',true);
      return;
    }
    if(action==='global'||state?.global?.mode!==next.global?.mode||state?.global?.enabled!==next.global?.enabled)globalDraft=undefined;
    state=next;
    if(action==='add'||(!project()&&($('Add').hidden||!poll||selected))){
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
      renderCodeDefault(edited().length>0);
      overview(project());
      renderHistory();
      if(!next.historyWarning&&!next.notice&&!next.warning&&!$('Warning').textContent)return;
    }
    render();
    if(action==='global')message(changingDefault?'approvalGuideChange':state.global.enabled?'approvalGlobalStarted':'approvalGlobalStopped');
    else if(action==='codeDefault')message(state.codeDefault==='default'?'approvalCodeSaved':'approvalCodeCleared');
    else if(action!=='list')message(['disable','enable'].includes(action)&&!project()?.via?'approvalNewSession':'approvalDone');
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
        read?'approvalFailed':action==='codeDefault'?'approvalCodeError':action==='global'?'approvalGlobalError':'approvalWriteError',true);
    }finally{
      if(owner===request){
        request=undefined;
        editor.disabled=$('Reload').disabled=false;
      }
    }
  }

  function showConfirmation(change,title,scope,description,risk){
    $('DialogTitle').textContent=$('Confirm').textContent=title;
    $('Scope').textContent=scope;
    $('Description').textContent=description;
    $('Risk').textContent=risk||'';
    $('Risk').hidden=!risk;
    $('DecisionRow').hidden=change.action!=='remember';
    confirmation={...change,revision:state.revision};
    dialog.returnValue='';
    dialog.showModal();
  }
  function confirmChange(action,row,mode){
    const saved=project();
    if(action!=='rules'&&edited().length)return message('approvalUnsaved');
    const rules=action==='rules'?draft:saved.rules;
    const changes=edited().map(k=>t(`rule_${k}`)+' · '+t(`decision_${saved.rules[k]}`)+' → '+t(`decision_${rules[k]}`)).join('\n');
    const title=action==='enable'?$('Enable').textContent:t(actionLabel[action]);
    const scope=saved.root+(row?'\n'+row.tool+' · '+row.target:'');
    const special=saved.via==='global'&&{enable:'approvalSharedEnable',disable:'approvalSharedDisable',remove:'approvalSharedRemove'}[action];
    const from=modeName(saved.mode),to=mode?modeName(mode):from;
    const active=(mode??saved.mode)==='follow'?state.global.mode:mode??saved.mode;
    let description=t(special||'approvalDialog_'+action,{changes,from,to});
    if(action==='mode'||action==='enable')description+='\n'+t(`modeHint_${active}`);
    const highRisk=['rules','enable'].includes(action)&&['external','sensitive','exposure'].some(k=>rules[k]==='allow');
    const autonomous=(action==='mode'||action==='enable')&&active==='autonomous';
    const risk=autonomous?t('approvalAutoRisk'):highRisk?t('approvalRisk'):
      action==='remember'&&row.kind==='test'?t('approvalTaskTrust'):'';
    showConfirmation({action,rule:row?.id,mode},title,scope,description,risk);
    if(action==='remember'){
      options($('Choice'),decisions,row.decision==='ask'?'allow':row.decision);
      const scopes=['once','session','day','project'];
      $('Duration').replaceChildren(...scopes.map(scope=>{
        const option=new Option(t(`scope_${scope}`),scope);
        option.disabled=scope==='session'?!row.canSession||!saved.effectiveMode:scope==='once'&&!saved.effectiveMode;
        return option;
      }));
      $('Duration').value=!saved.effectiveMode?'day':row.canSession?'session':'once';
      $('Duration').onchange=()=>$('DurationHint').textContent=t(`scopeHint_${$('Duration').value}`);
      $('Duration').onchange();
    }

  }
  dialog.onclose=()=>{
    const current=confirmation;
    confirmation=undefined;
    if(dialog.returnValue!=='confirm'||!current)return;
    const {action,revision,rule}=current;
    if(revision!==state?.revision)return message('approvalConflict',true);
    if(current.fields)return send(action,current.fields);
    if(action==='mode')return send('rules',{rules:project().rules,mode:current.mode});
    send(action,action==='rules'?{rules:draft}:action==='remember'?{record:rule,decision:$('Choice').value,scope:$('Duration').value}:
      action==='forget'?{rule}:{});
  };

  $('Unlock').onclick=()=>admin.requireSession();
  $('Reload').onclick=()=>send('list');
  $('Mode').onchange=()=>{
    message();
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
    $('AddMode').value='follow';
    $('Select').hidden=$('Detail').hidden=true;
    message();
    $('Root').focus();
  };
  $('Cancel').onclick=()=>{
    $('Root').value='';
    $('Submit').disabled=$('Add').hidden=true;
    render();
    message();
    $('New').focus();
  };
  $('Browse').onclick=()=>send('choose');
  $('Root').oninput=()=>{$('Submit').disabled=!$('Root').value.trim()};
  $('Add').onsubmit=e=>{
    e.preventDefault();
    if($('Submit').disabled)return;
    const root=$('Root').value.trim();
    if(!globalReady())return send('add',{root});
    const mode=$('AddMode').value;
    const active=mode==='follow'?state.global.mode:mode;
    showConfirmation({action:'add',fields:{root,mode,via:'global'}},t('approvalPresetSave'),root,
      t('approvalPresetAsk',{mode:modeName(mode)})+'\n'+t(`modeHint_${active}`),active==='autonomous'?t('approvalAutoRisk'):'');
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
