import {t,locale} from './i18n.js';
import {effortLabel,providers,requestGroup} from './providers.js';

const $=id=>document.getElementById(id);
const pretty=value=>JSON.stringify(value,null,2);

// Parse only complete frames. Raw view always preserves the delivered body.
export function parseBody(text){
  try{return JSON.parse(text)}catch{}
  const frames=[];
  for(const block of text.split(/\r?\n\r?\n/)){
    const data=block.split(/\r?\n/).filter(line=>line.startsWith('data:'))
      .map(line=>line.slice(5).trimStart()).join('\n');
    if(!data||data==='[DONE]')continue;
    try{frames.push(JSON.parse(data))}catch{return text}
  }
  return frames.length?frames:text;
}

// The two wire protocols use independent indexes. Never merge concurrent calls.
export function streamBlocks(events){
  const blocks=new Map();
  for(const event of events){
    if(!event||typeof event!=='object')continue;
    if(event.type==='response.completed'||event.type==='response.incomplete'){
      if(event.response?.output?.length)return event.response.output;
    }
    if(event.type==='error'||event.type==='response.failed'){
      blocks.set('error',event.error??event.response?.error??event);
    }
    if(event.type==='content_block_start')blocks.set(event.index,{...event.content_block});
    if(event.type==='content_block_delta'){
      const block=blocks.get(event.index), d=event.delta;
      if(!block||!d)continue;
      if(d.text!==undefined)block.text=(block.text??'')+d.text;
      if(d.thinking!==undefined)block.thinking=(block.thinking??'')+d.thinking;
      if(d.partial_json!==undefined)block.arguments=(block.arguments??'')+d.partial_json;
    }
    if(event.type==='response.output_item.added')blocks.set(event.output_index,{...event.item});
    if(event.type==='response.output_text.delta'||event.type==='response.function_call_arguments.delta'){
      const block=blocks.get(event.output_index)??{};
      const key=event.type==='response.output_text.delta'?'text':'arguments';
      block[key]=(block[key]??'')+event.delta;
      blocks.set(event.output_index,block);
    }
  }
  return [...blocks.values()];
}

function addText(parent,text){
  const pre=document.createElement('pre');
  pre.textContent=typeof text==='string'?text:pretty(text);
  parent.append(pre);
}
function segment(parent,label,value,fold=false){
  const container=document.createElement(fold?'details':'div');
  const heading=document.createElement(fold?'summary':'strong');
  heading.textContent=label;
  container.append(heading);
  addText(container,value);
  parent.append(container);
}
function renderBlock(parent,block,role){
  const content=block?.content??block;
  if(Array.isArray(content)&&content.length&&block.type!=='tool_result'){
    for(const child of content)renderBlock(parent,child,role);
  }else if(block?.type==='tool_use'||block?.type==='function_call'){
    let args=block.arguments??block.input;
    if(typeof args==='string')try{args=JSON.parse(args)}catch{}
    segment(parent,t('toolCall')+' · '+block.name,args);
  }else if(block?.type==='tool_result'||block?.type==='function_call_output'){
    segment(parent,t('toolResult')+' · '+(block.tool_use_id??block.call_id),block.output??content);
  }else if(block?.type==='reasoning'||block?.type==='thinking'){
    segment(parent,t('reasoning'),block.thinking??block,true);
  }else{
    segment(parent,role,block?.text??block?.refusal??content);
  }
}
function renderBody(parent,text,request,format){
  parent.replaceChildren();
  if(!text){parent.textContent=t('debugNoBody');return}
  if(format==='raw'){addText(parent,text);return}
  const data=parseBody(text);
  if(format==='json'||!data||typeof data!=='object'){addText(parent,data);return}
  const messages=request?data.messages??data.input:Array.isArray(data)?streamBlocks(data):
    data.output??data.content??(Array.isArray(data.choices)?data.choices.map(c=>c?.message):undefined);
  if(!Array.isArray(messages)||!messages.length){addText(parent,data);return}
  const system=data.system??data.instructions;
  if(system)segment(parent,t('systemPrompt'),Array.isArray(system)&&system.every(b=>typeof b?.text==='string')?
    system.map(b=>b.text).join('\n\n'):system,true);
  if(data.tools?.length)segment(parent,t('toolDefinitions'),data.tools,true);
  for(const entry of messages){
    const label=({assistant:t('assistantRole'),user:t('userRole'),system:t('systemPrompt')})[entry?.role]
      ??entry?.role??t(request?'userRole':'assistantRole');
    renderBlock(parent,entry,label);
  }
}

