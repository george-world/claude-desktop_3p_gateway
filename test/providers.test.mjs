import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { bridge, alias } from '../src/free-bridge.mjs';
import { createMonitor } from '../src/monitor.mjs';
import { credentials, pairCode } from '../src/credentials.mjs';
import { bind } from '../src/routes.mjs';

const token = 'desktop-test-1234567890-'.repeat(2);
const env = {CLAUDE_GATEWAY_TOKEN:token,OPENROUTER_API_KEY:'sk-or-unique',OPENAI_API_KEY:'sk-test-o',DEEPSEEK_API_KEY:'sk-test-d'};
const free = {model:alias,messages:[]};
async function fixture(t, send, routes = [], vars = env, sync = null) {
  const dir = await mkdtemp(join(tmpdir(),'gateway-test-'));
  const monitor = await createMonitor(dir);
  const picker = {routes};
  const server = bridge(send,null,monitor,picker,sync,credentials(picker,vars)).listen(0,'127.0.0.1');
  await once(server,'listening');
  if(sync)server.emit('gatewayReady');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    monitor.cancelRefresh();
    await monitor.drain();
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  const origin = 'http://127.0.0.1:'+server.address().port;
  const get = async path=>(await fetch(origin+path)).json();
  const post = (body, key=token) => fetch(origin+'/v1/messages',{
    method:'POST',headers:{authorization:'Bearer '+key},body:JSON.stringify(body)
  });
  let session;
  const manage = (action,body) => fetch(origin+'/dashboard/'+action,{
    method:'POST',headers:{origin,'content-type':'application/json',...(session?{'x-gateway-session':session}:{})},
    body:JSON.stringify(body)
  });
  const unlock = async () => {
    const {challenge} = await get('/dashboard/identity');
    const code = pairCode(token,challenge);
    const res = await manage('pair',{code});
    assert.equal(res.status,200);
    session = (await res.json()).session;
    assert.ok(session);
    assert.equal((await manage('pair',{code})).status,403);
  };
  return {get,post,manage,unlock,monitor,dir};
}

test('Dashboard model writes and the keyless template use the same ordered Desktop mappings',async t=>{
  const sol=bind('openai','gpt-6.2-sol'),luna=bind('openai','gpt-5.6-luna');
  const calls=[];
  const sync=async(port,action,lang,models)=>{
    assert.equal(action,'sync');
    calls.push(models);
    return {status:'updated',models:'synced',port};
  };
  const {get,manage,unlock}=await fixture(t,async()=>assert.fail(),[sol,luna],env,sync);
  await unlock();
  let {menu}=await get('/dashboard/data');
  const check=async()=>{
    const config=await get('/dashboard/config');
    const catalog=await get('/v1/models');
    assert.equal(config.alwaysStartWithDefaultModel,true);
    assert.equal(config.inferenceGatewayApiKey,undefined);
    assert.deepEqual(config.inferenceModels,menu.items.map((item,i)=>({
      name:catalog.data[i].id,labelOverride:catalog.data[i].display_name,behavesAs:item.definition})));
    assert.deepEqual(calls.at(-1),config.inferenceModels);
  };
  await check();
  for(const [action,route,extra] of [
    ['definition',sol,{definition:'claude-sonnet-5-6',effort:'desktop'}],
    ['up',luna],['default',sol],['default',{provider:'openrouter',modelId:'openrouter/free'}],
    ['remove',luna],['add',{provider:'openrouter',modelId:'vendor/a:free'}]
  ]){
    const response=await manage('model',{action,provider:route.provider,model:route.modelId,
      revision:menu.revision,confirmed:true,...extra,inferenceModels:[{name:'ignored'}]});
    assert.equal(response.status,200);
    menu=await response.json();
    await check();
  }
  assert.equal(calls.length,7);
  assert.equal(calls.at(-1)[0].name,alias);
});

test('slow Desktop checks do not hold up Dashboard saves or publish a stale success',async t=>{
  const sol=bind('openai','gpt-6.2-sol'),luna=bind('openai','gpt-5.6-luna');
  const first=Promise.withResolvers(),last=Promise.withResolvers();
  const calls=[];
  const sync=async(port,action,language,models)=>{
    calls.push(models);
    if(calls.length===1)await first.promise;
    else last.resolve(models);
    return {status:'updated',models:'synced',port};
  };
  const {get,manage,unlock}=await fixture(t,async()=>assert.fail(),[sol,luna],env,sync);
  await unlock();
  let {menu}=await get('/dashboard/data');
  const timeout=setTimeout(()=>first.resolve(),5000);
  t.after(()=>clearTimeout(timeout));
  try{
    for(const change of [{action:'up',model:luna.modelId},{action:'remove',model:sol.modelId}]){
      const response=await manage('model',{...change,provider:'openai',revision:menu.revision,confirmed:true});
      assert.equal(response.status,200);
      menu=await response.json();
    }
    assert.equal(calls.length,1);
    assert.equal((await get('/dashboard/data')).service.desktop.models,'syncing');
  }finally{first.resolve()}
  assert.deepEqual((await last.promise).map(m=>m.name),[alias,luna.alias]);
  assert.equal((await get('/dashboard/data')).service.desktop.models,'synced');
});

test('retry queued mappings after Desktop exits with the latest saved order and definition',async t=>{
  const sol=bind('openai','gpt-6.2-sol'),luna=bind('openai','gpt-5.6-luna');
  let running=true;
  const synced=Promise.withResolvers();
  const sync=async(port,action,lang,models)=>{
    if(running)return {status:'pending',models:'pending',port};
    synced.resolve(models);
    return {status:'updated',models:'synced',port};
  };
  const {get,manage,unlock}=await fixture(t,async()=>assert.fail(),[sol,luna],env,sync);
  await unlock();
  let {menu}=await get('/dashboard/data');
  for(const change of [{action:'up',model:luna.modelId},
    {action:'definition',model:sol.modelId,definition:'claude-sonnet-5-6',effort:'desktop'}]){
    const response=await manage('model',{...change,provider:'openai',revision:menu.revision,confirmed:true});
    assert.equal(response.status,200);
    menu=await response.json();
  }
  assert.equal((await get('/dashboard/data')).service.desktop.models,'pending');
  running=false;
  const timeout=setTimeout(()=>synced.reject(Error('No automatic retry')),9000);
  t.after(()=>clearTimeout(timeout));
  const models=await synced.promise;
  assert.deepEqual(models.map(m=>m.name),[alias,luna.alias,menu.items[2].alias]);
  assert.equal(models[2].behavesAs,'claude-sonnet-5-6');
  assert.equal((await get('/dashboard/data')).service.desktop.models,'synced');
});

test('multi-provider mode requires a local bearer, pairs edits, and never forwards it to OpenRouter', async t => {
  const calls = [];
  const {get,post,manage,unlock} = await fixture(t,async (url,opts)=>{
    calls.push([url,opts.headers.authorization]);
    return Response.json({model:'vendor/model'});
  });
  const state = await get('/dashboard/data');
  const add = {action:'add',confirmed:true,model:'vendor/example',provider:'openrouter',revision:state.menu.revision};
  assert.equal((await post(free,'sk-or-unique')).status,401);
  assert.equal((await manage('model',add)).status,403);
  assert.equal((await manage('service',{action:'stop',confirmed:true,instance:state.service.instance})).status,403);
  await unlock();
  assert.equal((await manage('model',add)).status,200);
  assert.equal((await manage('model',add)).status,409);
  assert.equal((await get('/v1/models')).data[1].id,bind('openrouter','vendor/example').alias);
  assert.deepEqual(calls,[]);
  const res = await post(free);
  assert.equal(res.status,200);
  await res.text();
  assert.deepEqual(calls, [
    ['https://openrouter.ai/api/v1/messages','Bearer sk-or-unique'],
    ['https://openrouter.ai/api/v1/key','Bearer sk-or-unique']
  ]);
  const config = await get('/dashboard/config');
  assert.equal(config.inferenceCredentialKind,'helper-script');
  assert.match(config.inferenceCredentialHelper,/gateway-token\.cmd$/);
  const snapshots = JSON.stringify([config,await get('/dashboard/data'),await get('/dashboard/identity')]);
  for (const secret of Object.values(env)) assert.ok(!snapshots.includes(secret));
});

