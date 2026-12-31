import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { bridge, alias } from '../src/free-bridge.mjs';
import { createMonitor } from '../src/monitor.mjs';
import { credentials, pairCode } from '../src/credentials.mjs';
import { bind } from '../src/routes.mjs';

const token = 'desktop-test-1234567890-'.repeat(2);
const env = {CLAUDE_GATEWAY_TOKEN:token,OPENROUTER_API_KEY:'sk-or-unique',OPENAI_API_KEY:'sk-test-o',DEEPSEEK_API_KEY:'sk-test-d'};
const free = {model:alias,messages:[]};
async function fixture(t, send, routes = [], vars = env) {
  const dir = await mkdtemp(join(tmpdir(),'gateway-test-'));
  const monitor = await createMonitor(dir);
  const picker = {routes};
  const server = bridge(send,null,monitor,picker,null,credentials(picker,vars)).listen(0,'127.0.0.1');
  await once(server,'listening');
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
  return {get,post,manage,unlock,monitor};
}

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
  assert.equal((await get('/v1/models')).data[1].id,'openrouter-vendor/example/claude-sonnet-4-5');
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

test('paired DeepSeek catalog filters models, caches on demand and binds only explicit additions', async t => {
  const calls = [];
  const {get,manage,unlock,post} = await fixture(t, async (url,opts)=>{
    calls.push([url,opts.headers.authorization,opts.redirect]);
    return Response.json({data:[{id:'deepseek-flash'},{id:'other-model'},{id:'sk-test-key'}]});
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
    assert.deepEqual((await res.json()).models.map(m=>m.id),['deepseek-flash']);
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
    {tool_choice:{type:'tool',name:'wrong'},tools:[tool]}
  ]) assert.equal((await post({...prompt,...extra})).status,400,JSON.stringify(extra));
  assert.equal(calls,0);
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
  const bad = [events.slice(0,3),[events[0],{type:'error',error:{message:'private upstream'}}]];
  const {post,monitor} = await fixture(t,async()=>streamResponse(bad.shift()),[deep]);
  for (let i=0;i<2;i++) {
    const received = await readEvents(await post({...prompt,stream:true}));
    assert.equal(received.at(-1).type,'error');
    assert.doesNotMatch(JSON.stringify(received),/private upstream/);
  }
  await monitor.drain();
  assert.ok(monitor.snapshot().rows.every(row=>row.outcome==='error'));
});