// Older saved summaries only have the HTTP status. A partial capture does
// not change the request outcome, even if the reply is unavailable.
export function debugKind(row){
  if(!row.finished)return 'running';
  if(row.outcome==='interrupted'||!row.status)return 'interrupted';
  if(!row.endpoint&&row.status>=400)return 'local';
  if(row.status>=400||row.outcome==='error'||row.outcome==='rejected')return 'error';
  const {provider,status,upstreamStatus}=row;
  return requestGroup({provider,status,upstreamStatus,outcome:'ok'});
}

export function debugReason(row){
  if(debugKind(row)!=='local')return;
  if(row.status===400&&row.response&&parseBody(row.response)?.error?.message==='OpenAI Responses does not support stop sequences')
    return 'debugStops';
  return 'debugLocal';
}

export function debugPage(items,{search='',status='',page=1,selected,effortName}={}){
  const term=search.trim().toLowerCase();
  // A status search should match the displayed HTTP code, never digits in a UUID.
  const code=/^[1-5]\d{2}$/.test(term)?Number(term):null;
  const list=items.filter(row=>{
    if(code&&row.status!==code)return false;
    if(term&&!code&&![row.id,row.route,row.provider,row.effort,row.effort&&effortName?.(row.effort)]
      .some(value=>value!=null&&String(value).toLowerCase().includes(term)))return false;
    if(!status)return true;
    if(status==='partial')return row.truncated;
    const kind=debugKind(row);
    return status==='failed'?['local','error','interrupted'].includes(kind):kind===status;
  });
  const size=12,pages=Math.max(1,Math.ceil(list.length/size));
  const index=selected?list.findIndex(row=>row.id===selected):-1;
  page=index<0?Math.min(Math.max(page,1),pages):Math.floor(index/size)+1;
  return {rows:list.slice((page-1)*size,page*size),total:list.length,page,pages};
}

