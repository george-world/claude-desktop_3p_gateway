import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { alias, bind, desktopItems, entries, initializeRoutes, loadRoutes, resolveRoute, saveRoutes } from '../src/routes.mjs';
import { credentials, childEnvironment, pairCode } from '../src/credentials.mjs';

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), 'gateway setup '));
  t.after(() => rm(path, {recursive:true, force:true}));
  return pathToFileURL(path + sep);
}

test('explicit setup copies the old menu once, preserves order and never overwrites new bindings', async t => {
  const dir = await folder(t);
  const original = '["vendor/free:free","openai/gpt-4.1-mini"]\n';
  const legacy = new URL('models.local.json',dir);
  await writeFile(legacy, original);
  assert.deepEqual((await loadRoutes(dir)).ids, JSON.parse(original));
  assert.equal(await initializeRoutes(dir),true);
  const menu = await loadRoutes(dir);
  assert.deepEqual(menu.routes, JSON.parse(original).map(id=>bind('openrouter',id)));
  const extra = bind('openai','gpt-4.1-mini');
  const additions = [extra,bind('openai','gpt-6.2-sol'),bind('deepseek','deepseek-v9-pro')];
  await saveRoutes(menu, [...menu.routes, ...additions]);
  assert.equal(await initializeRoutes(dir),false);
  assert.deepEqual((await loadRoutes(dir)).routes.slice(-3),additions);
  assert.equal(await readFile(legacy,'utf8'),original);
  assert.deepEqual(JSON.parse(await readFile(menu.file)), {version:1,routes:menu.routes});
});

test('shared Desktop definitions survive migration and restart without route collisions',async t=>{
  const dir=await folder(t);
  const route=bind('openrouter','vendor/paid');
  const profiles={[alias]:['claude-opus-4-6'],[route.alias]:['claude-opus-4-6','claude-haiku-4-5']};
  await saveRoutes(await loadRoutes(dir),[route],1,profiles);
  for(const migrate of [false,true]){
    if(migrate)await initializeRoutes(dir);
    const picker=await loadRoutes(dir);
    const rows=desktopItems(entries(picker),picker);
    assert.deepEqual(picker.profiles,profiles);
    assert.deepEqual(rows.map(r=>r.definition),['claude-opus-4-6','claude-opus-4-6']);
    assert.notEqual(rows[0].alias,rows[1].alias);
    assert.deepEqual(rows.map(r=>resolveRoute(entries(picker),r.alias,picker.profiles).modelId),
      [route.modelId,'openrouter/free']);
    assert.equal(resolveRoute(entries(picker),route.alias.replace('sonnet-4-5','haiku-4-5'),picker.profiles).modelId,route.modelId);
  }
  const {file}=await loadRoutes(dir);
  for(const invalid of [{unknown:['claude-opus-4-6']},{[alias]:[]},{[alias]:['nonexistent']},{[alias]:[...profiles[alias],...profiles[alias]]}]){
    await writeFile(file,JSON.stringify({version:1,routes:[route],profiles:invalid}));
    assert.equal((await loadRoutes(dir)).error,'invalidRoutes');
  }
});

test('reasoning preferences stay bound to the provider across restart, migration and ordering',async t=>{
  const dir=await folder(t);
  const router=bind('openrouter','example/model');
  const sol=bind('openai','gpt-6.2-sol');
  await saveRoutes(await loadRoutes(dir),[router],0,undefined,{[alias]:'low',[router.alias]:'desktop'});
  const read=async()=>{
    const p=await loadRoutes(dir);
    return desktopItems(entries(p),p).map(r=>[r.modelId,r.effort]);
  };
  const initial=[['openrouter/free','low'],[router.modelId,'desktop']];
  assert.deepEqual(await read(),initial);
  await initializeRoutes(dir);
  assert.deepEqual(await read(),initial);
  const picker=await loadRoutes(dir);
  await saveRoutes(picker,[sol,router],2,undefined,{...picker.efforts,[sol.alias]:'medium'});
  assert.deepEqual(await read(),[[sol.modelId,'medium'],initial[1],initial[0]]);
  for(const efforts of [{[sol.alias]:'none'},{[alias]:'unknown'},{missing:'low'},null,[]]){
    await writeFile(picker.file,JSON.stringify({version:1,routes:picker.routes,efforts}));
    assert.equal((await loadRoutes(dir)).error,'invalidRoutes');
  }
});

