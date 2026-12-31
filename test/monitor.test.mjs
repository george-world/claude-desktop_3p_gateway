import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor, resetAt } from '../src/monitor.mjs';
import { classify429 } from '../src/request-log.mjs';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { connect } from 'node:net';
import { alias, bridge, listenOnce, loadPicker } from '../src/free-bridge.mjs';

const quotaReply = used => Response.json({data:{free_model_daily_requests:{limit:10,used}}});

// Resolve in reverse order to reproduce stale results without timing assumptions.
test('free gate uses the latest quota even when an older read finishes last', async t => {
  const monitor = await createMonitor(await folder(t));
  const slow = Promise.withResolvers();
  const first = monitor.refresh('mock', () => slow.promise);
  // Start waiting before the second lookup wins, as a concurrent free request would.
  const gate = monitor.freeReset('mock');
  await monitor.refresh('mock', async () => quotaReply(10));
  slow.resolve(quotaReply(8));
  await first;
  assert.equal(await gate, resetAt(monitor.snapshot().quota.at));
  await monitor.drain();
});

// Reopen the log from disk. The live in-memory list alone would hide a merged line.
test('a partial last line cannot swallow the next request after restart', async t => {
  const dir = await folder(t);
  const file = join(dir,'requests.jsonl');
  await writeFile(file,'{"broken":');
  const monitor = await createMonitor(dir);
  await monitor.finish({requestId:'new',time:new Date().toISOString(),outcome:'ok'});
  const restored = await createMonitor(dir);
  assert.equal(restored.snapshot().rows.length,1);
  assert.equal(restored.snapshot().bytes,(await stat(file)).size);
});

// A burst needs one trailing read to include completions after the first read began.
test('quota refresh batches free completions and reuses recent paid snapshots', async t => {
  const monitor = await createMonitor(await folder(t));
  const slow = Promise.withResolvers();
  let calls = 0;
  const send = async () => ++calls === 1 ? slow.promise : quotaReply(10);
  // Hold the first read open until every completion has joined the same burst.
  const burst = Array.from({length:8}, () => monitor.afterRequest('mock',send,true));
  const gate = monitor.freeReset('mock',send);
  slow.resolve(quotaReply(2));
  await Promise.all(burst);
  assert.equal(await gate,resetAt(monitor.snapshot().quota.at));
  assert.equal(calls,2);
  await monitor.afterRequest('mock',send,false);
  assert.equal(calls,2);
  await monitor.afterRequest('other',send,false);
  assert.equal(calls,3);
  await monitor.drain();
});

// Isolate file rotation and quota snapshots from the running gateway.
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gateway-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('paid snapshot reuse expires after 30 seconds or at UTC midnight', async t => {
  // Start 40 seconds before midnight so time-to-live and day rollover can be
  // tested independently without sleeping.
  const start=Date.parse('2026-12-26T23:59:20Z');
  t.mock.timers.enable({apis:['Date'],now:start});
  const monitor=await createMonitor(await folder(t));
  let calls=0;
  const paid=()=>monitor.afterRequest('mock',async()=>quotaReply(++calls),false);
  await paid();
  t.mock.timers.tick(29999);
  await paid();
  assert.equal(calls,1);
  t.mock.timers.tick(1);
  await paid();
  assert.equal(calls,2);
  t.mock.timers.tick(10000);
  await paid();
  assert.equal(calls,3);
  await monitor.drain();
});

test('missing newline counts toward rotation without prepending a blank line to the new file', async t=>{
  const dir=await folder(t);
  const file=join(dir,'requests.jsonl');
  const row={requestId:'one',time:new Date().toISOString()};
  const next={...row,requestId:'two'};
  const raw=JSON.stringify(row);
  // Exactly enough space for a record, but no room for the missing separator.
  const limit=Buffer.byteLength(raw)*2+1;
  await writeFile(file,raw);
  const monitor=await createMonitor(dir,limit);
  await monitor.finish(next);
  assert.equal(await readFile(file,'utf8'),JSON.stringify(next)+'\n');
  assert.equal(await readFile(join(dir,'previous.jsonl'),'utf8'),raw);
  assert.equal((await createMonitor(dir,limit)).snapshot().rows.length,2);
});

