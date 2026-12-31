import { locale, t } from './i18n.js';

export const providers = {openrouter:'OpenRouter',openai:'OpenAI',deepseek:'DeepSeek'};
export const effortLabel=level=>level?t(`effort_${level}`):'—';
const $ = id=>document.getElementById(id);

// New snapshots include the ordered free route and its profile in items.
// Older snapshots provide only the added routes or their OpenRouter IDs.
export function menuRows(menu) {
  if(menu.items)return menu.items;
  return [{provider:'openrouter',modelId:'openrouter/free'},
    ...(menu.routes ?? menu.ids.map(modelId=>({provider:'openrouter',modelId})))];
}

export function desktopDefinition(alias) {
  const match=/(?:^|\/)claude-(sonnet|opus|haiku|fable)-(\d+)(?:[.-](\d+))?$/.exec(alias);
  if(!match)return null;
  const [,family,major,minor]=match;
  return 'Claude '+family[0].toUpperCase()+family.slice(1)+' '+major+(minor?'.'+minor:'');
}

// Suggestions are for the exact upstream and our adapter settings. They do
// not participate in catalog validation, routing or the saved default.
export function profileAdvice(provider,modelId) {
  switch(provider+':'+modelId){
    case 'openrouter:openrouter/free':return {profile:'claude-sonnet-4-5',reason:'adviceFree'};
    case 'openai:gpt-6.2-sol':return {profile:'claude-sonnet-5-6',reason:'adviceSol'};
    case 'openai:gpt-5.6-luna':return {profile:'claude-haiku-5-5',reason:'adviceLuna'};
    case 'deepseek:deepseek-flash':return {profile:'claude-haiku-5-5',reason:'adviceFlash'};
  }
}

// Discovery does not advertise an extended-context override for 4.x IDs.
export function desktopWindow(profile) {
  return /^claude-(?:sonnet|haiku|opus|fable)-5(?:-|$)/.test(profile)?'1M':'200K';
}

// A completed Desktop selection check can have no upstream completion.
// Keep its request and unknown cost, but exclude it from successful replies.
export function requestGroup(row) {
  if (row.outcome==='running') return 'running';
  if (row.outcome!=='ok') return 'failed';
  return row.provider==='openai' && row.upstreamStatus===400 && row.status===200 ? 'limited' : 'ok';
}

export function requestSummary(rows) {
  const summary={good:[],limited:0,running:0,failed:0};
  for (const row of rows) {
    const group=requestGroup(row);
    if (group==='ok') summary.good.push(row);
    else summary[group]++;
  }
  return summary;
}

// Keep a separate total for each billing channel. A missing cost cannot
// be inferred from a model's current catalog price.
export function providerSummary(rows) {
  const totals = Object.fromEntries(Object.keys(providers).map(provider=>[provider,
    {requests:0,input:null,output:null,cost:null,unknown:0}]));
  for (const row of rows) {
    if (!Object.hasOwn(totals,row.provider)) continue;
    const total = totals[row.provider];
    total.requests++;
    for (const field of ['input','output','cost']) {
      if (Number.isFinite(row[field])) total[field] += row[field];
    }
    if (row.outcome==='ok' && !Number.isFinite(row.cost)) total.unknown++;
  }
  return totals;
}

