import {t,locale} from './i18n.js';
import {effortLabel,providers} from './providers.js';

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

export function debugPanel(admin){
  // Only the gateway persists records. A new tab must explicitly open them.
  let state={},busy=false,opened=false,items=[],detail,sequence=0,expiry,loaded=-1;
  let rendered,view;
  const picker=$('debugRecord');
  const time=date=>new Date(date).toLocaleTimeString(locale,{hour12:false});
  const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?
    (bytes/1024).toLocaleString(locale,{maximumFractionDigits:1})+' KiB':
    (bytes/1048576).toLocaleString(locale,{maximumFractionDigits:2})+' MiB';
  function error(key){
    $('debugError').hidden=!key;
    $('debugError').textContent=key?t(key):'';
  }
  function wipe(){
    sequence++;
    loaded=-1;
    items=[];
    rendered=detail=undefined;
    picker.replaceChildren();
    for(const id of ['debugRequest','debugResponse','debugEndpoint'])$(id).replaceChildren();
    $('debugPicker').hidden=$('debugDetail').hidden=true;
  }
  function draw(){
    const enabled=state.enabled;
    const saved=!!state.bytes||state.warning;
    $('debugSwitch').disabled=busy||admin.unlocking||!state.cap;
    $('debugSwitch').classList.toggle('remove',!!enabled);
    $('debugSwitch').classList.toggle('primary',!enabled);
    $('debugSwitch').textContent=t(busy||admin.unlocking?'checking':enabled?'debugStop':'debugStart');
    $('debugView').hidden=enabled||opened||!saved;
    $('debugClear').hidden=(!opened&&!state.warning)||(!saved&&!items.length);
    $('debugView').disabled=$('debugClear').disabled=busy||admin.unlocking;
    $('debugStorageWarning').hidden=!state.warning;
    $('debugStorage').textContent=state.cap?t('debugStorage',{size:size(state.bytes),limit:state.cap/1048576}):'';
    $('debugHelp').textContent=state.fileLimit?t('debugHelp',{perFile:size(state.fileLimit)}):'';
    $('debugTab').textContent=enabled?t('debugActive'):'Debug';
    $('debugBanner').hidden=!enabled;
    $('debugBanner').textContent=t('debugBanner',{time:enabled?time(state.expiresAt):''});
    $('debugStatus').textContent=enabled?t('debugUntil',{time:time(state.expiresAt)}):
      items.length?t('debugSaved',{count:items.length.toLocaleString(locale)}):t('debugOff');
    $('debugEmpty').hidden=!enabled||!!items.length;
    $('debugEmpty').textContent=t(loaded>=0?'debugWaiting':'debugOther');
    $('debugPicker').hidden=!items.length;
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
    $('debugEndpoint').textContent=url?'POST '+url+' · HTTP '+(status??'—')+' · '+detail.id:t('debugLocal');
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
  async function read(){
    const id=picker.value, seq=++sequence;
    detail=undefined;
    draw();
    if(!id)return;
    try{
      const value=await call('read',{id});
      if(seq!==sequence||!opened||!admin.authenticated)return;
      detail=value;
      error();
      draw();
    }catch{if(seq===sequence)error('debugReadFailed')}
  }
  function options(){
    const current=picker.value;
    const choices=document.createDocumentFragment();
    const date=new Intl.DateTimeFormat(locale,{month:'2-digit',day:'2-digit',hour12:false,
      hour:'2-digit',minute:'2-digit',second:'2-digit'});
    for(const r of items)choices.append(new Option([date.format(new Date(r.time)),providers[r.provider]??t('notSent'),
      r.route??t('unknown'),effortLabel(r.effort),
      r.finished?r.status??t('interrupted'):t('running')].join(' · '),r.id));
    picker.replaceChildren(choices);
    if(items.some(r=>r.id===current))picker.value=current;
  }
  async function load(){
    if(!opened||!admin.authenticated||$('debugPanel').hidden||loaded===state.version||busy)return;
    const seq=++sequence;
    try{
      const result=await call('list');
      if(seq!==sequence)return;
      loaded=result.version;
      state.warning=result.warning;
      state.bytes=result.bytes;
      items=result.items;
      options();
      if(!items.length){wipe();loaded=result.version;draw();return}
      if(!picker.value||picker.value!==detail?.id||!detail?.finished)await read();
      else draw();
    }catch(e){
      if(seq!==sequence)return;
      opened=false;
      wipe();draw();
      if(e.message!=='403')error('debugReadFailed');
    }
  }
  function update(next,force=false){
    next=next??{};
    if(!force&&next.version===state.version&&next.enabled===state.enabled&&
      next.bytes===state.bytes&&(!opened||admin.authenticated))return;
    state=next;
    clearTimeout(expiry);
    if(!admin.authenticated||!state.cap){opened=false;wipe()}
    if(!state.bytes&&items.some(r=>r.finished))wipe();
    if(state.enabled)expiry=setTimeout(()=>update({...state,enabled:false,version:-1}),Math.max(0,state.expiresAt-Date.now()));
    if(force)options();
    draw();
    load();
  }
  async function control(action){
    if(busy)return;
    if(action==='start'&&!confirm(t('debugConfirm')))return;
    if(action==='clear'&&!confirm(t('debugClearConfirm')))return;
    busy=true;
    error();
    draw();
    try{
      if(!await admin.unlock())return error('unlockFailed');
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
  picker.onchange=read;
  $('debugSide').onchange=$('debugFormat').onchange=draw;
  $('debugBanner').onclick=()=>{$('debugTab').click();$('debugTab').scrollIntoView({block:'start'})};
  window.addEventListener('pagehide',()=>{
    if((state.enabled||busy)&&admin.authenticated)admin.post('debug',{action:'release'}).catch(()=>{});
    opened=false;
    wipe();
  });
  return {update,load};
}