// A real listener exercises the same shutdown ordering as the dashboard.
test('restart cancels an unfinished generation lookup and preserves the completed row', {timeout:5000}, async t => {
  const dir = await folder(t);
  const monitor = await createMonitor(dir);
  // The lookup signals when it starts and only settles on cancellation. This makes
  // a restart that accidentally waits for normal completion fail by timeout.
  const lookup = Promise.withResolvers();
  const server = bridge(async (url,options) => {
    if (url.endsWith('/key')) return quotaReply(1);
    if (url.endsWith('/messages')) return Response.json({id:'gen-slow'});
    lookup.resolve(options.signal);
    return new Promise((_,reject) => options.signal.addEventListener('abort',()=>reject(options.signal.reason)));
  },null,monitor);
  t.after(()=>server.close());
  await listenOnce(server,0);
  const origin='http://127.0.0.1:'+server.address().port;
  const response=await fetch(origin+'/v1/messages',{method:'POST',
    headers:{authorization:'Bearer sk-or-mock'},body:JSON.stringify({model:alias,messages:[]})});
  await response.text();
  const signal=await lookup.promise;
  const state=await (await fetch(origin+'/dashboard/data')).json();
  assert.equal(state.rows[0].outcome,'ok');
  assert.equal(signal.aborted,false);
  const restarted=once(server,'restart');
  const result=await fetch(origin+'/dashboard/service',{method:'POST',
    headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({action:'restart',instance:state.service.instance,confirmed:true})});
  assert.equal(result.status,202);
  await restarted;
  assert.equal(signal.aborted,true);
  // Check what the replacement process can restore after the restart event.
  const rows=(await createMonitor(dir)).snapshot().rows;
  assert.equal(rows.length,1);
  assert.equal(rows[0].model,'unknown');
  assert.equal(rows[0].outcome,'ok');
});

test('failed menu replacement removes staging files and preserves the revision', async t=>{
  const dir=await folder(t);
  const file=pathToFileURL(join(dir,'models.local.json'));
  // A directory at the target path forces rename to fail even on privileged CI runners.
  await mkdir(file);
  const server=bridge(fetch,null,await createMonitor(dir),{file,ids:[]});
  t.after(()=>server.close());
  await listenOnce(server,0);
  const origin='http://127.0.0.1:'+server.address().port;
  const menu=async()=> (await (await fetch(origin+'/dashboard/data')).json()).menu;
  // A failed rename must preserve both IDs and the revision seen by other tabs.
  const initial=await menu();
  const result=await fetch(origin+'/dashboard/model',{method:'POST',
    headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({model:'vendor/test',action:'add',confirmed:true,revision:initial.revision})});
  assert.equal(result.status,500);
  assert.deepEqual(await menu(),initial);
  assert.deepEqual(await readdir(dir),['models.local.json']);
});

// Provider attribution takes precedence even if the provider mentions a daily limit.
test('429 classification needs explicit evidence and never labels paid requests as free exhaustion',()=>{
  assert.equal(classify429({error:{message:'Rate limit exceeded: free-models-per-day'}},true),'daily');
  assert.equal(classify429({error:{message:'Daily limit reached'}},false),'unknown');
  assert.equal(classify429({error:{message:'20 requests per minute'}},true),'minute');
  assert.equal(classify429({error:{message:'free-models-per-min'}},true),'minute');
  assert.equal(classify429({error:{metadata:{provider_name:'vendor'}}},false),'provider');
  assert.equal(classify429({error:{message:'Rate limit exceeded'}},true),'unknown');
});

