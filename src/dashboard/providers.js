import { locale, t } from './i18n.js';

export const providers = {openrouter:'OpenRouter',openai:'OpenAI',deepseek:'DeepSeek'};
const $ = id=>document.getElementById(id);

export function menuRows(menu) {
  return [{provider:'openrouter',modelId:'openrouter/free'},
    ...(menu.routes ?? menu.ids.map(modelId=>({provider:'openrouter',modelId})))];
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
  let session, timer, instance, settings, totals = providerSummary([]);
  const checks = new Map();
  const locked = () => Boolean(settings && !session);

  function reset() {
    clearTimeout(timer);
    session = undefined;
    $('pairCode').value='';
    $('pairError').textContent='';
  }

  async function post(action,body,timeout=5000) {
    const response=await fetch('/dashboard/'+action,{
      method:'POST',headers:{'Content-Type':'application/json',...(session?{'X-Gateway-Session':session}:{})},
      body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)
    });
    if (response.headers.get('X-Pair-Required')) {
      reset();
      changed();
    }
    return response;
  }

  $('pairButton').onclick=async()=>{
    const code=$('pairCode').value.trim();
    $('pairCode').value='';
    $('pairButton').disabled=true;
    try {
      const response=await post('pair',{code});
      if (!response.ok) throw Error();
      session=(await response.json()).session;
      timer=setTimeout(()=>{reset();changed()},1800000);
      $('pairError').textContent='';
      changed();
    } catch { $('pairError').textContent=t('pairFailed'); }
    finally { $('pairButton').disabled=false; }
  };
  $('pairCode').onkeydown=e=>{if(e.key==='Enter') $('pairButton').click()};

  async function catalog(provider,refresh=false) {
    const owner=instance;
    const status={label:'checking'};
    checks.set(provider,status);
    render();
    try {
      const res=await post('catalog',{provider,refresh},12000);
      if(!res.ok || owner!==instance) throw Error(res.status);
      const value=await res.json();
      status.label=provider==='openrouter'?'keyVerified':'catalogVerified';
      status.time=value.updatedAt;
      return value;
    } catch (error) {
      status.label=({'401':'keyRejected','403':'keyRejected','429':'checkLimited'})[error.message]||'checkFailed';
      status.time=Date.now();
      throw error;
    } finally { render(); }
  }

  function render(rows) {
    if(rows) totals=providerSummary(rows);
    $('pairing').hidden=$('providersTitle').hidden=$('providerFilter').hidden=!settings;
    $('brand').textContent=settings?'/ '+t('multi'):'/ OpenRouter';
    $('template').download=(settings?'Claude-Gateway':'OpenRouter-Free')+'.json';
    if (!settings) return;
    $('pairInputs').hidden=!!session||!!settings.error;
    $('pairStatus').textContent=settings.error?t(settings.error):session?t('paired'):t('pairHint');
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
      title.textContent=name;
      const label=check?.label ?? (configured?'unverified':'notConfigured');
      state.textContent=t(label);
      state.className=['keyVerified','catalogVerified'].includes(label)?'verified':'';
      if (check?.time) state.textContent+=' · '+new Date(check.time).toLocaleTimeString(locale,{hour12:false});
      count.textContent=value(stats.requests);
      input.textContent=value(stats.input);
      output.textContent=value(stats.output);
      fee.textContent=value(stats.cost);
      if (stats.unknown) fee.textContent+=' · '+t('unpriced',{count:value(stats.unknown)});
      action.firstChild.textContent=t('check');
      action.firstChild.disabled=!configured||locked()||label==='checking';
      $('source').querySelector('[value="'+provider+'"]').disabled=!configured;
    }
  }

  function update(service) {
    if (instance!==service?.instance) {
      reset();
      checks.clear();
      instance=service?.instance;
      settings=service?.providers;
      if(!settings && !$('providers').hidden) $('serviceTitle').click();
    }
    render();
  }
  return {update,post,locked,render,catalog};
}