test('default and free position survive restart, migration and restoration of Free',async t=>{
  const dir=await folder(t);
  const routes=[bind('openrouter','vendor/paid'),bind('openrouter','vendor/second')];
  await saveRoutes(await loadRoutes(dir),routes,2);
  const check=async()=>{
    const saved=await loadRoutes(dir);
    assert.equal(saved.freeIndex,2);
    assert.equal(saved.defaultAlias,routes[0].alias);
    return saved;
  };
  await check();
  await initializeRoutes(dir);
  const saved=await check();
  await saveRoutes(saved,routes,0);
  const reset=await loadRoutes(dir);
  assert.equal(reset.freeIndex,undefined);
  assert.equal(reset.defaultAlias,undefined);
  for(const layout of [{freeIndex:1},{freeIndex:3,defaultAlias:routes[0].alias},{freeIndex:1,defaultAlias:routes[1].alias}]){
    await writeFile(saved.file,JSON.stringify({version:1,routes,...layout}));
    assert.equal((await loadRoutes(dir)).error,'invalidRoutes');
  }
});

test('unknown schema, rebinding, duplicate aliases and torn JSON lock an initialized menu', async t => {
  const dir = await folder(t);
  const route = bind('deepseek','deepseek-flash');
  for (const raw of ['{', '[]', '{"version":2,"routes":[]}', ...[
    [route,route], [{...route,alias:'openrouter-free/claude-sonnet-4-5'}],
    [{...route,modelId:'deepseek-v4-pro'}], [{...route,provider:'invalid'}]
  ].map(routes=>JSON.stringify({version:1,routes}))]) {
    await writeFile(new URL('routes.local.json',dir),raw);
    const menu = await loadRoutes(dir);
    assert.equal(menu.error,'invalidRoutes');
    assert.deepEqual(menu.routes,[]);
    await assert.rejects(initializeRoutes(dir));
  }
});

test('corrupt legacy files fail without exposing their contents or creating a migration marker',async t=>{
  const dir=await folder(t);
  for (const raw of ['sk-private-text', '["duplicate/model","duplicate/model"]']) {
    await writeFile(new URL('models.local.json',dir),raw);
    await assert.rejects(initializeRoutes(dir), error=>/Invalid local model list/.test(error.message));
    await assert.rejects(readFile(new URL('routes.local.json',dir)), {code:'ENOENT'});
  }
});

const token = 'test-local-token-for-desktop-'.repeat(2);
const env = {CLAUDE_GATEWAY_TOKEN:token, OPENROUTER_API_KEY:'sk-or-test', DEEPSEEK_API_KEY:'private-test', PATH:'keep'};
test('gateway credentials are scoped by mode, never implicitly activate paid providers', () => {
  const legacy = credentials({ids:[]}, {OPENAI_API_KEY:'other-app'});
  assert.equal(legacy.authorize('Bearer sk-or-legacy'),true);
  assert.equal(legacy.authorization('openrouter','Bearer sk-or-legacy'),'Bearer sk-or-legacy');
  assert.equal(legacy.authorization('openai','Bearer sk-or-legacy'),undefined);
  const active = credentials({routes:[]},env);
  assert.equal(active.authorize('Bearer sk-or-test'),false);
  assert.equal(active.authorize('Bearer '+token),true);
  assert.equal(active.authorization('openrouter'),'Bearer sk-or-test');
  assert.equal(active.authorization('deepseek'),'Bearer private-test');
  assert.equal(active.authorization('openai'),undefined);
  for (const [menu, vars] of [[{ids:[]},env],[{routes:[]},{}],[{routes:[],error:'invalidRoutes'},env],
    [{routes:[]},{...env,OPENAI_API_KEY:token}],[{routes:[]},{...env,DEEPSEEK_API_KEY:'a\r\nb'}],
    [{routes:[]},{...env,OPENAI_API_KEY:env.DEEPSEEK_API_KEY}]]) {
    const locked = credentials(menu,vars);
    assert.ok(locked.error);
    assert.equal(locked.authorize('Bearer '+token),false);
    assert.equal(locked.authorize('Bearer sk-or-test'),false);
    assert.equal(locked.authorization('deepseek'),undefined);
  }
  assert.deepEqual(childEnvironment({...env,openai_api_key:'remove'}),{PATH:'keep'});
});

test('one-use dashboard pairing expires, limits attempts and is scoped to a single process', () => {
  const access = credentials({routes:[]},env);
  const now = 1234567890;
  const code = pairCode(token,access.challenge(),now);
  assert.ok(!access.pair(code,now+121000));
  const session = access.pair(code,now);
  assert.ok(session);
  assert.ok(!access.pair(code,now));
  assert.equal(access.manages(session,now),true);
  assert.equal(access.manages(session,now+1800001),false);
  assert.equal(credentials({routes:[]},env).manages(session,now),false);
  const next = pairCode(token,access.challenge(),now);
  for (let i=0;i<6;i++) assert.ok(!access.pair('invalid',now));
  assert.ok(!access.pair(next,now));
  assert.ok(access.pair(pairCode(token,access.challenge(),now+61000),now+61000));
});