test('a missing OpenRouter key or local token never causes paid fallback', async t => {
  let count = 0;
  for (const vars of [{...env,OPENROUTER_API_KEY:''},{...env,CLAUDE_GATEWAY_TOKEN:''}]) {
    const {post,get} = await fixture(t,()=>{count++},[bind('deepseek','deepseek-flash')],vars);
    assert.equal((await get('/v1/models')).data[0].id,alias);
    assert.equal((await post(free)).status,503);
    assert.notEqual((await post(free,'sk-or-test')).status,200);
  }
  assert.equal(count,0);
});

const deep = bind('deepseek','deepseek-flash');
const prompt = {model:deep.alias,messages:[{role:'user',content:'Test'}],max_tokens:64};
const tool = {name:'greet',input_schema:{type:'object',properties:{}}};
const toolHistory = [...prompt.messages,
  {role:'assistant',content:[{type:'tool_use',id:'call_1',name:'greet',input:{}}]},
  {role:'user',content:[{type:'tool_result',tool_use_id:'call_1',content:'ok'}]}];

test('a failed default probe still allows a manually selected direct model without OpenRouter', async t => {
  const calls = [];
  const {get,post} = await fixture(t,async (url,opts)=>{
    calls.push([url,JSON.parse(opts.body).model]);
    return Response.json({id:'msg_direct',type:'message',model:deep.modelId,role:'assistant',
      content:[{type:'text',text:'ok'}],stop_reason:'end_turn'});
  },[deep],{CLAUDE_GATEWAY_TOKEN:token,DEEPSEEK_API_KEY:env.DEEPSEEK_API_KEY});
  const {service}=await get('/dashboard/data');
  assert.deepEqual(service.providers.configured,{openrouter:false,openai:false,deepseek:true});
  const probe=await post({...prompt,model:alias,max_tokens:1});
  assert.equal(probe.status,503);
  assert.match((await probe.json()).error.message,/No API key configured for openrouter/);
  assert.deepEqual(calls,[]);
  assert.equal((await (await post(prompt)).json()).content[0].text,'ok');
  assert.deepEqual((await get('/v1/models')).data.map(m=>m.id),[alias,deep.alias]);
  assert.equal((await post(free)).status,503);
  assert.deepEqual(calls,[['https://api.deepseek.com/anthropic/v1/messages',deep.modelId]]);
});

test('paired DeepSeek catalog filters models, caches on demand and binds only explicit additions', async t => {
  const calls = [];
  const {get,manage,unlock,post} = await fixture(t, async (url,opts)=>{
    calls.push([url,opts.headers.authorization,opts.redirect]);
    return Response.json({data:[{id:'deepseek-flash'},{id:'deepseek-v9-pro'},{id:'other-model'},{id:'sk-test-key'}]});
  });
  const {menu} = await get('/dashboard/data');
  const add = {action:'add',confirmed:true,model:deep.modelId,provider:'deepseek',revision:menu.revision};
  assert.equal((await manage('catalog',{provider:'deepseek'})).status,403);
  await unlock();
  assert.equal((await manage('model',add)).status,400);
  assert.equal((await manage('catalog',{provider:'https://other.invalid/'})).status,400);
  assert.deepEqual(calls,[]);
  for(let i=0;i<2;i++) {
    const res=await manage('catalog',{provider:'deepseek'});
    assert.equal(res.status,200);
    assert.deepEqual((await res.json()).models.map(m=>m.id),['deepseek-flash','deepseek-v9-pro']);
  }
  assert.equal((await manage('model',{...add,model:'deepseek-v4-pro'})).status,400);
  const changed = await (await manage('model',add)).json();
  assert.equal((await get('/v1/models')).data[1].id,deep.alias);
  assert.equal((await manage('model',{...add,action:'remove',revision:changed.revision})).status,200);
  assert.equal((await post(prompt)).status,400);
  assert.deepEqual(calls,[['https://api.deepseek.com/models','Bearer sk-test-d','error']]);
});

test('DeepSeek sends tool history to Messages and never triggers OpenRouter accounting', async t => {
  const calls = [];
  const {post,monitor} = await fixture(t,async (url,opts)=>{
    calls.push({url,auth:opts.headers.authorization,body:JSON.parse(opts.body),redirect:opts.redirect});
    return Response.json({id:'gen-must-not-query',type:'message',model:'deepseek-flash',role:'assistant',
      content:[{type:'text',text:'hello'}],usage:{input_tokens:9,output_tokens:4}});
  },[deep]);
  const input = {...prompt,messages:toolHistory,tools:[tool],tool_choice:{type:'auto'},system:'help'};
  const res = await post({...input,provider:'openrouter',base_url:'https://other.invalid',metadata:{name:'ignore'}});
  assert.equal(res.status,200);
  assert.equal((await res.json()).content[0].text,'hello');
  await monitor.drain();
  assert.deepEqual(calls,[{url:'https://api.deepseek.com/anthropic/v1/messages',
    auth:'Bearer sk-test-d',body:{...input,model:deep.modelId,thinking:{type:'disabled'}},redirect:'error'}]);
  const row = monitor.snapshot().rows[0];
  assert.equal(row.provider,'deepseek');
  assert.equal(row.model,'deepseek-flash');
  assert.equal(row.input,9);
  assert.equal(row.cost,undefined);
});

test('unsupported direct features and inconsistent tool histories fail before any key leaves', async t => {
  let calls = 0;
  const {post} = await fixture(t,async()=>{calls++;return Response.json({})},[deep]);
  for (const extra of [
    {messages:[{role:'user',content:[{type:'image',source:{}}]}]},
    {thinking:{type:'enabled'}}, {messages:toolHistory.slice(0,2)},
    {messages:[toolHistory[2]]}, {messages:[{role:'system',content:'unknown'}]},
    {messages:[]}, {tools:[{type:'web_search'}]}, {stream:'yes'}, {max_tokens:-1},
    {tools:false}, {tools:[{...tool,strict:true}]}, {temperature:'warm'}, {top_p:2}, {top_k:2},
    {output_config:{format:{type:'json_schema',schema:{}}}}, {mcp_servers:[{}]},
    {tool_choice:{type:'tool',name:'wrong'},tools:[tool]}
  ]) assert.equal((await post({...prompt,...extra})).status,400,JSON.stringify(extra));
  assert.equal(calls,0);
});

test('multi-provider OpenRouter failures keep quota categories without exposing provider diagnostics', async t => {
  const model = bind('openrouter','other/free:free');
  const {post,monitor} = await fixture(t,async url=>{
    if (url.endsWith('/key')) return Response.json({});
    return Response.json({error:{message:'daily limit: '+env.OPENROUTER_API_KEY}},{
      status:429,headers:{'retry-after':'12'}
    });
  },[model]);
  const res = await post({...prompt,model:model.alias});
  assert.equal(res.status,429);
  assert.equal(res.headers.get('retry-after'),'12');
  const body = await res.json();
  assert.ok(!JSON.stringify(body).includes(env.OPENROUTER_API_KEY));
  assert.equal(body.error.type,'rate_limit_error');
  await monitor.drain();
  assert.equal(monitor.snapshot().rows[0].rateLimit,'daily');
});

test('multi-provider OpenRouter stream errors are sanitized and cannot masquerade as success', async t => {
  const {post,monitor} = await fixture(t,async url=>url.endsWith('/key') ? Response.json({}) :
    streamResponse([events[0],{type:'error',error:{message:env.OPENROUTER_API_KEY}}]));
  const data = await readEvents(await post({...free,stream:true}));
  assert.equal(data.at(-1).type,'error');
  assert.ok(!JSON.stringify(data).includes(env.OPENROUTER_API_KEY));
  await monitor.drain();
  assert.equal(monitor.snapshot().rows[0].outcome,'error');
});

