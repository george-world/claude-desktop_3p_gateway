import {initLanguage,locale,t,quotaClock} from './i18n.js';

import {management, menuRows, providers, requestGroup, requestSummary} from './providers.js';

const $ = id => document.getElementById(id);
// Switch panels without discarding state or letting polling reset the active tab.
const tabs=[...$('tabs').querySelectorAll('[role=tab]')];
function selectTab(selected){
 for(const tab of tabs){
  const active=tab===selected;
  tab.setAttribute('aria-selected',String(active));
  tab.tabIndex=active?0:-1;
  $(tab.getAttribute('aria-controls')).hidden=!active;
 }
 selected.focus({preventScroll:true});
}
for(const tab of tabs){
 tab.onclick=()=>selectTab(tab);
 tab.onkeydown=event=>{
  // Arrow keys wrap within the tab list, which has one keyboard focus stop.
  const visible=tabs.filter(item=>!item.hidden), current=visible.indexOf(tab);
  const next={ArrowLeft:(current+visible.length-1)%visible.length,ArrowRight:(current+1)%visible.length,Home:0,End:visible.length-1}[event.key];
  if(next===undefined)return;
  event.preventDefault();
  selectTab(visible[next]);
 };
}
const fmt = n => Number.isFinite(n) ? n.toLocaleString(locale) : '—';
const decimal=(n,digits)=>n.toLocaleString(locale,{minimumFractionDigits:digits,maximumFractionDigits:digits});
const ms = n => Number.isFinite(n) ? decimal(n/1000,2)+' s' : '—';
const day = () => new Date().toISOString().slice(0,10);
const clock = time => new Date(time).toLocaleTimeString(locale,{hour12:false});
const names = () => ({running:t('running'),ok:t('ok'),rejected:t('rejected'),error:t('error'),interrupted:t('interrupted')});
// Polling can advance data while paused. Filters and pagination keep using
// displayed until the user resumes statistics.
let data = {rows:[]}, page=1, paused=false, busy=false, tag=null;
// The menu holds saved IDs and a revision. The optional catalog supplies candidates.
let menu, saving=false, catalog=[], loading=false;
const dialog=$('addDialog');
const restartKey='gateway.restart';
let lastNotice, lastUpdate, displayed=data;
const admin=management(()=>{
 if(admin.locked()&&dialog.open)dialog.close();
 admin.render();
 showMenu(menu);
 if(data.service&&!operation)showService(data.service);
});
const profileText=text=>data.service?.providers?text.replaceAll('OpenRouter-Free','Claude-Gateway'):text;
await initLanguage(redraw);
// The modal makes the page behind it inert. Keep errors inside the active dialog.
function feedback(message){
 const el=$(dialog.open?'dialogError':'feedback');
 el.textContent=message;
 el.hidden=!message;
}
// Persist actions and IDs so each tab can translate the reminder independently.
function notice(message){
 lastNotice=message;
 let text='';
 if(message){
  // Older versions stored a rendered sentence. Keep the reminder without mixing languages.
  try{
   const {action,model}=JSON.parse(message);
   text=t(action==='add'?'added':'removed',{model});
  }catch{text=t('restartChanged')}
 }
 $('restartText').textContent=text;
 $('restart').hidden=!message;
}
try{notice(localStorage.getItem(restartKey))}catch{}
window.addEventListener('storage',e=>{if(e.key===restartKey)notice(e.newValue)});
$('dismiss').onclick=()=>{
 notice('');
 try{localStorage.removeItem(restartKey)}catch{}
};
// Convert per-token quotes to prices per million. Reject blank strings before
// numeric conversion, since an empty string would otherwise look free.
function rate(value){
 if(value==null||String(value).trim()===''||!Number.isFinite(Number(value))||Number(value)<0)return t('unknown');
 return '$'+Number((Number(value)*1e6).toPrecision(8));
}
// A zero quote alone does not establish that a model uses the free routing policy.
function pricing(m){
 const input=rate(m.input),output=rate(m.output);
 if(input==='$0'&&output==='$0')return m.id.endsWith(':free')?t('free'):t('zero');
 if(input===t('unknown')&&output===t('unknown'))return t('noPrice');
 return t('pricePair',{input,output});
}
let catalogAt=0, refreshing=false;
// Keep numeric quotes in the browser. Never replace a newer quote with an older catalog entry.
const prices={}, failedPrices=new Set();
const priceKey='gateway.prices.v2';
let savedPrices;
try{
 savedPrices=localStorage.getItem(priceKey);
 Object.assign(prices,JSON.parse(savedPrices));
}catch{ /* Private browsing can disable storage. In-memory quotes still work. */ }
function savePrice(model,at){
 const id=model.id;
 if(!menu?.ids.includes(id)||at<(prices[id]?.at||0))return;
 prices[id]={input:model.input,output:model.output,at};
 failedPrices.delete(id);
}
// Update one quote as each worker finishes. A menu change replaces all cell
// references so a late response cannot write into a removed model's row.
const feeCells = new Map();
function showPrice(id){
  const fee=feeCells.get(id);
  if(!fee)return;
  const free=id==='openrouter/free', unit=document.createElement('small');
  const quote=prices[id];
  fee.textContent=free?t('free'):quote?pricing({id,...quote}):t('noPrice');
  const time=quote?.at?new Date(quote.at).toLocaleString(locale,{hour12:false}):quote?.date;
  unit.textContent=free?t('autoRoute'):time?t('priceTime',{time}):t('neverUpdated');
  fee.append(unit);
  if(failedPrices.has(id)){
   const warning=document.createElement('small');
   warning.className='priceError';
   warning.textContent=quote?t('stalePrice'):t('retryPrice');
   fee.append(warning);
  }
}
// Rebuild controls after edits or language changes. Workers can update individual
// price cells without losing focus on unrelated rows during a batch.
function showMenu(value){
 menu=value;
 $('openAdd').disabled=!menu||saving||loading||refreshing||admin.locked();
 $('refreshPrices').textContent=refreshing?t('refreshing'):menu?.routes?t('routerPrices'):t('refreshPrices');
 $('refreshPrices').disabled=$('openAdd').disabled||!menu?.ids.length;
 $('modelCount').textContent=menu?t('modelCount',{count:fmt(menuRows(menu).length)}):'';
 $('modelHint').textContent=data.service?.providers?.configured.openrouter===false?t('directOnlyHint'):t('freeHint');
 feeCells.clear();
 $('items').replaceChildren();
 if(!menu){$('items').textContent=t('menuUnavailable');return}
 for(const id of Object.keys(prices)){
  if(!menu.ids.includes(id))delete prices[id];
 }
 for(const id of failedPrices)if(!menu.ids.includes(id))failedPrices.delete(id);
 for(const {provider,modelId:id} of menuRows(menu)){
  const router=provider==='openrouter';
  const missing=menu.routes&&!data.service?.providers?.configured[provider];
  const free=id==='openrouter/free';
  const row=document.createElement('div');
  row.className='modelRow';
  const info=document.createElement('div'), title=document.createElement('b'), detail=document.createElement('small');
  title.textContent=free?'OpenRouter Free':router?id.split('/')[1]:id;
  detail.textContent=menu.routes?providers[provider]+(router?' · '+id:''):id;
  info.append(title,detail);
  const fee=document.createElement('div');
  if(missing){fee.className='priceError';fee.textContent=t('unavailable')}
  else if(router){feeCells.set(id,fee);showPrice(id)}
  else fee.textContent=t('directFee');
  const action=document.createElement(free?'span':'button');
  if(free){
   action.className=missing?'badge':'badge ok';action.textContent=t('defaultModel');
  }else{
   action.className='remove';action.textContent=t('remove');
   action.setAttribute('aria-label',t('removeId',{id}));
   action.disabled=saving||refreshing||admin.locked();
   action.onclick=()=>changeModel(id,'remove',provider);
  }
  row.append(info,fee,action);
  $('items').append(row);
 }
 // Persist a completed batch once. Language changes only reformat quotes.
 if(!refreshing){
  const encoded=JSON.stringify(prices);
  try{
   if(encoded!==savedPrices)localStorage.setItem(priceKey,encoded);
   savedPrices=encoded;
  }catch{ /* Keep the last successful snapshot if storage is full. */ }
 }
 if(dialog.open)listModels($('model').value);
}
// The selector scopes catalog lookup and model addition only. It never changes routing.
const source=()=>menu?.routes?$('source').value:'openrouter';
const exists=(provider,id)=>menu && menuRows(menu).some(r=>r.provider===provider && r.modelId===id);
function listModels(filter=''){
 const provider=source(), router=provider==='openrouter';
 $('sourceField').hidden=!menu?.routes;
 $('source').disabled=loading||saving;
 $('pricingLink').hidden=$('units').hidden=!router;
 $('model').disabled=saving||!provider;
 $('modelPrompt').textContent=router?t('searchModels'):t('directSearch');
 $('model').placeholder=router?t('example'):t('directSearch');
 const select=$('choices'), term=filter.trim().toLowerCase(), id=$('model').value.trim();
 const matches=catalog.filter(m=>!exists(provider,m.id)&&(m.id+' '+m.name).toLowerCase().includes(term));
 const hint=!provider?t('selectSource'):loading?t('loading'):matches.length?t('pickModel',{count:fmt(matches.length)}):t('noMatch');
 select.replaceChildren(new Option(hint,''),...matches.map(m=>new Option(router?m.id+'  ·  '+pricing(m):m.id,m.id)));
 select.disabled=loading||saving||!matches.length;
 const model=matches.find(m=>m.id===id);
 if(model)select.value=id;
 const duplicate=exists(provider,id);
 $('price').textContent=!provider?t('selectSource'):duplicate?t('duplicate'):loading?t('loadingCatalog')
  :!router?!$('retry').hidden?t('directFailed'):catalog.length?t('directNotice'):t('directEmpty')
  :model?model.name+' · '+pricing(model):!catalog.length?t('catalogError')
  :id.includes('/')?t('priceMissing'):t('enterId');
 $('apply').disabled=!menu||saving||admin.locked()||duplicate||(router?!id.includes('/'):!model);
}
async function loadModels(refresh=false){
 if(loading)return;
 const provider=source();
 catalog=[];$('retry').hidden=true;feedback('');
 if(!provider){listModels();return}
 loading=true;
 $('openAdd').disabled=$('refreshPrices').disabled=true;
 listModels();
 try{
  if(provider==='openrouter'){
   const res=await fetch('/dashboard/models',{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!res.ok)throw Error();
   const at=Number(res.headers.get('X-Catalog-Updated-At'));
   if(!at)throw Error();
   catalog=await res.json();
   catalogAt=at;
  }else{
   const result=await admin.catalog(provider,refresh);
   catalog=result.models;
  }
 }catch{catalog=[];$('retry').hidden=false}
 finally{loading=false;showMenu(menu)}
}
$('refreshPrices').onclick=async()=>{
 if(refreshing||!menu?.ids.length)return;
 refreshing=true;feedback('');
 // Freeze the batch at click time. Workers recheck membership before each lookup
 // because another tab can remove a model while its request is queued.
 const queue=[...menu.ids];
 $('refreshPrices').textContent=t('refreshing');
 showMenu(menu);
 // Refresh up to four saved IDs at once. Keep prior quotes on failure.
 async function worker(){
  while(queue.length){
   const id=queue.shift();
   if(!menu?.ids.includes(id))continue;
   try{
    const res=await fetch('/dashboard/price?model='+encodeURIComponent(id),{cache:'no-store',signal:AbortSignal.timeout(12000)});
    if(!res.ok)throw Error();
    const quote=await res.json();
    savePrice(quote,quote.at);
   }catch{failedPrices.add(id)}
   showPrice(id);
  }
 }
 try{await Promise.all(Array.from({length:Math.min(queue.length,4)},worker))}
 finally{refreshing=false;$('refreshPrices').textContent=t('refreshPrices');showMenu(menu)}
};
$('openAdd').onclick=()=>{
 $('model').value='';$('source').value='';feedback('');dialog.showModal();feedback('');
 if(loading)listModels();else loadModels();
};
$('cancel').onclick=()=>dialog.close();
dialog.oncancel=e=>{if(saving)e.preventDefault()};
$('retry').onclick=()=>loadModels(true);
$('source').onchange=()=>{$('model').value='';loadModels()};
$('model').oninput=()=>{feedback('');listModels($('model').value)};
$('choices').onchange=()=>{$('model').value=$('choices').value;feedback('');listModels()};
// Submit the displayed revision. A conflicting edit requires a fresh menu.
async function changeModel(model,action,provider=source()){
 if(!menu||saving)return;
 const add=action==='add';
 if(add&&exists(provider,model))return feedback(t('alreadyAdded'));
 if(!add&&!confirm(t('removeConfirm',{model})))return;
 saving=true;$('cancel').disabled=true;$('model').disabled=true;showMenu(menu);feedback('');
 try{
  const res=await admin.post('model',{provider,model,revision:menu.revision,action,confirmed:add});
  if(!res.ok)throw Error(res.status);
  menu=await res.json();
  if(add){
   // Use the catalog timestamp for known models. Other IDs need a price refresh.
   const selected=catalog.find(m=>m.id===model);
   if(provider==='openrouter'&&selected&&rate(selected.input)!==t('unknown')&&rate(selected.output)!==t('unknown'))savePrice(selected,catalogAt);
   dialog.close();
  }
  const message=JSON.stringify({action,model:menu.routes?providers[provider]+' · '+model:model});
  notice(message);
  try{localStorage.setItem(restartKey,message)}catch{}
  $('restart').scrollIntoView({block:'nearest'});
 }catch(error){
  // Only validation failures leave the current revision safe to reuse.
  if(error.message!=='400')menu=null;
  feedback(error.message==='403'?t('pairAgain'):error.message==='400'?t('invalidModel'):error.message==='409'?t('menuChanged'):t('saveModelError'));
 }finally{tag=null;saving=false;$('cancel').disabled=false;$('model').disabled=false;showMenu(menu);refresh()}
}
$('apply').onclick=()=>changeModel($('model').value.trim(),'add');
// Keep the quota warning current even while history is paused or unchanged.
let shownQuota,shownLocale;
function updateQuota(){
 const settings=data.service?.providers;
 const unavailable=settings&&!settings.configured.openrouter;
 const q=unavailable?null:data.quota,current=quotaClock(q?.at);
 $('quotaCard').firstElementChild.textContent=settings?t('routerQuota'):t('remaining');
 if(current)$('countdown').textContent=t('timeLeft',{time:current.countdown});
 // The countdown changes every second. Rebuild labels only when the snapshot,
 // language or validity of the UTC window changes.
 if(shownQuota===q && shownLocale===locale && $('resetInfo').hidden===!current)return;
 shownQuota=q;
 shownLocale=locale;
 const exhausted=!!current&&q.remaining===0;
 $('quotaAlert').hidden=!exhausted;
 $('quotaCard').classList.toggle('exhausted',exhausted);
 $(exhausted?'quotaAlert':'quotaCard').append($('resetInfo'));
 $('resetInfo').hidden=!current;
 if(current){
  const time=new Date(current.reset).toLocaleString(locale,{
   month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'
  });
  $('resetTime').textContent=t('resetTime',{time});
 }
 $('meter').hidden=!current;
 $('quota').textContent=current ? fmt(q.remaining)+' / '+fmt(q.limit) : '—';
 if(current) $('meter').value=q.remaining/(q.limit||1);
 $('quotaInfo').textContent=unavailable?t('unavailable'):current ? t('quotaUsage',{count:fmt(q.used),time:clock(q.at)}) : t('waitingQuota');
}

// Local rejections have no upstream response. Distinguish them from remote 429s.
function rateLabel(row){
 if(row.local)return t('localDaily');
 if(row.rateLimit==='daily')return t('dailyLimit');
 if(row.rateLimit==='minute')return t('minuteLimit');
 if(row.rateLimit==='provider')return t('providerLimit');
 return t('unknownLimit');
}

// A 304 can still cross midnight or move an entry out of the rolling hour.
let renderedDay, nextExpiry = Infinity;
function render(data=displayed){
 const now=Date.now();
 renderedDay=day();
 nextExpiry=Infinity;
 $('note').textContent=[data.quotaError?t('quotaError'):'',data.warning?t('logError'):''].join('');
 $('note').hidden=!$('note').textContent;
 const today=data.rows.filter(r=>r.time.startsWith(renderedDay));
 const {good,limited,running,failed}=requestSummary(today);
 admin.render(today);
 // Exclude missing metrics from each denominator while retaining measured zeroes.
 const values=(list,k)=>list.map(r=>r[k]).filter(Number.isFinite);
 const sum=a=>a.length?a.reduce((x,y)=>x+y,0):null;
 const mean=k=>{const a=values(good,k);return a.length?sum(a)/a.length:null};
 const input=sum(values(today,'input')), output=sum(values(today,'output'));
 $('count').textContent=fmt(today.length);
 $('success').textContent=t('counts',{ok:fmt(good.length),running:fmt(running),failed:fmt(failed)})+
   (limited?' · '+t('limitedCount',{count:fmt(limited)}):'');
 $('tokens').textContent=fmt(input==null&&output==null?null:input+output);
 $('parts').textContent=t('parts',{input:fmt(input),output:fmt(output)});
 $('latency').textContent=ms(mean('duration'));
 $('first').textContent=t('avgFirst',{time:ms(mean('first'))});
 $('storage').textContent=decimal(data.bytes/1024,1)+' / '+data.cap/1024+' KiB';
 const s=$('state').value,p=$('period').value,term=$('search').value.trim().toLowerCase();
 $('limitedOption').hidden=s!=='limited' && !data.rows.some(r=>requestGroup(r)==='limited');
 // Search and pagination should leave the daily summary cards unchanged.
 const list=data.rows.filter(r=>{
  if(!$('providerFilter').hidden&&$('providerFilter').value&&r.provider!==$('providerFilter').value)return false;
  if(![r.model,r.route].some(value=>value?.toLowerCase().includes(term)))return false;
  if(s && requestGroup(r)!==s)return false;
  if(p==='all')return true;
  if(p==='today')return r.time.startsWith(renderedDay);
  const expires=Date.parse(r.time)+3600000;
  if(expires<now)return false;
  nextExpiry=Math.min(nextExpiry,expires);
  return true;
 });
 const pages=Math.max(1,Math.ceil(list.length/12));
 page=Math.min(page,pages);
 const body=$('body');body.replaceChildren();
 for(const r of list.slice((page-1)*12,page*12)){
  // Running rows have no final duration. Estimate elapsed time for display only.
  const tr=body.insertRow(),duration=r.duration??(r.outcome==='running'?Math.max(0,Date.now()-Date.parse(r.time)):null);
  const model=({unknown:t('unconfirmed'), 'not-sent':t('notSent')})[r.model]||r.model||r.route||t('routing');
  const date=new Date(r.time);
  const fields=[date.toLocaleDateString(locale,{month:'2-digit',day:'2-digit'})+' '+clock(date),model,providers[r.provider]||'—',names()[r.outcome]||t('unknown'),Number.isFinite(r.cost)?r.cost.toLocaleString(locale,{maximumSignificantDigits:12}):"—",fmt(r.input),fmt(r.output),ms(r.first),ms(duration),r.duration>0&&r.output!=null?decimal(1000*r.output/r.duration,1):'—'];
  fields.forEach((value,i)=>{
   const cell=tr.insertCell();
   if(i===3){
    const tag=document.createElement('span');
    const probe=requestGroup(r)==='limited';
    tag.className=probe?'':r.outcome;
    tag.textContent=probe?t('probeLimit'):
      r.status===429?'429 · '+rateLabel(r):value+(r.status?' '+r.status:'');
    cell.append(tag);
   }
   else cell.textContent=value;
  });
  tr.cells[1].title=r.route||'';
  if(r.route&&r.route!==r.model){
   const detail=document.createElement('small');
   detail.textContent=t('routeHint',{id:r.route});
   tr.cells[1].append(detail);
  }
  tr.cells[0].title=date.toLocaleString(locale);
 }
 if(!list.length){const cell=body.insertRow().insertCell();cell.colSpan=10;cell.className='empty';cell.textContent=data.rows.length?t('noResults'):t('empty')}
 $('total').textContent=t('total',{count:fmt(list.length)});$('page').textContent=page+' / '+pages;
 $('prev').disabled=page===1;$('next').disabled=page===pages;
}
let operation=null, submitting=false;
$('address').textContent=location.host;
$('baseUrl').textContent=location.origin;
$('copyUrl').onclick=async()=>{
 try{await navigator.clipboard.writeText(location.origin);$('copyUrl').textContent=t('copied')}
 catch{prompt(t('copyPrompt'),location.origin)}
 setTimeout(()=>$('copyUrl').textContent=t('copy'),1600);
};
let lastIssue;
function expandSettings(open){
 $('settings').hidden=!open;
 $('toggleSettings').setAttribute('aria-expanded',String(open));
}
$('toggleSettings').onclick=()=>expandSettings($('settings').hidden);
function showDesktop(info){
 $('connection').hidden=false;
 const state=info.desktop;
 $('portMode').textContent=info.defaultPort&&Number(location.port)!==info.defaultPort?t('fallbackPort'):'';
 // A matching local address does not verify upstream connectivity or credentials.
 const messages={
  pending:[t('mismatch'),t('quitTray')],
  ready:[t('mismatch'),t('quitFirst')],
  changed:[t('unchanged'),t('quitRetry')],
  ambiguous:[t('ambiguous'),t('chooseActive')],
  inactive:[t('inactive'),t('activate')],
  missing:state?.mode==='custom'?[t('missingFolder'),t('chooseAgain')]:[t('missing'),t('missingHint')],
  manual:[t('manual'),t('manualHint')],
  unsupported:[t('verify'),t('verifyHint')]
 };
 // Preserve manual expansion until the issue changes.
 const issue=!info.defaultPort?'legacy':messages[state?.status]?state.status:'';
 if(issue!==lastIssue){expandSettings(Boolean(issue));lastIssue=issue}
 $('toggleSettings').classList.toggle('warn',Boolean(issue));
 $('desktopMessage').hidden=!issue;
 const [title,hint]=info.defaultPort?messages[state?.status]||[t('checkingAddress'),'']:[t('upgrade'),t('upgradeHint')];
 $('desktopState').textContent=profileText(title);
 $('desktopHint').textContent=profileText(hint);
 $('desktopState').classList.toggle('warn',Boolean(issue));
 $('syncDesktop').hidden=!['pending','ready','changed'].includes(state?.status);
 $('syncDesktop').disabled=!state||state.status==='unsupported'||submitting||admin.locked();
 $('library').hidden=!state?.mode;
 $('libraryMode').textContent=state?.mode==='custom'?t('customFolder'):t('autoFolder');
 const path=state?.library||'';
 if($('libraryPath').textContent!==path)$('libraryPath').textContent=path;
 $('autoLibrary').textContent=state?.mode==='custom'?t('resetFolder'):t('rescan');
 $('chooseLibrary').disabled=$('autoLibrary').disabled=submitting||admin.locked();
}
// The native picker owns the filesystem path. Allow extra time for user input.
async function desktopAction(action){
 if(action==='sync'&&!confirm(profileText(t('syncConfirm',{url:location.origin}))))return;
 if(action==='auto'&&data.service.desktop.mode==='custom'&&!confirm(t('autoConfirm')))return;
 const note=$('libraryNotice');
 note.textContent=action==='choose'?t('chooseHint'):'';
 submitting=true;
 serviceState(action==='sync'?t('updating'):action==='choose'?t('choosing'):t('searching'));
 try{
  const res=await admin.post('service',{action,instance:data.service.instance,confirmed:true,language:locale},action==='choose'?130000:15000);
  if(res.status===409){note.textContent=t('busy');return}
  if(!res.ok)throw Error();
  const result=await res.json();
  if(result.notice){
   note.textContent=({cancelled:'',invalid:profileText(t('invalidFolder')),pickerError:t('pickerError'),pickerTimeout:t('pickerTimeout'),saveError:t('saveFolderError')})[result.notice];
  }else{
   data.service.desktop=result;
   note.textContent=action==='choose'?t('savedFolder'):'';
  }
 }catch{note.textContent=t('actionError')}
 finally{submitting=false;tag=null;refresh()}
}
$('syncDesktop').onclick=()=>desktopAction('sync');
$('chooseLibrary').onclick=()=>desktopAction('choose');
$('autoLibrary').onclick=()=>desktopAction('auto');
function serviceState(label,online=false){
 $('serviceState').textContent=label;
 $('serviceState').classList.toggle('ok',online);
 $('restartGateway').disabled=$('stopGateway').disabled=!online||admin.locked();
 if(!online)$('syncDesktop').disabled=$('chooseLibrary').disabled=$('autoLibrary').disabled=true;
}
function showService(info){
 if(!info){
  serviceState(t('legacy'));
  $('serviceNote').textContent=t('legacyHint');
  return;
 }
 // The old process can answer one last poll after accepting a restart.
 // Wait for a different instance before enabling the controls again.
 if(operation?.instance===info.instance)return;
 if(operation||$('pid').textContent!==String(info.pid))$('serviceNote').textContent='';
 operation=null;
 serviceState(t('online'),!saving);
 showDesktop(info);
 $('pid').textContent=info.pid;
 $('startedAt').textContent=new Date(info.startedAt).toLocaleString(locale,{hour12:false});
 const minutes=Math.max(0,Math.floor((Date.now()-info.startedAt)/60000));
 $('uptime').textContent=minutes<1?t('underMinute'):t(minutes>=60?'hoursMinutes':'minutes',{h:fmt(Math.floor(minutes/60)),m:fmt(minutes%60)});
}
// HTTP 202 acknowledges the command. Later polls determine the service state.
async function control(action){
 const {instance,pid}=data.service;
 const restart=action==='restart';
 const hint=restart?t('restartHintProcess'):t('stopHint');
 if(!confirm(t(restart?'confirmRestart':'confirmStop',{pid})+'\n'+hint))return;
 submitting=true;
 serviceState(t('submitting'));
 $('serviceNote').textContent='';
 try{
  const res=await admin.post('service',{instance,action,confirmed:true});
  if(res.status!==202){
   $('serviceNote').textContent=res.status===409?t('serviceBusy'):t('denied');
   return;
  }
  operation={instance,action,at:Date.now()};
  serviceState(restart?t('restarting'):t('stopping'));
  showMenu(null);
 }catch{
  $('serviceNote').textContent=t('checkingResult');
 }finally{
  submitting=false;tag=null;refresh();
 }
}
$('restartGateway').onclick=()=>control('restart');
$('stopGateway').onclick=()=>control('stop');
async function refresh(){
 if(busy||saving||submitting||document.hidden)return;
 // An edit can finish while the poll is in flight. Check object identity as well
 // as the saving flag before applying the response.
 const previous=menu;
 busy=true;
 try{
  const res=await fetch('/dashboard/data',{cache:'no-store',headers:tag?{'If-None-Match':tag}:{},signal:AbortSignal.timeout(4500)});
  // A 304 has no body. Uptime and time-dependent filters still need attention.
  if(res.status!==304){
   if(!res.ok)throw Error();
   const snapshot=await res.json();
   if(submitting||saving||menu!==previous)return;
   data=snapshot;
   admin.update(data.service);
   updateQuota();
   if(menu?.revision!==data.menu.revision)showMenu(data.menu);
   tag=res.headers.get('etag');
  }
  if(submitting)return;
  showService(data.service);
  $('live').textContent=paused?t('statsPaused'):t('live');
  if(!paused){
   // Paused polls can receive a new snapshot before resume gets a 304.
   // Compare objects so that resume always catches up with the latest data.
   const now=Date.now();
   if(displayed!==data || renderedDay!==day() || now>nextExpiry || now<lastUpdate){
    displayed=data;
    render();
   }
   lastUpdate=now;
   $('updated').textContent=t('updatedAt',{time:clock(lastUpdate)});
  }
 }catch{
  if(submitting)return;
  if(!saving&&menu===previous){tag=null;showMenu(null)}
  const stopped=operation?.action==='stop';
  const restarting=operation?.action==='restart'&&Date.now()-operation.at<15000;
  const label=stopped?t('stopped'):restarting?t('restarting'):t('disconnected');
  serviceState(label);
  $('connection').hidden=true;
  $('live').textContent=label;
  $('serviceNote').textContent=restarting?t('waitingRestart'):
   (stopped?t('offline'):t('unreachable'))+t('startHint');
  for(const id of ['pid','startedAt','uptime'])$(id).textContent='—';
 }finally{busy=false}
}
for(const id of ['search','state','period','providerFilter'])$(id).oninput=()=>{page=1;render()};
$('prev').onclick=()=>{page--;render()};$('next').onclick=()=>{page++;render()};
$('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?t('resume'):t('pause');$('live').textContent=paused?t('paused'):t('connecting');refresh()};
// Repaint the current view without reloading, changing filters or unpausing statistics.
function redraw(){
 admin.render();
 updateQuota();
 $('pause').textContent=paused?t('resume'):t('pause');
 if(refreshing)$('refreshPrices').textContent=t('refreshing');
 for(const id of ['feedback','dialogError','libraryNotice','serviceNote']){
  $(id).textContent='';
 }
 $('feedback').hidden=$('dialogError').hidden=true;
 notice(lastNotice);
 showMenu(menu);
 if(lastUpdate){
  render();
  $('updated').textContent=t('updatedAt',{time:clock(lastUpdate)});
 }
 if(data.service&&!operation&&!submitting&&!$('connection').hidden){
  showService(data.service);
  $('live').textContent=paused?t('statsPaused'):t('live');
 }
 refresh();
}
// The one-second clock uses local data. Only the slower poll contacts the gateway.
setInterval(updateQuota,1000);
document.addEventListener('visibilitychange',refresh);refresh();setInterval(refresh,2000);