// Use two dummy credentials to separate per-key enforcement from the single
// dashboard snapshot. Count inference calls separately from quota checks.
test('zero free quota blocks only free routes for the same credential and never retries a paid 429',async t=>{
  const dir=await folder(t),monitor=await createMonitor(dir);
  const calls=[];
  const payload={error:{message:'Rate limit exceeded',metadata:{raw:'sensitive-details'}}};
  const send=async(url,options)=>{
    const other=options.headers.authorization.endsWith('other');
    if(url.endsWith('/key'))return Response.json({data:{free_model_daily_requests:{limit:50,used:other?1:51}}});
    const {model}=JSON.parse(options.body);
    calls.push(model);
    if(other||model==='vendor/paid')return Response.json({model:'vendor/actual'});
    if(model==='vendor/limited')return Response.json({error:{message:'Rate limited upstream'}},{status:429});
    return Response.json(payload,{status:429,headers:{'Retry-After':'42'}});
  };
  const server=bridge(send,null,monitor,{ids:['vendor/test:free','vendor/paid','vendor/limited']});
  await listenOnce(server,0);
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const [free,variant,paid,limited]=(await (await fetch(base+'/v1/models')).json()).data;
  const post=async (model,key='mock')=>{
    const response=await fetch(base+'/v1/messages',{method:'POST',headers:{authorization:'Bearer sk-or-'+key},
      body:JSON.stringify({model:model.id,messages:[]})});
    return {status:response.status,body:await response.json(),retry:response.headers.get('retry-after')};
  };
  assert.deepEqual(await post(free),{status:429,body:payload,retry:'42'});
  for(const model of [free,variant]){
    const result=await post(model);
    assert.equal(result.status,429);
    assert.equal(result.body.error.type,'rate_limit_error');
    assert.ok(Number(result.retry)>0&&Number(result.retry)<=86400);
  }
  assert.equal((await post(paid)).status,200);
  assert.equal((await post(limited)).status,429);
  assert.equal((await post(free,'other')).status,200);
  assert.equal((await post(free)).status,429);
  assert.deepEqual(calls,['openrouter/free','vendor/paid','vendor/limited','openrouter/free']);
  for(let i=0;i<100 && monitor.snapshot().rows.filter(r=>r.local).length<3;i++)await new Promise(r=>setTimeout(r,10));
  const rows=monitor.snapshot().rows;
  assert.equal(rows.filter(r=>r.local&&r.model==='not-sent'&&r.rateLimit==='daily').length,3);
  assert.equal(rows.find(r=>r.route==='vendor/limited').rateLimit,'provider');
  assert.ok(rows.some(r=>!r.local&&r.rateLimit==='daily'));
  for(const file of ['requests.jsonl','free-quota.json']){
    assert.doesNotMatch(await readFile(join(dir,file),'utf8'),/sk-or-|sensitive-details/);
  }
});