test('DeepSeek 429 stays per provider, passes retry timing and sanitizes the upstream error', async t => {
  const calls = [];
  const {post,monitor} = await fixture(t,async url=>{
    calls.push(url);
    return Response.json({error:{message:'sensitive original'}},{status:429,headers:{'retry-after':'21'}});
  },[deep]);
  const res = await post(prompt);
  assert.equal(res.status,429);
  assert.equal(res.headers.get('retry-after'),'21');
  const body = await res.json();
  assert.equal(body.error.type,'rate_limit_error');
  assert.doesNotMatch(JSON.stringify(body),/sensitive/);
  assert.equal(monitor.snapshot().quota,null);
  assert.deepEqual(calls,['https://api.deepseek.com/anthropic/v1/messages']);
});

function streamResponse(events, chunkSize=7) {
  const bytes = Buffer.from(': ping\r\n\r\n'+events.map(e=>'event: '+e.type+'\r\ndata: '+JSON.stringify(e)+'\r\n\r\n').join(''));
  return new Response(new ReadableStream({
    start(controller) {
      for (let i=0;i<bytes.length;i+=chunkSize) controller.enqueue(bytes.subarray(i,i+chunkSize));
      controller.close();
    }
  }),{headers:{'content-type':'text/event-stream'}});
}
async function readEvents(res) {
  assert.match(res.headers.get('content-type'),/^text\/event-stream/);
  return (await res.text()).split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5)));
}
const events = [
  {type:'message_start',message:{id:'msg_test',model:'deepseek-flash',usage:{input_tokens:7}}},
  {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
  {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'你好'}},
  {type:'content_block_stop',index:0},
  {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}},
  {type:'message_stop'}
];
test('debug preserves split SSE frames and separates upstream errors from sanitized Desktop errors',async t=>{
  let fail=false;
  const {post,unlock,manage}=await fixture(t,async()=>fail?
    Response.json({error:{message:'private upstream reason',api_key:'private'}},{status:403}):streamResponse(events,1),[deep]);
  await unlock();
  const debug=async(action,id)=>(await manage('debug',{action,id,confirmed:true,persist:true})).json();
  await debug('start');
  assert.deepEqual(await readEvents(await post({...prompt,stream:true})),events);
  const detail=await debug('read',(await debug('list')).items[0].id);
  assert.equal(detail.upstreamResponse,await streamResponse(events).text());
  assert.match(detail.response,/你好/);
  assert.match(detail.response,/message_stop/);
  fail=true;
  assert.equal((await post(prompt)).status,403);
  const other=await debug('read',(await debug('list')).items[0].id);
  assert.match(other.upstreamResponse,/private upstream reason/);
  assert.doesNotMatch(other.upstreamResponse,/"private"/);
  assert.doesNotMatch(other.response,/private upstream reason/);
});

test('concurrent free and DeepSeek chats keep separate keys and usage across split UTF-8 frames', async t => {
  const calls = [];
  const {post,monitor} = await fixture(t,async (url,opts)=>{
    calls.push([url,opts.headers.authorization]);
    if (url.endsWith('/key')) return Response.json({});
    if (url.includes('deepseek.com')) return streamResponse(events,1);
    return Response.json({model:'vendor/test',usage:{input_tokens:1,output_tokens:2}});
  },[deep]);
  const [a,b] = await Promise.all([post(free),post({...prompt,stream:true})]);
  assert.equal((await a.json()).model,'vendor/test');
  assert.deepEqual(await readEvents(b),events);
  await monitor.drain();
  assert.deepEqual(calls.sort(),[
    ['https://api.deepseek.com/anthropic/v1/messages','Bearer sk-test-d'],
    ['https://openrouter.ai/api/v1/key','Bearer sk-or-unique'],
    ['https://openrouter.ai/api/v1/messages','Bearer sk-or-unique']
  ]);
  const rows = monitor.snapshot().rows;
  assert.equal(rows.find(row=>row.provider==='deepseek').input,7);
  assert.equal(rows.find(row=>row.provider==='openrouter').output,2);
});

test('truncated and failed direct streams end with a sanitized error instead of success', async t => {
  const bad = [events.slice(0,3),[events[0],{type:'error',error:{message:'private upstream'}}],
    [events[0],events[5]], [...events.slice(0,3),events[4],events[5]],
    [events[0],events[2],...events.slice(3)], events.map((e,i)=>i===2?{...e,index:1}:e)];
  const {post,monitor} = await fixture(t,async()=>streamResponse(bad.shift()),[deep]);
  while (bad.length) {
    const received = await readEvents(await post({...prompt,stream:true}));
    assert.equal(received.at(-1).type,'error');
    assert.doesNotMatch(JSON.stringify(received),/private upstream/);
  }
  await monitor.drain();
  assert.ok(monitor.snapshot().rows.every(row=>row.outcome==='error'));
});

test('removal blocks new calls immediately and preserves an already selected in-flight route',{timeout:15000},async t=>{
  const calls=[];
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  const {get,post,manage,unlock}=await fixture(t,async (url,opts)=>{
    calls.push([url,JSON.parse(opts.body).model,opts.headers.authorization]);
    started.resolve();
    await finish.promise;
    return Response.json({type:'message',role:'assistant',model:deep.modelId,content:[{type:'text',text:'done'}]});
  },[deep]);
  await unlock();
  const {menu}=await get('/dashboard/data');
  const pending=post(prompt);
  await started.promise;
  try {
    const res=await manage('model',{action:'remove',model:deep.modelId,provider:'deepseek',revision:menu.revision});
    assert.equal(res.status,200);
    assert.equal((await post(prompt)).status,400);
  } finally { finish.resolve(); }
  assert.equal((await (await pending).json()).content[0].text,'done');
  assert.deepEqual(calls,[['https://api.deepseek.com/anthropic/v1/messages',deep.modelId,'Bearer '+env.DEEPSEEK_API_KEY]]);
});

const ai = bind('openai','gpt-6-luna');
const luna56 = bind('openai','gpt-5.6-luna');
const ask = {...prompt,model:ai.alias};

test('editing a saved model replaces one entry, forgets all prior IDs and preserves its position',async t=>{
  const calls=[];
  const {manage,get,unlock,post}=await fixture(t,async(url,opts)=>{
    if(url.endsWith('/models'))return Response.json({data:[{id:'deepseek-v4-pro'},{id:deep.modelId}]});
    calls.push([url,JSON.parse(opts.body).model]);
    return Response.json({id:'msg_demo',type:'message',role:'assistant',model:'deepseek-v4-pro',
      content:[{type:'text',text:'ok'}],usage:{input_tokens:1,output_tokens:1}});
  },[ai,deep]);
  const menu=async()=> (await get('/dashboard/data')).menu;
  const initial=await menu();
  const edit={action:'replace',model:'deepseek-v4-pro',provider:'deepseek',definition:'claude-haiku-5-5',
    previous:ai.alias,confirmed:true,revision:initial.revision};
  assert.equal((await manage('model',edit)).status,403);
  await unlock();
  assert.equal((await manage('model',edit)).status,400);
  assert.equal((await manage('catalog',{provider:'deepseek'})).status,200);
  for(const invalid of [{confirmed:false},{definition:'made-up'},{previous:alias},{previous:'unknown'},
    {model:'deepseek-missing'},{definition:undefined}])
    assert.equal((await manage('model',{...edit,...invalid})).status,400);
  assert.equal((await manage('model',{...edit,model:deep.modelId})).status,409);
  assert.deepEqual(await menu(),initial);
  const profile=await manage('model',{action:'definition',provider:ai.provider,model:ai.modelId,
    definition:'claude-sonnet-5-6',confirmed:true,revision:initial.revision});
  const {items,revision}=await profile.json();
  assert.equal((await manage('model',edit)).status,409);
  const result=await manage('model',{...edit,previous:items[1].alias,revision});
  assert.equal(result.status,200);
  const {items:updated}=await result.json();
  assert.deepEqual(updated.map(m=>m.modelId),['openrouter/free','deepseek-v4-pro',deep.modelId]);
  assert.equal(updated[1].definition,'claude-haiku-5-5');
  assert.deepEqual(updated[2],initial.items[2]);
  assert.equal((await get('/v1/models')).first_id,alias);
  for(const model of [ai.alias,items[1].alias])assert.equal((await post({...ask,model})).status,400);
  assert.deepEqual(calls,[]);
  assert.equal((await post({...ask,model:updated[1].alias})).status,200);
  assert.deepEqual(calls,[['https://api.deepseek.com/anthropic/v1/messages','deepseek-v4-pro']]);
});