export function debugPanel(admin){
  // Only the gateway persists records. A new tab must explicitly open them.
  let state={},busy=false,opened=false,items=[],expiry,loaded=-1,listSequence=0;
  let page=1,selected,detail,readSequence=0,rendered,view;
  const body=$('debugBody'),drawer=$('debugExpanded'),search=$('debugSearch'),status=$('debugState');
  const time=date=>new Date(date).toLocaleTimeString(locale,{hour12:false});
  const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?
    (bytes/1024).toLocaleString(locale,{maximumFractionDigits:1})+' KiB':
    (bytes/1048576).toLocaleString(locale,{maximumFractionDigits:2})+' MiB';
  function error(key){
    $('debugError').hidden=!key;
    $('debugError').textContent=key?t(key):'';
  }
  function collapse(){
    readSequence++;
    selected=rendered=detail=undefined;
    for(const id of ['debugRequest','debugResponse','debugEndpoint','debugReason'])$(id).replaceChildren();
    drawer.hidden=$('debugDetail').hidden=true;
  }
  function wipe(){
    listSequence++;
    loaded=-1;
    items=[];
    search.value=status.value='';
    page=1;
    collapse();
    body.replaceChildren(drawer);
    $('debugList').hidden=true;
  }
  // The public snapshot describes recording and storage. Only an unlocked
  // tab that opened the archive can display individual records.
  function draw(){
    const enabled=state.enabled;
    const saved=!!state.bytes||state.warning;
    const blocked=busy||admin.unlocking||!admin.available()||!state.cap;
    $('debugSwitch').disabled=blocked;
    $('debugSwitch').classList.toggle('remove',!!enabled);
    $('debugSwitch').classList.toggle('primary',!enabled);
    $('debugSwitch').textContent=t(busy||admin.unlocking?'checking':enabled?'debugStop':'debugStart');
    $('debugView').hidden=enabled||opened||!saved;
    $('debugClear').hidden=(!opened&&!state.warning)||(!saved&&!items.length);
    $('debugView').disabled=$('debugClear').disabled=blocked;
    $('debugStorageWarning').hidden=!state.warning;
    $('debugStorage').textContent=state.cap?t('debugStorage',{size:size(state.bytes),limit:state.cap/1048576}):'';
    $('debugHelp').textContent=state.fileLimit?t('debugHelp',{perFile:size(state.fileLimit)}):'';
    $('debugTab').textContent=enabled?t('debugActive'):t('debugTab');
    $('debugBanner').hidden=!enabled;
    $('debugBanner').textContent=t('debugBanner',{time:enabled?time(state.expiresAt):''});
    $('debugStatus').textContent=enabled?t('debugUntil',{time:time(state.expiresAt)}):
      items.length?t('debugSaved',{count:items.length.toLocaleString(locale)}):t('debugOff');
    $('debugEmpty').hidden=!enabled||!!items.length;
    $('debugEmpty').textContent=t(loaded>=0?'debugWaiting':'debugOther');
    drawList();
  }
  function drawDetail(){
    $('debugLoading').hidden=!!detail;
    $('debugDetail').hidden=!detail;
    if(!detail)return;
    // A new request in the background should not reset expanded sections or scroll position.
    const mode=[locale,$('debugSide').value,$('debugFormat').value].join('/');
    if(detail===rendered&&view===mode)return;
    rendered=detail;
    view=mode;
    const upstream=$('debugSide').value==='upstream';
    const status=upstream?detail.upstreamStatus:detail.status;
    const url=upstream?detail.endpoint:'/v1/messages';
    $('debugEndpoint').textContent=url?'POST '+url+' · HTTP '+(status??'—')+' · '+detail.id:detail.id;
    const reason=debugReason(detail);
    $('debugReason').hidden=!reason;
    $('debugReason').textContent=reason?t(reason):'';
    $('debugWarning').hidden=detail.finished&&!detail.truncated;
    $('debugWarning').textContent=t(detail.truncated?'debugPartial':'running');
    renderBody($('debugRequest'),upstream?detail.upstreamRequest:detail.request,true,$('debugFormat').value);
    renderBody($('debugResponse'),upstream?detail.upstreamResponse:detail.response,false,$('debugFormat').value);
  }
  async function call(action,options={}){
    const res=await admin.post('debug',{action,...options},30000);
    if(!res.ok)throw Error(res.status);
    return res.json();
  }
  // Loading the summary list must never fetch a request or response body.
  async function read(id){
    const seq=++readSequence;
    try{
      const value=await call('read',{id});
      if(seq!==readSequence||id!==selected||!opened||!admin.authenticated)return;
      detail=value;
      error();
      drawDetail();
    }catch{
      if(seq!==readSequence)return;
      collapse();
      error('debugReadFailed');
      drawList();
    }
  }
  function toggle(id){
    const open=selected!==id;
    collapse();
    error();
    if(open)selected=id;
    drawList();
    if(open)read(id);
  }
  function drawList(){
    $('debugList').hidden=!items.length;
    if(!items.length){collapse();body.replaceChildren(drawer);return}
    const result=debugPage(items,{search:search.value,status:status.value,page,selected,effortName:effortLabel});
    page=result.page;
    if(selected&&!result.rows.some(row=>row.id===selected))collapse();
    $('debugTotal').textContent=t('total',{count:result.total.toLocaleString(locale)});
    $('debugReset').hidden=!search.value&&!status.value;
    $('debugPages').hidden=result.pages===1;
    $('debugPrev').disabled=page===1;
    $('debugNext').disabled=page===result.pages;
    $('debugPage').textContent=page+' / '+result.pages;
    const date=new Intl.DateTimeFormat(locale,{month:'2-digit',day:'2-digit',hourCycle:'h23',
      hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3});
    const active=document.activeElement;
    const focused=body.contains(active)?active.dataset.requestId:undefined;
    const headers=$('debugTable').tHead.rows[0].cells;
    body.replaceChildren(drawer);
    let focus;
    for(const r of result.rows){
      const tr=body.insertRow();
      const expanded=r.id===selected,kind=debugKind(r);
      tr.className=expanded?'debugRow selected':'debugRow';
      const timestamp=date.format(new Date(r.time));
      const model=r.route??t('unknown');
      const duration=r.duration==null?'—':r.duration<1000?r.duration+' ms':
        (r.duration/1000).toLocaleString(locale,{maximumFractionDigits:2})+' s';
      const stateLabel=t(kind==='local'?'debugLocalStatus':kind==='limited'?'probeLimit':kind);
      const tag=document.createElement('span');
      tag.className=kind==='limited'?'probe':kind;
      tag.textContent=r.status&&kind!=='running'?r.status+' · '+stateLabel:stateLabel;
      if(kind==='limited')tag.title=t('probeHint');
      const capture=t(!r.finished?'running':r.truncated?'debugPartialStatus':'debugFullStatus');
      const button=document.createElement('button');
      button.textContent=t(expanded?'debugCollapse':'debugExpand');
      button.dataset.requestId=r.id;
      button.setAttribute('aria-expanded',String(expanded));
      button.setAttribute('aria-controls','debugExpanded');
      button.setAttribute('aria-label',t('debugToggle',{action:button.textContent,model,time:timestamp}));
      if(focused===r.id)focus=button;
      for(const value of [timestamp,model,providers[r.provider]??t('notSent'),tag,effortLabel(r.effort),duration,capture,button]){
        const cell=tr.insertCell();
        if(cell.cellIndex>=4&&cell.cellIndex<=6)cell.dataset.label=headers[cell.cellIndex].textContent;
        cell.append(value);
      }
      if(r.truncated)tr.cells[6].className='priceError';
      tr.onclick=()=>toggle(r.id);
      if(expanded){
        drawer.hidden=false;
        tr.after(drawer);
        drawDetail();
      }
    }
    if(!result.rows.length){
      const cell=body.insertRow().insertCell();
      cell.colSpan=headers.length;
      cell.className='empty';
      cell.textContent=t('noResults');
    }
    if(drawer.contains(active))focus=active;
    focus?.focus({preventScroll:true});
  }
  function filter(nextPage=1){
    page=nextPage;
    collapse();
    error();
    drawList();
  }
  async function load(){
    if(!opened||!admin.authenticated||$('debugPanel').hidden||loaded===state.version||busy)return;
    // A later refresh or an expired session invalidates an in-flight list.
    const seq=++listSequence;
    try{
      const result=await call('list');
      if(seq!==listSequence||!opened||!admin.authenticated)return;
      loaded=result.version;
      state.warning=result.warning;
      state.bytes=result.bytes;
      items=result.items;
      draw();
      if(selected&&!detail?.finished)await read(selected);
    }catch(e){
      if(seq!==listSequence)return;
      opened=false;
      wipe();draw();
      if(e.message!=='403')error('debugReadFailed');
    }
  }
  function update(next,force=false){
    next=next??{};
    // Language changes and lost authorization require a redraw even when
    // the server has not published a new version.
    if(!force&&next.version===state.version&&next.enabled===state.enabled&&
      next.bytes===state.bytes&&(!opened||admin.authenticated))return;
    state=next;
    clearTimeout(expiry);
    if(!admin.authenticated||!state.cap){opened=false;wipe()}
    if(!state.bytes&&items.some(r=>r.finished))wipe();
    if(state.enabled)expiry=setTimeout(()=>update({...state,enabled:false,version:-1}),Math.max(0,state.expiresAt-Date.now()));
    draw();
    load();
  }
  async function control(action){
    if(busy||admin.unlocking||!admin.available()||!state.cap)return;
    if(action==='start'&&!confirm(t('debugConfirm')))return;
    if(action==='clear'&&!confirm(t('debugClearConfirm')))return;
    busy=true;
    error();
    draw();
    try{
      if(!await admin.requireSession())return error('unlockFailed');
      if(action!=='view'){
        state=await call(action,{confirmed:true,...(action==='start'?{persist:true}:{})});
      }
      if(action==='start'||action==='view')opened=true;
      if(action==='clear')wipe();
    }catch{error('debugActionFailed')}
    finally{busy=false;update(state,true)}
  }
  $('debugSwitch').onclick=()=>control(state.enabled?'stop':'start');
  $('debugView').onclick=()=>control('view');
  $('debugClear').onclick=()=>control('clear');
  search.oninput=status.onchange=()=>filter();
  $('debugReset').onclick=()=>{search.value=status.value='';filter();search.focus()};
  $('debugPrev').onclick=()=>filter(page-1);
  $('debugNext').onclick=()=>filter(page+1);
  $('debugSide').onchange=$('debugFormat').onchange=drawDetail;
  $('debugBanner').onclick=()=>{$('debugTab').click();$('debugTab').scrollIntoView({block:'start'})};
  window.addEventListener('pagehide',()=>{
    if((state.enabled||busy)&&admin.authenticated)admin.post('debug',{action:'release'}).catch(()=>{});
    opened=false;
    wipe();
  });
  return {update,load};
}