test('free gate expires at UTC midnight, revalidates after restart and fails open on unavailable quota',async t=>{
  const dir=await folder(t);
  const start=Date.parse('2026-12-26T23:50:00Z'),midnight=Date.parse('2026-12-27T00:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:start});
  const monitor=await createMonitor(dir);
  const empty=async()=>Response.json({data:{free_model_daily_requests:{limit:50,used:50}}});
  const unavailable=async()=>Response.json({data:{}});
  await monitor.refresh('key',empty);
  assert.equal(await monitor.freeReset('key',empty),midnight);
  assert.equal(resetAt(start),midnight);
  await monitor.finish({time:new Date().toISOString(),outcome:'error'});
  // Reconstruct state using the same directory and a fresh in-memory cache.
  const restored=await createMonitor(dir);
  assert.equal(restored.snapshot().quota.remaining,0);
  assert.equal(await restored.freeReset('new-key',unavailable),null);
  t.mock.timers.tick(300001);
  assert.equal(await monitor.freeReset('key',unavailable),null);
  await monitor.refresh('key',empty);
  t.mock.timers.setTime(midnight);
  assert.equal(await monitor.freeReset('key',empty),null);
});

for (const action of ['stop','restart']) test('dashboard controls only the current idle gateway: '+action, async t => {
  // Hold the upstream response open while checking that service controls reject
  // shutdown during inference, then release it to exercise the idle path.
  const started=Promise.withResolvers(), release=Promise.withResolvers();
  const server=bridge(async () => {
    started.resolve();
    await release.promise;
    return Response.json({}, {status:502});
  },null,await createMonitor(await folder(t)));
  t.after(()=>{release.resolve();server.close()});
  await listenOnce(server,0);
  const origin='http://127.0.0.1:'+server.address().port;
  const {service}=await (await fetch(origin+'/dashboard/data')).json();
  assert.equal(service.pid,process.pid);
  assert.ok(service.startedAt<=Date.now());
  const control=(changes={},headers={})=>fetch(origin+'/dashboard/service',{
    method:'POST',headers:{origin,'content-type':'application/json',...headers},
    body:JSON.stringify({action,confirmed:true,instance:service.instance,...changes})
  });
  assert.equal((await control({},{origin:'https://example.org'})).status,403);
  assert.equal((await control({},{'content-type':'text/plain'})).status,403);
  assert.equal((await control({confirmed:false})).status,400);
  assert.equal((await control({action:'other'})).status,400);
  assert.equal((await control({instance:'stale'})).status,409);
  const request=fetch(origin+'/v1/messages',{method:'POST',headers:{authorization:'Bearer sk-or-mock'},
    body:JSON.stringify({model:alias,messages:[]})});
  await started.promise;
  assert.equal((await control()).status,409);
  release.resolve();
  await (await request).text();
  let restarted=false;
  server.once('restart',()=>{restarted=true});
  // An idle browser preconnection must not block stop or restart.
  const idle=connect(server.address().port,'127.0.0.1');
  t.after(()=>idle.destroy());
  await once(idle,'connect');
  // Linux can reset a deliberately unfinished HTTP connection when the
  // listener destroys it with unread bytes. Only this idle socket may reset.
  const idleClosed=new Promise((resolve,reject)=>{
    idle.once('close',resolve);
    idle.on('error',error=>{if(error.code!=='ECONNRESET')reject(error)});
  });
  idle.write('GET /dashboard HTTP/1.1\r\n');
  idle.resume();
  // Subscribe before sending the command. A fast close can precede receipt of the body.
  const closed=once(server,'close');
  let result;
  for(let i=0;i<100;i++){
    result=await control();
    if(result.status!==409)break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(result.status,202);
  assert.deepEqual(await result.json(),{action});
  let timedOut=false;
  const deadline=setTimeout(()=>{timedOut=true;idle.destroy()},2000);
  await Promise.all([closed,idleClosed]);
  clearTimeout(deadline);
  assert.equal(timedOut,false,'gateway waited for the client to disconnect');
  assert.equal(server.listening,false);
  assert.equal(restarted,action==='restart');
});

// Use the ephemeral listener port to detect accidental use of the default address.
test('sync uses the actual listener, rejects foreign origins and refreshes cached dashboard data',async t=>{
  const calls=[];
  const server=bridge(fetch,null,await createMonitor(await folder(t)),{ids:[]},async port=>{
    calls.push(port);
    return calls.length===1?{status:'pending',port:6868}:{status:'updated',port};
  });
  t.after(()=>server.close());
  await listenOnce(server,0);
  server.emit('gatewayReady');
  const port=server.address().port,base='http://127.0.0.1:'+port;
  const res=await fetch(base+'/dashboard/data');
  const {service}=await res.json();
  assert.equal(service.desktop.status,'pending');
  const sync=origin=>fetch(base+'/dashboard/service',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({action:'sync',instance:service.instance,confirmed:true,port:1234})});
  assert.equal((await sync('https://example.org')).status,403);
  assert.deepEqual(await (await sync(base)).json(),{status:'updated',port});
  assert.deepEqual(calls,[port,port]);
  const updated=await fetch(base+'/dashboard/data',{headers:{'if-none-match':res.headers.get('etag')}});
  assert.equal((await updated.json()).service.desktop.status,'updated');
  assert.equal((await (await fetch(base+'/dashboard/config')).json()).inferenceGatewayBaseUrl,base);
});

// The browser can request a picker. Only its native result may select a path.
test('directory actions require local confirmation and never forward browser paths',async t=>{
  const calls=[];
  const server=bridge(fetch,null,await createMonitor(await folder(t)),{ids:[]},async (...args)=>{
    calls.push(args);
    if(args[1]==='choose')return {notice:'cancelled'};
    return {mode:'auto',status:'missing'};
  });
  t.after(()=>server.close());
  await listenOnce(server,0);
  const port=server.address().port,base='http://127.0.0.1:'+port;
  const {service}=await (await fetch(base+'/dashboard/data')).json();
  const request=(action,origin=base,confirmed=true)=>fetch(base+'/dashboard/service',{
    method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({action,instance:service.instance,confirmed,library:'untrusted'})
  });
  assert.equal((await request('choose','https://example.org')).status,403);
  assert.equal((await request('auto',base,false)).status,400);
  assert.deepEqual(await (await request('auto')).json(),{mode:'auto',status:'missing'});
  assert.deepEqual(await (await request('choose')).json(),{notice:'cancelled'});
  assert.deepEqual(calls,[[port,'auto','en'],[port,'choose','en']]);
  assert.equal((await (await fetch(base+'/dashboard/data')).json()).service.desktop.status,'missing');
});

test('serial rotation bounds history and restores the newest requests', async t => {
  const dir = await folder(t);
  // Use a tiny per-file budget to exercise rotation with only a few concurrent writes.
  const monitor = await createMonitor(dir, 220);
  await Promise.all(Array.from({length: 6}, (_, i) => monitor.finish({
    time: new Date(i * 1000).toISOString(), requestId: String(i), model: 'vendor/model', outcome: 'ok'
  })));
  const files = await readdir(dir);
  assert.equal(files.length, 2);
  for (const file of files) assert.ok((await stat(join(dir,file))).size <= 220);
  const restored = (await createMonitor(dir, 220)).snapshot();
  assert.deepEqual(restored, monitor.snapshot());
  assert.equal(restored.rows[0].time, new Date(5000).toISOString());
  assert.equal(restored.rows[0].effort,undefined);
  assert.ok(restored.rows.length < 6);
});

test('dashboard handles delayed quota and never returns other key fields', async t => {
  const monitor = await createMonitor(await folder(t));
  // The extra label acts as a sentinel for accidental exposure of the full key response.
  const send = async () => Response.json({data: {label:'never-display',free_model_daily_requests:{used:3,limit:50}}});
  await monitor.refresh('mock', send);
  assert.equal(monitor.snapshot().quota.remaining, 47);
  assert.ok(!JSON.stringify(monitor.snapshot()).includes('never-display'));
  await monitor.refresh('mock', async () => Response.json({data:{}}));
  assert.ok(monitor.snapshot().quotaError);
  assert.equal(monitor.snapshot().quota.remaining, 47);
});

// Capture successful and failed lookups to catch fallback catalog requests as well.
test('manual prices fetch only a saved model without credentials, cache or catalog fallback', async t => {
  const calls=[];
  const picker={ids:[]};
  const server=bridge(async (url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/offline'))return new Response(null,{status:503});
    if(url.endsWith('/invalid'))return Response.json({data:{id:'vendor/invalid',pricing:{prompt:null}}});
    if(url.endsWith('/wrong'))return Response.json({data:{id:'vendor/other',pricing:{prompt:1,completion:1}}});
    return Response.json({data:{id:'vendor/model:free',pricing:{prompt:'0',completion:'0'},extra:'private'}});
  },null,await createMonitor(await folder(t)),picker);
  t.after(()=>server.close());
  await listenOnce(server,0);
  const base='http://127.0.0.1:'+server.address().port+'/dashboard/';
  const price=id=>fetch(base+'price?model='+encodeURIComponent(id));
  for(const id of ['openrouter/free','vendor/other','vendor/model:free',''])assert.equal((await price(id)).status,400);
  assert.equal((await fetch(base+'models?refresh=1')).status,400);
  assert.equal(calls.length,0);
  picker.ids=['vendor/model:free','vendor/offline','vendor/invalid','vendor/wrong'];
  for(const id of picker.ids.slice(1))assert.equal((await price(id)).status,502);
  for(let n=0;n<2;n++){
    const res=await price(picker.ids[0]);
    assert.equal(res.status,200);
    const {at,...quote}=await res.json();
    assert.ok(at>0);
    assert.deepEqual(quote,{id:picker.ids[0],input:'0',output:'0'});
  }
  assert.deepEqual(calls.map(c=>c.url),[...picker.ids.slice(1),picker.ids[0],picker.ids[0]].map(id=>'https://openrouter.ai/api/v1/model/'+id));
  for(const {options} of calls){
    assert.equal(options.cache,'no-store');
    assert.equal(options.headers,undefined);
    assert.equal(options.redirect,'error');
  }
});

test('Desktop menu starts free and routes only explicitly added aliases per request', async t => {
  const dir = await folder(t);
  const file = pathToFileURL(join(dir,'models.local.json'));
  const calls = [];
  let reads = 0;
  const send = async (url, options) => {
    if (url.endsWith('/models')) {
      reads++;
      assert.equal(options.headers,undefined);
      return Response.json({data:[{id:'vendor/test',pricing:{prompt:'0.000001',completion:'0.000002'}},
        {id:'openrouter/auto'},{id:'image/only',architecture:{output_modalities:['image']}}]});
    }
    if (url.endsWith('/key')) return Response.json({});
    if (url.includes('/generation?')) return Response.json({data:{total_cost:0.002}});
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) return new Response('',{status:429});
    return Response.json({id:'gen-123',model:'vendor/actual'});
  };
  const monitor = await createMonitor(dir);
  const server = bridge(send, null, monitor, await loadPicker(file));
  await listenOnce(server,0);
  t.after(()=>server.close());
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = async path => (await fetch(base+path)).json();
  const initial = (await get('/dashboard/data')).menu;
  assert.deepEqual(initial.ids,[]);
  await (await fetch(base+'/dashboard')).text();
  await get('/v1/models');
  assert.equal(reads,0);
  assert.deepEqual(await get('/dashboard/models'),[
    {id:'vendor/test',name:'vendor/test',input:'0.000001',output:'0.000002'}
  ]);
  await get('/dashboard/models');
  assert.equal(reads,1);
  const choose = (model, origin=base, confirmed=true, revision=initial.revision, action='add') =>
    fetch(base+'/dashboard/model',{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({model,confirmed,revision,action})});
  const message = async (model=alias) => {
    const res = await fetch(base+'/v1/messages',{method:'POST',headers:{authorization:'Bearer sk-or-mock'},
      body:JSON.stringify({model,messages:[],models:['vendor/other'],provider:{}})});
    await res.text();
    return res.status;
  };
  for (const origin of ['https://example.org','null','']) assert.equal((await choose('vendor/test',origin)).status,403);
  for (const invalid of ['openrouter/auto',alias,'bad','x/y,z','vendor/sk-or-mock',null])
    assert.equal((await choose(invalid)).status,400);
  assert.equal((await choose('vendor/test',base,false)).status,400);
  // A menu update invalidates the dashboard ETag even without a new history row.
  const tag = (await fetch(base+'/dashboard/data')).headers.get('etag');
  const added = await choose('vendor/test');
  assert.equal(added.status,200);
  assert.equal((await choose('vendor/stale')).status,409);
  assert.equal((await fetch(base+'/dashboard/data',{headers:{'if-none-match':tag}})).status,200);
  const config = await get('/dashboard/config');
  assert.equal(config.alwaysStartWithDefaultModel,true);
  assert.equal(config.inferenceGatewayApiKey,undefined);
  assert.ok(!Object.hasOwn(config,'inferenceModels'));
  const [first,second] = (await get('/v1/models')).data;
  assert.equal(first.id,alias);
  assert.match(second.display_name,/vendor\/test/);
  assert.deepEqual((await get('/v1/models')).data.map(m=>m.id),[alias,second.id]);
  assert.deepEqual((await loadPicker(file)).ids,['vendor/test']);
  assert.equal(await message('vendor/test'),400);
  assert.equal(await message(),429);
  assert.equal(await message(second.id),200);
  assert.equal(await message(),200);
  for(let i=0;i<100 && !monitor.snapshot().rows.some(r=>r.cost===0.002 && r.outcome==='ok');i++) await new Promise(r=>setTimeout(r,10));
  assert.ok(monitor.snapshot().rows.some(r=>r.cost===0.002 && r.model==='vendor/actual'));
  assert.equal((await choose('vendor/test',base,false,(await added.json()).revision,'remove')).status,200);
  assert.equal(await message(second.id),400);
  assert.equal(reads,1);
  assert.deepEqual((await loadPicker(file)).ids,[]);
  assert.deepEqual(calls,['openrouter/free','vendor/test','openrouter/free'].map(model=>({model,messages:[]})));
});