test('a replacement keeps a selected default only with explicit confirmation',async t=>{
  const {manage,get,unlock}=await fixture(t,()=>assert.fail('No upstream request'),[ai,deep]);
  await unlock();
  const revision=(await get('/dashboard/data')).menu.revision;
  const selected=await manage('model',{action:'default',provider:'openai',model:ai.modelId,confirmed:true,revision});
  const edit={action:'replace',provider:'openrouter',model:'vendor/paid',definition:'claude-sonnet-4-5',
    previous:ai.alias,confirmed:true,revision:(await selected.json()).revision};
  assert.equal((await manage('model',edit)).status,400);
  assert.equal((await get('/v1/models')).first_id,ai.alias);
  assert.equal((await manage('model',{...edit,confirmDefault:true})).status,200);
  const list=await get('/v1/models');
  assert.equal(list.first_id,bind('openrouter','vendor/paid').alias);
  assert.deepEqual(list.data.slice(1).map(m=>m.id),[alias,deep.alias]);
});

test('DeepSeek effort maps Desktop levels and supports streamed thinking and tool continuations',async t=>{
  const calls=[];
  const thinking={type:'thinking',thinking:'test payload',signature:'test'};
  const stream=[events[0],{type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}},
    {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'test payload'}},
    {type:'content_block_stop',index:0},
    ...events.slice(1,4).map(e=>({...e,index:1})),...events.slice(4)];
  const {get,manage,unlock,post}=await fixture(t,async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push(body);
    if(body.stream)return streamResponse(stream,3);
    const content=[{type:'text',text:'ok'}];
    if(body.thinking.type==='enabled')content.unshift(thinking);
    return Response.json({type:'message',id:'msg_1',model:body.model,role:'assistant',content,stop_reason:'end_turn'});
  },[deep]);
  await unlock();
  const select=async effort=>manage('model',{action:'definition',provider:'deepseek',model:deep.modelId,confirmed:true,
    definition:'claude-haiku-5-5',effort,revision:(await get('/dashboard/data')).menu.revision});
  assert.equal((await select('medium')).status,400);
  assert.equal((await select('desktop')).status,200);
  const model=(await get('/v1/models')).data[1].id;
  for(const [requested,actual] of [['low','low'],['medium','high'],['high','high'],['xhigh','high'],['max','max']]){
    const r=await post({...prompt,model,output_config:{effort:requested},thinking:{type:'adaptive'}});
    assert.deepEqual((await r.json()).content[0],thinking);
    assert.deepEqual(calls.at(-1).thinking,{type:'enabled'});
    assert.deepEqual(calls.at(-1).output_config,{effort:actual});
  }
  assert.equal((await post({...prompt,model})).status,200);
  assert.deepEqual(calls.at(-1).thinking,{type:'disabled'});
  assert.equal((await post({...prompt,model,output_config:{effort:'unknown'}})).status,400);
  assert.equal((await select('max')).status,200);
  assert.deepEqual(await readEvents(await post({...prompt,model,stream:true})),stream);
  const messages=structuredClone(toolHistory);
  messages[1].content.unshift(thinking);
  assert.equal((await post({...prompt,model,tools:[tool],messages})).status,200);
  assert.deepEqual(calls.at(-1).messages,messages);
  assert.equal((await post({...prompt,model,tools:[tool],tool_choice:{type:'any'}})).status,400);
  assert.equal(calls.length,8);
});

test('OpenRouter Free remains free and passes only the selected effort to Messages',async t=>{
  const sent=[];
  const {get,manage,unlock,post}=await fixture(t,async(url,opts)=>{
    if(url.endsWith('/key'))return Response.json({});
    sent.push(JSON.parse(opts.body));
    return Response.json({model:'vendor/free'});
  });
  await unlock();
  for(const effort of ['high','none','desktop','default']){
    const res=await manage('model',{action:'definition',provider:'openrouter',model:'openrouter/free',confirmed:true,
      definition:'claude-sonnet-4-5',effort,revision:(await get('/dashboard/data')).menu.revision});
    assert.equal(res.status,200);
    const reply=await post({...free,output_config:{effort:'low',extra:'ignore'}});
    assert.equal(reply.status,200);
    await reply.text();
    assert.equal(sent.at(-1).model,'openrouter/free');
  }
  assert.deepEqual(sent.map(b=>b.output_config),[{effort:'high'},undefined,{effort:'low'},undefined]);
  assert.deepEqual(sent.map(b=>b.thinking),[undefined,{type:'disabled'},undefined,undefined]);
});

test('per-model effort governs Responses requests without raising the one-token selection budget',async t=>{
  const sol=bind('openai','gpt-6.2-sol'), calls=[];
  const {manage,get,unlock,post,monitor,dir}=await fixture(t,async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push(body);
    if(url.endsWith('/chat/completions'))return Response.json({model:sol.modelId,id:'chat',
      choices:[{finish_reason:'length',message:{role:'assistant',content:'a'}}]});
    return Response.json({...base,model:body.model,output:[outputText('ok')]});
  },[sol,luna56]);
  const menu=async()=> (await get('/dashboard/data')).menu;
  const save=async(route,effort)=>manage('model',{action:'definition',provider:'openai',model:route.modelId,
    definition:route===sol?'claude-sonnet-5-6':'claude-haiku-5-5',confirmed:true,revision:(await menu()).revision,effort});
  await unlock();
  assert.equal((await save(sol,'none')).status,400);
  assert.equal((await save(sol,'arbitrary')).status,400);
  assert.equal((await save(sol,'desktop')).status,200);
  assert.equal((await save(luna56,'high')).status,200);
  const [,s,l]=(await menu()).items;
  assert.deepEqual([s.effort,l.effort],['desktop','high']);
  async function run(model,opts={}){
    const result=await post({...ask,model,temperature:0.5,top_p:0.9,...opts});
    assert.equal(result.status,200);
    await result.text();
    return calls.at(-1);
  }
  for(const effort of ['low','medium','high','xhigh','max']){
    const body=await run(s.alias,{thinking:{type:'adaptive'},output_config:{effort}});
    assert.deepEqual(body.reasoning,{effort});
    assert.equal(body.output_config,undefined);
  }
  assert.equal((await run(s.alias)).reasoning,undefined);
  const fixed=await run(l.alias,{output_config:{effort:'low'}});
  assert.deepEqual(fixed.reasoning,{effort:'high'});
  assert.equal(fixed.temperature,undefined);
  assert.equal(fixed.top_p,undefined);
  const check=await run(s.alias,{max_tokens:1,output_config:{effort:'max'}});
  assert.equal(check.max_completion_tokens,1);
  assert.equal(check.reasoning_effort,undefined);
  assert.equal((await save(luna56,'none')).status,200);
  const off=await run(l.alias,{thinking:{type:'adaptive'},output_config:{effort:'max'}});
  assert.deepEqual(off.reasoning,{effort:'none'});
  assert.equal(off.temperature,0.5);
  assert.equal(calls.length,9);
  // Log the actual outbound level, including overrides and selection probes.
  // Later edits to the profile must not change previous rows.
  const expected=['low','medium','high','xhigh','max','default','high','default','none'];
  const history=(await get('/dashboard/data')).rows;
  assert.deepEqual(history.map(r=>r.effort).sort(),[...expected].sort());
  await monitor.drain();
  const lines=(await readFile(join(dir,'requests.jsonl'),'utf8')).trim().split('\n');
  assert.deepEqual(lines.map(line=>JSON.parse(line).effort),expected);
  assert.deepEqual((await createMonitor(dir)).snapshot().rows.map(r=>r.effort).sort(),[...expected].sort());
});