// Pairing is tab-local. Do not put a credential in the DOM, URL or browser storage.
export function management(changed) {
  let session, timer, instance, settings, unlocking=false, modelsUnlocked=false, totals=providerSummary([]);
  const checks=new Map();
  // Account verification also protects service and Debug operations. Only
  // the explicit model button grants permission to edit the menu in this tab.
  const available=()=>Boolean(instance&&!settings?.error);
  const modelLocked=()=>!available()||Boolean(settings&&!modelsUnlocked);

  function reset() {
    clearTimeout(timer);
    session=undefined;
    modelsUnlocked=false;
    $('pairError').textContent='';
  }

  async function request(action,options) {
    // A late response from a previous session must not revoke a newer one.
    const sent=session;
    if(sent)options.headers['X-Gateway-Session']=sent;
    const response=await fetch('/dashboard/'+action,options);
    if (sent&&sent===session&&response.headers.get('X-Pair-Required')) {
      reset();
      changed();
    }
    return response;
  }

  function post(action,body,timeout=5000) {
    return request(action,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(timeout),keepalive:action==='debug'&&body.action==='release'
    });
  }

  async function requireSession() {
    if (!available()||unlocking) return false;
    if (session)return true;
    const owner=instance;
    // Only older non-Windows workflows need the one-time code.
    const legacy=settings?.localUnlock===false;
    const code=legacy?prompt(t('legacyCode'))?.trim():undefined;
    if(legacy&&!code)return;
    if(legacy&&!/^[\w-]{12}$/.test(code)){
      $('pairError').textContent=t('badCode');
      return;
    }
    unlocking=true;
    $('pairError').textContent='';
    changed();
    try {
      const response=legacy?await post('pair',{code}):await post('unlock',{instance},23000);
      if(!response.ok) throw Error(response.status);
      const result=await response.json();
      if(owner!==instance) return;
      if(!result.session) throw Error();
      session=result.session;
      timer=setTimeout(()=>{reset();changed()},1800000);
    } catch(error) {
      if(owner===instance) $('pairError').textContent=t(legacy?'badCode':error.message==='409'?'busy':'unlockFailed');
    } finally {
      unlocking=false;
      changed();
    }
    return !!session;
  }
  $('unlock').onclick=async()=>{
    if(!await requireSession()||!session)return;
    modelsUnlocked=true;
    changed();
    $('openAdd').focus({preventScroll:true});
  };
  // Legacy service commands do not require a session. Debug and sensitive
  // legacy model edits still call requireSession directly.
  const authorizeService=()=>available()&&(!settings||requireSession());

  async function catalog(provider,refresh=false) {
    if(!available()||!settings?.configured[provider])throw Error('403');
    if(checks.get(provider)?.label==='checking')throw Error('409');
    const owner=instance;
    const status={label:'checking'};
    checks.set(provider,status);
    render();
    try {
      if(!await requireSession())throw Error('403');
      const res=await post('catalog',{provider,refresh},12000);
      if(!res.ok) throw Error(res.status);
      const value=await res.json();
      if(owner!==instance||!session)throw Error('403');
      status.label=provider==='openrouter'?'keyVerified':'catalogVerified';
      status.time=value.updatedAt;
      return value;
    } catch (error) {
      if(!session||instance!==owner){
        if(checks.get(provider)===status)checks.delete(provider);
        throw error;
      }
      status.label=({'401':'keyRejected','403':'keyRejected','429':'checkLimited'})[error.message]||'checkFailed';
      status.time=Date.now();
      throw error;
    } finally { render(); }
  }

  function render(rows) {
    // A language change or access check can redraw the table without a
    // new history snapshot. Reuse the totals shown while stats are paused.
    if(rows) totals=providerSummary(rows);
    $('pairing').hidden=$('providersTitle').hidden=$('providerFilter').hidden=!settings;
    $('brand').textContent=settings?'/ '+t('multi'):'/ OpenRouter';
    $('template').download=(settings?'Claude-Gateway':'OpenRouter-Free')+'.json';
    if (!settings) return;
    $('unlock').hidden=modelsUnlocked||!!settings.error;
    $('unlock').disabled=unlocking||!instance;
    $('unlock').setAttribute('aria-busy',String(unlocking));
    $('unlock').textContent=t(unlocking?'checking':'unlock');
    $('pairStatus').textContent=t(!instance?'disconnected':settings.error||(modelsUnlocked?'paired':'pairHint'));
    $('pairStatus').classList.toggle('priceError',!!settings.error);
    const value=n=>n==null?'—':n.toLocaleString(locale,{maximumSignificantDigits:10});
    for(const [provider,name] of Object.entries(providers)) {
      const stats=totals[provider], check=checks.get(provider);
      const configured=settings.configured[provider];
      let row=$(provider+'Row');
      if (!row) {
        row=$('providerBody').insertRow();
        row.id=provider+'Row';
        for (let i=0;i<7;i++) row.insertCell();
        const button=document.createElement('button');
        button.onclick=()=>catalog(provider,true).catch(()=>{});
        row.cells[6].append(button);
      }
      const [title,state,count,input,output,fee,action]=row.cells;
      for(const [cell,key] of [[count,'requests'],[input,'inputTokens'],[output,'outputTokens'],[fee,'reported']])
        cell.dataset.label=t(key);
      title.textContent=name;
      const label=check?.label ?? (configured?'unverified':'notConfigured');
      state.textContent=t(label);
      state.className=['keyVerified','catalogVerified'].includes(label)?'verified':'';
      if (check?.time) state.textContent+=' · '+new Date(check.time).toLocaleTimeString(locale,{hour12:false});
      count.textContent=value(stats.requests);
      input.textContent=value(stats.input);
      output.textContent=value(stats.output);
      fee.textContent=value(stats.cost);
      if (stats.unknown) fee.textContent=(stats.cost==null?'':fee.textContent+' · ')+t('unpriced',{count:value(stats.unknown)});
      action.firstChild.textContent=t('check');
      action.firstChild.setAttribute('aria-label',t('checkProvider',{name}));
      action.firstChild.disabled=!configured||!available()||unlocking||label==='checking';
      const option=$('source').querySelector('[value="'+provider+'"]');
      option.disabled=!configured;
      option.textContent=configured?name:name+' · '+t('notConfigured');
    }
  }

  function update(service) {
    if (instance!==service?.instance) {
      reset();
      checks.clear();
      instance=service?.instance;
      if(service)settings=service.providers;
      if(!settings && !$('providers').hidden) $('menuTitle').click();
    }
    render();
  }
  return {update,post,request,available,modelLocked,requireSession,authorizeService,render,catalog,
    get unlocking(){return unlocking},get authenticated(){return !!session}};
}
