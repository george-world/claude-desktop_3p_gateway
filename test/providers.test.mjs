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