test('Code keeps inline system text in place and honors effort changes without downgrading the request',async t=>{
  const sol=bind('openai','gpt-6.2-sol'), calls=[];
  const {post,manage,get,unlock}=await fixture(t,async (url,options)=>{
    assert.ok(url.endsWith('/responses'));
    const body=JSON.parse(options.body);
    calls.push(body);
    return Response.json({...base,model:body.model,output:[outputText('ok')]});
  },[sol,luna56,deep]);
  await unlock();
  const saved=await manage('model',{action:'definition',confirmed:true,provider:'openai',model:sol.modelId,
    definition:'claude-sonnet-5-6',effort:'desktop',revision:(await get('/dashboard/data')).menu.revision});
  const model=(await saved.json()).items[1].alias;
  const user={role:'user',content:'Example'},system={role:'system',content:'Use concise text'};
  const assistant={role:'assistant',content:'OK'};
  const effort=level=>({role:'system',content:[],output_config:{effort:level}});
  const request={model,system:'Earlier instruction',output_config:{effort:'high'},thinking:{type:'adaptive'},
    tools:[tool,{...tool,name:'hidden',defer_loading:true}],messages:[user,system]};
  assert.equal((await post(request)).status,200);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].input,[user,system]);
  assert.equal(calls[0].instructions,request.system);
  assert.deepEqual(calls[0].reasoning,{effort:'high'});
  assert.deepEqual(calls[0].tools.map(x=>x.name),['greet']);
  const later={...request,messages:[user,system,{...system,content:'Temporary',clear_at:'next_user_message'},
    assistant,effort('medium'),user,effort('low')]};
  assert.equal((await post(later)).status,200);
  assert.deepEqual(calls.at(-1).input,[user,system,assistant,user]);
  assert.deepEqual(calls.at(-1).reasoning,{effort:'low'});
  assert.equal((await post({...later,model:luna56.alias,thinking:undefined})).status,200);
  assert.deepEqual(calls.at(-1).reasoning,{effort:'none'});
  for(const messages of [[system,user],[user,system,user],[user,assistant,system],
    [user,{...system,content:[{type:'tool_addition',tool}]}],
    [user,{...system,clear_at:'unsupported'}],[user,effort('unsupported')],[effort('max')]]){
    assert.equal((await post({...request,messages})).status,400);
  }
  assert.equal((await post({...request,model:deep.alias,thinking:undefined})).status,400);
  assert.equal(calls.length,3);
});

test('Desktop definitions can change without rebinding old sessions or switching providers',async t=>{
  const models=[];
  const {manage,get,unlock,post}=await fixture(t,async(_,opts)=>{
    models.push(JSON.parse(opts.body).model);
    return Response.json({...base,output:[outputText('ok')]});
  },[ai,deep]);
  await unlock();
  const change=async definition=>manage('model',{action:'definition',provider:'openai',model:ai.modelId,
    confirmed:true,definition,revision:(await get('/dashboard/data')).menu.revision});
  assert.equal((await change('../invalid')).status,400);
  assert.equal((await change('claude-opus-4-6')).status,200);
  const items=(await get('/dashboard/data')).menu.items;
  assert.equal(items[1].alias,ai.alias.replace('sonnet-4-5','opus-4-6'));
  assert.equal(items[2].alias,deep.alias);
  assert.equal((await change('claude-sonnet-5')).status,200);
  const current=(await get('/v1/models')).data[1].id;
  for(const model of [ai.alias,items[1].alias,current])assert.equal((await post({...ask,model})).status,200);
  assert.deepEqual(models,[ai.modelId,ai.modelId,ai.modelId]);
  assert.equal((await post({...ask,model:current.replace('sonnet-5','haiku-4-5')})).status,400);
});

test('debug is opt-in and isolates both message pairs from logs and other sessions',async t=>{
  const {post,manage,get,unlock,monitor,dir}=await fixture(t,async()=>Response.json({
    ...base,output:[outputText('private answer')]
  }),[ai]);
  const debug=(action,params={})=>manage('debug',{action,...params});
  assert.equal((await debug('start',{confirmed:true})).status,403);
  await unlock();
  await (await post(ask)).text();
  assert.equal((await debug('start')).status,400);
  assert.equal((await debug('start',{confirmed:true})).status,400);
  assert.equal((await debug('start',{confirmed:true,persist:true})).status,200);
  const list=async()=> (await (await debug('list')).json()).items;
  assert.deepEqual(await list(),[]);
  const input={...ask,messages:[{role:'user',content:'private question '+env.OPENAI_API_KEY}]};
  const response=await post(input);
  assert.equal((await response.json()).content[0].text,'private answer');
  const [row]=await list();
  assert.equal(row.status,200);
  const detail=await (await debug('read',{id:row.id})).json();
  assert.match(detail.request,/private question/);
  assert.equal(JSON.parse(detail.request).model,ai.alias);
  assert.equal(JSON.parse(detail.upstreamRequest).model,ai.modelId);
  assert.match(detail.upstreamResponse,/private answer/);
  assert.equal(JSON.parse(detail.response).content[0].text,'private answer');
  for(const key of Object.values(env))assert.ok(!JSON.stringify(detail).includes(key));
  for(const summary of [await get('/dashboard/data'),await list()])
    assert.doesNotMatch(JSON.stringify(summary),/private answer|private question/);
  await monitor.drain();
  const log=await readFile(join(dir,'requests.jsonl'),'utf8');
  assert.ok(log.includes(row.id));
  assert.doesNotMatch(log,/private answer|private question/);
  for(const key of Object.values(env))assert.ok(!log.includes(key));
  assert.equal((await debug('clear')).status,400);
  assert.equal((await debug('clear',{confirmed:true})).status,200);
  assert.deepEqual(await list(),[]);
  await (await post(ask)).text();
  const [next]=await list();
  await unlock();
  assert.equal((await debug('read',{id:next.id})).status,403);
  assert.equal((await debug('start',{confirmed:true,persist:true})).status,409);
  assert.equal((await debug('stop')).status,200);
  assert.equal((await debug('read',{id:next.id})).status,200);
  assert.equal((await debug('clear',{confirmed:true})).status,200);
  assert.equal((await debug('read',{id:next.id})).status,404);
});

test('ordering never selects a paid default implicitly or changes existing aliases',async t=>{
  const {get,manage,unlock}=await fixture(t,()=>assert.fail('No inference'),[ai,deep]);
  const ids=async()=> (await get('/v1/models')).data.map(m=>m.id);
  const initial=(await get('/dashboard/data')).menu;
  const edit=async(action,route,confirmed=true,revision)=>manage('model',{action,model:route.modelId,provider:route.provider,
    confirmed,revision:revision??(await get('/dashboard/data')).menu.revision});
  assert.equal((await edit('default',deep)).status,403);
  await unlock();
  assert.equal((await edit('up',ai)).status,400);
  assert.equal((await edit('down',ai)).status,200);
  assert.deepEqual(await ids(),[alias,deep.alias,ai.alias]);
  assert.equal((await edit('default',ai,true,initial.revision)).status,409);
  assert.equal((await edit('default',ai,false)).status,400);
  assert.equal((await edit('default',ai)).status,200);
  assert.deepEqual(await ids(),[ai.alias,alias,deep.alias]);
  assert.equal((await get('/v1/models')).first_id,ai.alias);
  assert.deepEqual((await get('/dashboard/data')).menu.items.map(m=>m.alias),await ids());
  assert.equal((await edit('remove',ai)).status,400);
  const freeRoute={modelId:'openrouter/free',provider:'openrouter'};
  assert.equal((await edit('remove',freeRoute)).status,400);
  assert.equal((await edit('up',deep)).status,200);
  assert.deepEqual(await ids(),[ai.alias,deep.alias,alias]);
  assert.equal((await edit('default',freeRoute)).status,200);
  assert.deepEqual(await ids(),[alias,ai.alias,deep.alias]);
});
test('Luna selection probes disable reasoning and never increase the one-token cap',async t=>{
  const routes=[ai,luna56];
  const calls=[];
  const {post}=await fixture(t,async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push([url,body]);
    return Response.json({id:'chatcmpl_probe',model:body.model,
      choices:[{finish_reason:'length',message:{role:'assistant',content:'K'}}]});
  },routes);
  for(const route of routes){
    const res=await post({...ask,model:route.alias,max_tokens:1});
    assert.equal(res.status,200);
    assert.equal((await res.json()).model,route.modelId);
  }
  assert.deepEqual(calls,routes.map(({modelId})=>['https://api.openai.com/v1/chat/completions',{
    model:modelId,store:false,max_completion_tokens:1,reasoning_effort:'none',messages:prompt.messages
  }]));
});

