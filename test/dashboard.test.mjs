import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bridge, listenOnce } from '../src/free-bridge.mjs';
import { quotaClock, resolveLanguage, translate } from '../src/dashboard/i18n.js';
import { providerSummary, menuRows, requestGroup, requestSummary } from '../src/dashboard/providers.js';

test('Luna limit checks have a separate filter and never inflate success or latency statistics',()=>{
  const limited={provider:'openai',route:'gpt-6-luna',upstreamStatus:400,status:200,outcome:'ok',duration:1};
  const success={provider:'openai',status:200,outcome:'ok',duration:300};
  const rows=[success,limited,{...limited,route:'gpt-5.6-luna'},
    {...limited,status:400,outcome:'error'},{...limited,outcome:'interrupted'},
    {outcome:'rejected'},{outcome:'running'}];
  assert.deepEqual(rows.map(requestGroup),['ok','limited','limited','failed','failed','failed','running']);
  assert.equal(requestGroup({...limited,provider:'deepseek'}),'ok');
  assert.deepEqual(requestSummary(rows),{good:[success],limited:2,failed:3,running:1});
  assert.deepEqual(requestSummary([]),{good:[],limited:0,failed:0,running:0});
  assert.equal(providerSummary(rows).openai.unknown,3);
});

test('dashboard separates providers, missing charges and legacy menu entries',()=>{
  const summary=providerSummary([
    {provider:'openai',input:2,output:3,cost:0,outcome:'ok'},
    {provider:'openai',input:1,output:4,outcome:'ok'},
    {provider:'openai',outcome:'rejected'},
    {provider:'openrouter',input:4,output:1,cost:0.2,outcome:'ok'},
    {provider:'deepseek',input:2,outcome:'ok'}
  ]);
  assert.deepEqual(summary.openai,{requests:3,input:3,output:7,cost:0,unknown:1});
  assert.deepEqual(summary.deepseek,{requests:1,input:2,output:null,cost:null,unknown:1});
  assert.equal(summary.openrouter.cost,0.2);
  assert.deepEqual(menuRows({ids:['vendor/test']}),[
    {provider:'openrouter',modelId:'openrouter/free'},{provider:'openrouter',modelId:'vendor/test'}
  ]);
  const entries=menuRows({ids:[],routes:[{provider:'openai',modelId:'gpt-4.1-mini'}]});
  assert.equal(entries[0].modelId,'openrouter/free');
  assert.equal(entries[1].provider,'openai');
});

// Compare both sides of the same boundary without waiting for a network poll.
test('quota countdown expires at UTC midnight without a new snapshot',()=>{
  const reset=Date.UTC(2026,11,27),at=reset-86400000;
  assert.deepEqual(quotaClock(at,at),{reset,countdown:'24:00:00'});
  assert.equal(quotaClock(at,reset-3723000).countdown,'01:02:03');
  assert.equal(quotaClock(at,reset-1).countdown,'00:00:01');
  for(const now of [at-1,reset,reset+1])assert.equal(quotaClock(at,now),null);
  assert.equal(quotaClock(undefined),null);
});

const source=name=>readFile(new URL('../src/dashboard/'+name,import.meta.url),'utf8');

// Explicit preferences win even when the browser reports a different language.
test('automatic language uses Chinese for all Chinese locales and English otherwise',()=>{
  for(const device of ['zh','zh-CN','zh-Hant-TW','zh-HK','ZH_sg']){
    assert.equal(resolveLanguage('auto',device),'zh-CN');
    assert.equal(resolveLanguage('en',device),'en');
  }
  for(const device of ['en-US','ja-JP','fr','',undefined]){
    assert.equal(resolveLanguage(null,device),'en');
    assert.equal(resolveLanguage('zh-CN',device),'zh-CN');
  }
  const messages={en:{label:'Hello {name}'},'zh-CN':{}};
  assert.equal(translate(messages,'zh-CN','label',{name:'$&'}),'Hello $&');
});

test('both languages cover dashboard keys and preserve interpolation variables',async()=>{
  const en=JSON.parse(await source('locales/en.json'));
  const zh=JSON.parse(await source('locales/zh-CN.json'));
  assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort());
  // Matching keys alone would miss translations that drop an interpolated
  // count, timestamp or model name. Placeholder order can differ by locale.
  const variables=text=>text.match(/\{\w+\}/g)?.sort()??[];
  for(const key of Object.keys(en)){
    assert.ok(en[key].trim()&&zh[key].trim(),key);
    assert.deepEqual(variables(en[key]),variables(zh[key]),key);
  }
  const html=await source('index.html'),js=(await source('app.js'))+(await source('providers.js'));
  // Cover both static HTML bindings and translation calls with literal JS keys.
  for(const [,key] of html.matchAll(/data-(?:i18n|title|aria-label|placeholder)="([^"]+)"/g))
    assert.ok(Object.hasOwn(en,key),key);
  for(const [,key] of js.matchAll(/\bt\('([^']+)'/g))assert.ok(Object.hasOwn(en,key),key);
  assert.doesNotMatch(js,/\p{Script=Han}/u);
});

test('dashboard serves only bundled assets and supports same-origin module imports',async t=>{
  const server=bridge(fetch,null,{});
  t.after(()=>server.close());
  await listenOnce(server,0);
  const origin='http://127.0.0.1:'+server.address().port;
  // Browser module downloads can send Origin. Dynamic dashboard data uses
  // a different rule, so exercise both paths against the same listener.
  const get=(file,headers={})=>fetch(origin+'/dashboard/'+file,{headers});
  for(const [name,type] of [['app.js','text/javascript'],['i18n.js','text/javascript'],['providers.js','text/javascript'],
      ['style.css','text/css'],['locales/en.json','application/json'],['locales/zh-CN.json','application/json']]){
    const res=await get(name,{origin});
    assert.equal(res.status,200);
    assert.ok(res.headers.get('content-type').startsWith(type));
    assert.equal(await res.text(),await source(name));
  }
  assert.equal((await get('app.js',{origin:'https://example.org'})).status,403);
  assert.equal((await get('data',{origin})).status,403);
  assert.equal((await get('locales/other.json')).status,404);
  assert.equal((await get('free-bridge.mjs')).status,404);
});