for (const stream of [true,false]) test('monitor timing, tokens and dashboard API, stream='+stream, async t => {
  const dir = await folder(t);
  const monitor = await createMonitor(dir);
  const message = {model:'vendor/test',usage:{input_tokens:25,cache_read_input_tokens:5,output_tokens:9}};
  const send = async url => {
    if (url.endsWith('/key')) return Response.json({data:{free_model_daily_requests:{used:1,limit:50,remaining:49}}});
    assert.equal(monitor.snapshot().rows[0].outcome, 'running');
    if (!stream) return Response.json(message);
    // Output counts are cumulative. The final event replaces the earlier count,
    // while the cached input tokens from message_start still contribute to input.
    const events = [{type:'message_start', message}, {type:'content_block_delta'},
      {type:'message_delta',usage:{output_tokens:12}}, {type:'message_delta',usage:{output_tokens:15}}];
    return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  };
  const server = bridge(send, null, monitor);
  await listenOnce(server,0);
  t.after(()=>server.close());
  const base = 'http://127.0.0.1:'+server.address().port;
  assert.match(await (await fetch(base+'/dashboard')).text(), /<section id="history">/);
  assert.equal((await fetch(base+'/dashboard/data',{headers:{origin:'https://example.org'}})).status,403);
  const result = await fetch(base+'/v1/messages',{method:'POST',headers:{authorization:'Bearer sk-or-mock'},
    body:JSON.stringify({model:alias,messages:[{content:'private-text'}],stream})});
  await result.text();
  for(let i=0; i<100 && !monitor.snapshot().bytes; i++) await new Promise(r=>setTimeout(r,10));
  const state = await (await fetch(base+'/dashboard/data')).json();
  const [row] = state.rows;
  // The fixture reports 25 direct input tokens plus 5 cache reads.
  assert.equal(row.input,30);
  assert.equal(row.output,stream?15:9);
  assert.equal(row.model,'vendor/test');
  assert.ok(row.duration>=0);
  assert.equal(Number.isFinite(row.first),stream);
  assert.equal(state.quota.remaining,49);
  assert.doesNotMatch(JSON.stringify(state), /sk-or-|private-text|requestId|generationId/);
  assert.doesNotMatch(await readFile(join(dir,'requests.jsonl'),'utf8'),/sk-or-|private-text/);
});