test('only the exact Luna one-token output-limit response maps to an empty truncated message',async t=>{
  const saved=bind('openai','gpt-4.1-mini');
  const limit='Could not finish the message because max_tokens or model output limit was reached. Please try again with higher max_tokens.';
  let attempts=0, status=400, message=limit, type='invalid_request_error';
  const {post,monitor}=await fixture(t,async()=>{
    attempts++;
    return Response.json({error:{message,type,param:null,code:null}},{status});
  },[ai,luna56,saved]);
  const probe={...ask,max_tokens:1};
  for (const route of [ai,luna56]) {
    const response=await post({...probe,model:route.alias});
    assert.equal(response.status,200);
    const reply=await response.json();
    assert.equal(reply.type,'message');
    assert.equal(reply.model,route.modelId);
    assert.equal(reply.stop_reason,'max_tokens');
    assert.deepEqual(reply.content,[]);
    assert.deepEqual(reply.usage,{});
  }
  assert.equal((await post(ask)).status,400);
  assert.equal((await post({...probe,model:saved.alias})).status,400);
  for(status of [401,403,429,500])assert.equal((await post(probe)).status,status);
  status=400;
  type='authentication_error';
  assert.equal((await post(probe)).status,400);
  type='invalid_request_error';
  for(message of ['Invalid max_tokens',limit+' secret','x'.repeat(66000)]){
    const response=await post(probe);
    assert.equal(response.status,400);
    assert.doesNotMatch(await response.text(),/secret|x{10}/);
  }
  await monitor.drain();
  const rows=monitor.snapshot().rows;
  assert.equal(attempts,12);
  assert.equal(rows.length,attempts);
  assert.equal(rows.filter(r=>r.upstreamStatus===400&&r.status===200&&r.model==='unknown'&&
    r.route.startsWith('gpt-')&&r.output===undefined&&r.cost===undefined).length,2);
  assert.doesNotMatch(JSON.stringify(rows),/Could not finish|secret/);
});

test('saved GPT-4.1 Desktop selection checks keep their exact budget and never retry on another API',async t=>{
  const saved=bind('openai','gpt-4.1-mini');
  const calls=[];
  const {post,monitor}=await fixture(t,async(url,opts)=>{
    calls.push([url,JSON.parse(opts.body),opts.headers.authorization]);
    if(calls.length===2)return new Response('private',{status:403});
    return Response.json({id:'chatcmpl_probe',model:'gpt-4.1-mini',usage:{prompt_tokens:7,completion_tokens:1},
      choices:[{finish_reason:'length',message:{role:'assistant',content:'K'}}]});
  },[saved]);
  const input={...ask,model:saved.alias,max_tokens:1,system:[{type:'text',text:'Probe'}],metadata:{user_id:'private'}};
  const res=await post(input);
  assert.equal(res.status,200);
  const reply=await res.json();
  assert.equal(reply.stop_reason,'max_tokens');
  assert.deepEqual(reply.content,[{type:'text',text:'K'}]);
  assert.deepEqual(reply.usage,{input_tokens:7,output_tokens:1});
  assert.equal((await post(input)).status,403);
  const expected=['https://api.openai.com/v1/chat/completions',{
    model:saved.modelId,store:false,max_completion_tokens:1,
    messages:[{role:'system',content:'Probe'},{role:'user',content:'Test'}]
  },'Bearer '+env.OPENAI_API_KEY];
  assert.deepEqual(calls,[expected,expected]);
  await monitor.drain();
  assert.equal(monitor.snapshot().rows.find(row=>row.outcome==='ok').output,1);
});

test('Desktop streaming defaults use standard generation and keep deferred tools private', async t => {
  const captured = [];
  const {post} = await fixture(t,async (url,opts)=>{
    captured.push(JSON.parse(opts.body));
    return url.includes('openai.com') ? streamResponse([started,done([outputText('ok')])]) : streamResponse(events);
  },[ai,deep]);
  const input={
    messages:[{role:'user',content:[{type:'text',text:'Local QA'}]}],
    stream:true,max_tokens:32000,thinking:{type:'enabled',budget_tokens:31999},
    system:[{type:'text',text:'Do not run tools'}],
    tools:[tool,{...tool,name:'private_deferred',defer_loading:true}],metadata:{user_id:'private'}
  };
  for(const route of [ai,deep]){
    const result=await readEvents(await post({...input,model:route.alias}));
    assert.equal(result.at(-1).type,'message_stop');
    const body=captured.at(-1);
    assert.equal(body.tools.length,1);
    assert.equal(body.tools[0].name,'greet');
    assert.doesNotMatch(JSON.stringify(body),/private|31999/);
    assert.deepEqual(body.thinking,route===ai ? undefined : {type:'disabled'});
    assert.deepEqual(body.reasoning,route===ai ? {effort:'none'} : undefined);
    assert.equal(body.max_tokens ?? body.max_output_tokens,32000);
    for (const override of [
      {thinking:{type:'enabled',budget_tokens:2048}}, {thinking:{type:'adaptive'}},
      {tool_choice:{type:'tool',name:'private_deferred'}},
      {messages:[{role:'assistant',content:[{type:'thinking',thinking:'private'}]}]},
      {messages:[{role:'user',content:[{type:'tool_reference',tool_name:'private_deferred'}]}]}
    ]) assert.equal((await post({...input,model:route.alias,...override})).status,400);
  }
  assert.equal(captured.length,2);
});

const base = {id:'resp_123',model:'gpt-6-luna',status:'completed',usage:{input_tokens:23,output_tokens:8}};
const outputText = text => ({type:'message',role:'assistant',content:[{type:'output_text',text}]});
const functionCall = (id,args) => ({type:'function_call',id:'fc_'+id,call_id:'call_'+id,name:'greet',arguments:args});
test('the OpenAI catalog discovers text models while saved GPT-4.1 chats keep their routes',async t=>{
  const saved=bind('openai','gpt-4.1-mini');
  const oldId='gateway-e207a0787e0f5747c0b41a06936d1db8/claude-sonnet-4-5';
  const calls=[];
  const {post,get,unlock,manage}=await fixture(t,async(url,opts)=>{
    if(url.endsWith('/models'))return Response.json({data:[
      'gpt-4.1','gpt-4.1-mini','gpt-4.1-nano','gpt-5.6-luna','gpt-6-luna','gpt-6-luna','other',
      'gpt-6.2-sol','gpt-8-mini','gpt-8-audio-preview','gpt-image-1','gpt-8/invalid',null
    ].map(id=>({id}))});
    const body=JSON.parse(opts.body);
    calls.push(body);
    return Response.json({...base,model:body.model,output:[outputText('ok')]});
  },[saved]);
  await unlock();
  const {models}=await (await manage('catalog',{provider:'openai'})).json();
  assert.deepEqual(models.map(m=>m.id),['gpt-5.6-luna','gpt-6-luna','gpt-6.2-sol','gpt-8-mini']);
  const edit=async(action,model)=>manage('model',{action,model,provider:'openai',
    revision:(await get('/dashboard/data')).menu.revision,confirmed:true});
  assert.equal((await edit('add',luna56.modelId)).status,200);
  assert.deepEqual((await get('/v1/models')).data.map(m=>m.id),[alias,oldId,luna56.alias]);
  for(const model of [oldId,luna56.alias])assert.equal((await post({...ask,model})).status,200);
  assert.equal((await edit('remove',saved.modelId)).status,200);
  assert.equal((await post({...ask,model:oldId})).status,400);
  assert.equal((await edit('add','gpt-9-unlisted')).status,400);
  assert.equal((await edit('add','gpt-6.2-sol')).status,200);
  assert.equal((await get('/v1/models')).data.at(-1).display_name,'OpenAI · gpt-6.2-sol');
  for(const id of ['gpt-4.1-mini','gpt-4.1-nano','gpt-4.1'])assert.equal((await edit('add',id)).status,400);
  assert.deepEqual(calls.map(b=>[b.model,b.reasoning]),[['gpt-4.1-mini',undefined],['gpt-5.6-luna',{effort:'none'}]]);
});

test('OpenAI binds to Responses, keeps the full system and tool history and returns a Messages reply', async t => {
  const calls = [];
  const {post,monitor,get,unlock,manage} = await fixture(t,async (url,opts)=>{
    calls.push({url,auth:opts.headers.authorization,body:opts.body&&JSON.parse(opts.body),redirect:opts.redirect});
    if (url.endsWith('/models')) return Response.json({data:[{id:'gpt-6-luna'},{id:'whisper-1'},{id:'other'}]});
    return Response.json({...base,output:[outputText('你好'),functionCall(2,'{"name":"Lee"}')]});
  });
  await unlock();
  const models = await (await manage('catalog',{provider:'openai'})).json();
  assert.deepEqual(models.models,[{id:'gpt-6-luna',name:'gpt-6-luna',
    effortOptions:['none','desktop','low','medium','high','xhigh','max']}]);
  const {menu} = await get('/dashboard/data');
  assert.equal((await manage('model',{provider:'openai',model:ai.modelId,action:'add',
    confirmed:true,revision:menu.revision})).status,200);
  const res = await post({...ask,messages:toolHistory,tools:[tool],system:[{type:'text',text:'first'},{type:'text',text:'second'}],
    tool_choice:{type:'tool',name:'greet',disable_parallel_tool_use:true},temperature:0,
    store:true,previous_response_id:'must-not-leave',url:'https://untrusted.invalid',metadata:{user_id:'secret'}});
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{
    type:'message',id:base.id,role:'assistant',model:base.model,stop_reason:'tool_use',stop_sequence:null,usage:base.usage,
    content:[{type:'text',text:'你好'},{type:'tool_use',name:'greet',id:'call_2',input:{name:'Lee'}}]
  });
  await monitor.drain();
  assert.deepEqual(calls,[
    {url:'https://api.openai.com/v1/models',auth:'Bearer sk-test-o',redirect:'error',body:undefined},
    {url:'https://api.openai.com/v1/responses',auth:'Bearer sk-test-o',redirect:'error',body:{
      model:'gpt-6-luna',store:false,reasoning:{effort:'none'},instructions:'first\nsecond',temperature:0,max_output_tokens:64,
      input:[{role:'user',content:'Test'},{type:'function_call',call_id:'call_1',name:'greet',arguments:'{}'},
        {type:'function_call_output',call_id:'call_1',output:'ok'}],
      tools:[{type:'function',name:'greet',parameters:tool.input_schema,strict:false}],
      tool_choice:{type:'function',name:'greet'},parallel_tool_calls:false
    }}
  ]);
  const row = monitor.snapshot().rows[0];
  assert.equal(row.provider,'openai');
  assert.equal(row.model,base.model);
  assert.equal(row.input,23);
  assert.equal(row.output,8);
  assert.equal(row.cost,undefined);
});

test('OpenAI rejects unsupported inputs locally, normalizes refusal and length, never executes partial tools', async t => {
  const results = [
    {...base,status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[outputText('part'),functionCall(3,'{')]},
    {...base,output:[{type:'message',content:[{type:'refusal',refusal:'Cannot do this'}]}]},
    {...base,output:[functionCall(4,'not-json')]},
    {...base,status:'failed',error:{message:'private'}}
  ];
  const {post} = await fixture(t,async()=>Response.json(results.shift()),[ai]);
  assert.equal((await post({...ask,stop_sequences:['stop']})).status,400);
  assert.equal((await post({...ask,thinking:{type:'enabled'}})).status,400);
  assert.equal(results.length,4);
  const partial = await (await post(ask)).json();
  assert.equal(partial.stop_reason,'max_tokens');
  assert.deepEqual(partial.content,[{type:'text',text:'part'}]);
  const refusal = await (await post(ask)).json();
  assert.equal(refusal.content[0].text,'Cannot do this');
  for (let i=0;i<2;i++) {
    const res = await post(ask);
    assert.equal(res.status,502);
    assert.doesNotMatch(await res.text(),/private|not-json/);
  }
});

const started = {type:'response.created',response:{...base,status:'in_progress',output:[],usage:null}};
const textDelta = {type:'response.output_text.delta',output_index:0,content_index:0,delta:'早安'};
const done = output => ({type:'response.completed',response:{...base,output}});

test('Debug retains both completed Sol replies when the final event precedes HTTP EOF',async t=>{
  const sol=bind('openai','gpt-6.2-sol');
  const frames=[started,textDelta,done([outputText('早安')])].map(e=>e.response?
    {...e,response:{...e.response,model:sol.modelId}}:e);
  const wire=await streamResponse(frames).text();
  let cancelled=false;
  const {post,unlock,manage}=await fixture(t,async()=>new Response(new ReadableStream({
    // The adapter stops on response.completed. Do not save a partial frame
    // received in the same network chunk beyond the validated response.
    start(controller){controller.enqueue(Buffer.from(wire+'data: {"password":"unfinished'))},
    cancel(){cancelled=true}
  }),{headers:{'content-type':'text/event-stream'}}),[sol]);
  await unlock();
  const debug=async(action,id)=>(await manage('debug',{action,id,confirmed:true,persist:true})).json();
  await debug('start');
  const res=await post({...ask,model:sol.alias,stream:true});
  const text=await res.text();
  assert.equal(res.status,200);
  assert.match(text,/message_stop/);
  const [record]=(await debug('list')).items;
  assert.equal(record.finished,true);
  await debug('stop');
  const detail=await debug('read',record.id);
  assert.equal(detail.truncated,false);
  assert.equal(detail.upstreamResponse,wire);
  assert.equal(detail.response,text);
  assert.equal(cancelled,true);
});

test('Debug still withholds an unfinished upstream after a streamed API error',async t=>{
  const wire=await streamResponse([started,textDelta,{type:'response.failed'}]).text();
  const {post,unlock,manage}=await fixture(t,async()=>new Response(new ReadableStream({
    start(controller){controller.enqueue(Buffer.from(wire+'data: {"password":"unfinished'))}
  }),{headers:{'content-type':'text/event-stream'}}),[ai]);
  await unlock();
  const debug=async(action,id)=>(await manage('debug',{action,id,confirmed:true,persist:true})).json();
  await debug('start');
  const res=await post({...ask,stream:true});
  assert.match(await res.text(),/event: error/);
  const [record]=(await debug('list')).items;
  const detail=await debug('read',record.id);
  assert.equal(detail.truncated,true);
  assert.equal(detail.upstreamResponse,undefined);
  assert.doesNotMatch(JSON.stringify(detail),/unfinished/);
});

test('Sol keeps the probe cap and returns only visible text for JSON and streaming',async t=>{
  const sol=bind('openai','gpt-6.2-sol'), calls=[];
  const {post}=await fixture(t,async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push(body);
    if(url.endsWith('/chat/completions')) return Response.json({error:{type:'invalid_request_error',
      message:'Could not finish the message because max_tokens or model output limit was reached. Please try again with higher max_tokens.'}},{status:400});
    const response={...base,model:sol.modelId,output:[
      {type:'reasoning',summary:[{type:'summary_text',text:'hidden'}]},outputText('visible')]};
    return body.stream ? streamResponse([{...started,response:{...started.response,model:sol.modelId}},
      {type:'response.output_text.delta',output_index:1,content_index:0,delta:'visible'},
      {type:'response.completed',response}]) : Response.json(response);
  },[sol,deep]);
  const input={...ask,model:sol.alias,temperature:0,top_p:1};
  const probe=await post({...input,max_tokens:1});
  assert.equal((await probe.json()).stop_reason,'max_tokens');
  assert.equal(calls[0].max_completion_tokens,1);
  for(const stream of [false,true]){
    const result=await (await post({...input,stream})).text();
    assert.match(result,/visible/);
    if(stream) assert.match(result,/message_stop/);
    assert.doesNotMatch(result,/hidden/);
  }
  assert.equal(calls.length,3);
  for(const body of calls){
    assert.equal(body.model,sol.modelId);
    assert.equal(body.store,false);
    for(const key of ['reasoning_effort','reasoning','temperature','top_p']) assert.ok(!(key in body));
  }
});
test('OpenAI streaming delivers text before completion and maps interleaved argument chunks by output index', {timeout:15000}, async t => {
  const a = functionCall(1,'{"a":1}'), b = functionCall(2,'{"b":2}');
  let controller;
  const {post,monitor} = await fixture(t,async()=>new Response(new ReadableStream({start(c) { controller=c;
    for (const e of [started,textDelta]) c.enqueue(Buffer.from('data: '+JSON.stringify(e)+'\n\n'));
  }}),{headers:{'content-type':'text/event-stream'}}),[ai]);
  const res = await post({...ask,stream:true,tools:[tool]});
  assert.equal(res.status,200);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let received = '';
  while (!received.includes('早安')) {
    const next = await reader.read();
    assert.equal(next.done,false);
    received+=next.value;
  }
  const chunk=(output_index,delta)=>({type:'response.function_call_arguments.delta',output_index,delta});
  for (const e of [
    {type:'response.output_text.done',output_index:0,content_index:0,text:'早安'},
    {type:'response.output_item.added',output_index:1,item:{...a,arguments:''}},
    {type:'response.output_item.added',output_index:2,item:{...b,arguments:''}},
    chunk(1,'{"a":'),chunk(2,'{"b":'),chunk(2,'2}'),chunk(1,'1}'),
    done([outputText('早安'),a,b])
  ]) controller.enqueue(Buffer.from('data: '+JSON.stringify(e)+'\r\n\r\n'));
  controller.close();
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    received += part.value;
  }
  const frames = received.split('\n').filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5)));
  assert.equal(frames[0].type,'message_start');
  assert.equal(frames.at(-1).type,'message_stop');
  assert.equal(frames.at(-2).delta.stop_reason,'tool_use');
  assert.deepEqual(frames.at(-2).usage,base.usage);
  const blocks = frames.filter(e=>e.type==='content_block_start');
  assert.deepEqual(blocks.map(b=>b.content_block.id),[undefined,'call_1','call_2']);
  assert.deepEqual(frames.filter(e=>e.type==='content_block_stop').map(e=>e.index),[0,1,2]);
  for(const [index,expected] of [[0,'早安'],[1,a.arguments],[2,b.arguments]]) {
    const deltas = frames.filter(e=>e.type==='content_block_delta' && e.index===index);
    assert.equal(deltas.map(e=>e.delta.text ?? e.delta.partial_json).join(''),expected);
  }
  await monitor.drain();
  assert.equal(monitor.snapshot().rows[0].output,8);
});

test('OpenAI incomplete, failed, malformed and disconnected SSE streams cannot execute a partial tool', async t => {
  const added = {type:'response.output_item.added',output_index:1,item:functionCall(1,'')};
  const pieces = [started,textDelta,added,{type:'response.function_call_arguments.delta',output_index:1,delta:'{'}];
  const cases = [
    [...pieces,{type:'response.incomplete',response:{...base,status:'incomplete',incomplete_details:{reason:'max_output_tokens'},
      output:[outputText('早安'),functionCall(1,'{')]}}],
    [...pieces,{type:'response.failed',response:{error:{message:'sensitive'}}}],
    [...pieces,done([outputText('早安'),functionCall(1,'bad json')])],
    [...pieces,{type:'error',message:'sensitive'}],
    pieces
  ];
  const {post} = await fixture(t,async()=>streamResponse(cases.shift(),3),[ai]);
  for(let i=0;i<5;i++){
    const frames=await readEvents(await post({...ask,stream:true,tools:[tool]}));
    assert.equal(frames.at(-1).type,i===0?'message_stop':'error');
    if(!i) assert.equal(frames.at(-2).delta.stop_reason,'max_tokens');
    assert.doesNotMatch(JSON.stringify(frames),/sensitive|tool_use/);
  }
});

for (const route of [ai,deep]) {
  test(route.provider+' supports a full client tool round trip and rejects unavailable tools',async t=>{
    const requests=[];
    const aiRoute=route===ai;
    const {post}=await fixture(t,async (url,opts)=>{
      requests.push(JSON.parse(opts.body));
      if (requests.length===2) return Response.json(aiRoute ? {...base,output:[outputText('done')]} :
        {type:'message',model:deep.modelId,role:'assistant',content:[{type:'text',text:'done'}],stop_reason:'end_turn'});
      const call={type:'tool_use',name:'greet',id:'call_1',input:{n:1}};
      if (requests.at(-1).stream) return streamResponse(aiRoute ?
        [started,done([functionCall(1,'{"n":1}')])] : [events[0],
          {...events[1],content_block:{...call,input:{}}},
          {...events[2],delta:{type:'input_json_delta',partial_json:'{"n":1}'}},
          events[3],{...events[4],delta:{stop_reason:'tool_use'}},events[5]]);
      return Response.json(aiRoute ? {...base,output:[functionCall(1,'{"n":1}')]} :
        {type:'message',model:deep.modelId,role:'assistant',content:[call],stop_reason:'tool_use'});
    },[route]);
    const input={...ask,model:route.alias,tools:[tool]};
    const first=await readEvents(await post({...input,stream:true}));
    assert.equal(first.at(-2).delta.stop_reason,'tool_use');
    const call=first[1].content_block;
    assert.equal(call.name,'greet');
    call.input=JSON.parse(first[2].delta.partial_json);
    const history=[...input.messages,{role:'assistant',content:[call]},
      {role:'user',content:[{type:'tool_result',tool_use_id:call.id,content:'client result'}]}];
    const second=await (await post({...input,messages:history})).json();
    assert.equal(second.content[0].text,'done');
    if (aiRoute) assert.deepEqual(requests[1].input.at(-1),{type:'function_call_output',call_id:call.id,output:'client result'});
    else assert.deepEqual(requests[1].messages,history);
    const hidden={...input,tools:[{...tool,defer_loading:true}]};
    assert.equal((await post(hidden)).status,502);
    const blocked=await readEvents(await post({...hidden,stream:true}));
    assert.equal(blocked.at(-1).type,'error');
    assert.ok(!blocked.some(event=>event.content_block?.type==='tool_use'));
    assert.equal(requests.length,4);
  });

  test(route.provider+' preserves HTTP failures without retry, body leakage or account crossover',async t=>{
    let attempts=0;
    const queue = [401,403,429,500,503,0];
    const {post,get,monitor}=await fixture(t,async (url,opts)=>{
      attempts++;
      const status=queue.shift();
      if (!status) throw Error('private network detail');
      return new Response('private provider detail',{status,headers:{'retry-after':'8'}});
    },[route]);
    for(const status of [...queue]){
      const res = await post({...ask,model:route.alias,stream:true});
      assert.equal(res.status,status || 502);
      assert.equal((await res.json()).type,'error');
    }
    await monitor.drain();
    const data = await get('/dashboard/data');
    assert.equal(data.rows.length,6);
    assert.doesNotMatch(JSON.stringify(data),/private|sk-test/);
    assert.equal(attempts,6);
  });

  test(route.provider+' cancels the upstream on a downstream disconnect', {timeout:10000},async t=>{
    let cancelled;
    const aborted = new Promise(resolve=>{cancelled=resolve});
    let attempts=0;
    const {post} = await fixture(t,async (url,opts)=>{
      attempts++;
      return new Response(new ReadableStream({start(c) {
        c.enqueue(Buffer.from('data: '+JSON.stringify(route===ai?started:events[0])+'\n\n'));
        opts.signal.addEventListener('abort',()=>{cancelled();c.error(Error('aborted'))},{once:true});
      }}),{headers:{'content-type':'text/event-stream'}});
    },[route]);
    const res=await post({...ask,model:route.alias,stream:true});
    const reader=res.body.getReader();
    assert.equal((await reader.read()).done,false);
    await reader.cancel();
    await aborted;
    assert.equal(attempts,1);
  });
}
