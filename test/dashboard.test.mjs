import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bridge, listenOnce } from '../src/free-bridge.mjs';
import { createDebug } from '../src/debug.mjs';
import { parseBody, streamBlocks } from '../src/dashboard/debug.js';
import { quotaClock, resolveLanguage, translate } from '../src/dashboard/i18n.js';
import { desktopDefinition, desktopWindow, profileAdvice, providerSummary, menuRows, requestGroup, requestSummary } from '../src/dashboard/providers.js';
import { definitions } from '../src/routes.mjs';

test('profile suggestions are per route and do not constrain unknown models',()=>{
  for(const [provider,modelId,profile,window] of [
    ['openrouter','openrouter/free','claude-sonnet-4-5','200K'],
    ['openai','gpt-6.2-sol','claude-sonnet-5-6','1M'],
    ['openai','gpt-5.6-luna','claude-haiku-5-5','1M'],
    ['deepseek','deepseek-flash','claude-haiku-5-5','1M']
  ]){
    assert.equal(profileAdvice(provider,modelId).profile,profile);
    assert.ok(definitions.includes(profile));
    assert.equal(desktopWindow(profile),window);
  }
  assert.equal(profileAdvice('openai','gpt-8-example'),undefined);
  assert.equal(profileAdvice('openrouter','openai/gpt-6.2-sol'),undefined);
  assert.equal(desktopWindow('claude-opus-4-6'),'200K');
  assert.equal(desktopWindow('claude-haiku-4-5'),'200K');
});

test('the Desktop definition follows the discovery alias, independently of the provider',()=>{
  const items=[{provider:'openai',modelId:'gpt-6.2-sol',alias:'gateway-example/claude-sonnet-4-5'},
    {provider:'openrouter',modelId:'openrouter/free',alias:'openrouter-free/claude-sonnet-4-5'}];
  assert.deepEqual(menuRows({items}).map(row=>desktopDefinition(row.alias)),['Claude Sonnet 4.5','Claude Sonnet 4.5']);
  assert.equal(desktopDefinition('gpt-6.2-sol'),null);
});

test('readable debug view joins streamed text and parallel tool arguments without losing raw frames',()=>{
  const events=[
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_start',index:1,content_block:{type:'tool_use',name:'a'}},
    {type:'content_block_start',index:2,content_block:{type:'tool_use',name:'b'}},
    {type:'content_block_delta',index:1,delta:{partial_json:'{"a":'}},
    {type:'content_block_delta',index:0,delta:{text:'你'}},
    {type:'content_block_delta',index:2,delta:{partial_json:'{}'}},
    {type:'content_block_delta',index:0,delta:{text:'好'}},
    {type:'content_block_delta',index:1,delta:{partial_json:'1}'}}
  ];
  const raw=events.map(e=>'event: '+e.type+'\r\ndata: '+JSON.stringify(e)+'\r\n\r\n').join('')+'data: [DONE]\r\n\r\n';
  const parsed=parseBody(raw);
  assert.deepEqual(streamBlocks(parsed),[
    {type:'text',text:'你好'},{type:'tool_use',name:'a',arguments:'{"a":1}'},{type:'tool_use',name:'b',arguments:'{}'}
  ]);
  assert.deepEqual(parsed,events);
  const partial=[{type:'response.output_item.added',output_index:0,item:{type:'message',content:[]}},
    {type:'response.output_text.delta',output_index:0,delta:'first'}];
  assert.equal(streamBlocks(partial)[0].text,'first');
  const output=[{type:'message',content:[{type:'output_text',text:'full'}]}];
  assert.deepEqual(streamBlocks([...partial,{type:'response.completed',response:{output}}]),output);
  assert.deepEqual(parseBody('{"t":2}'),{t:2});
  assert.equal(parseBody('data: broken'),'data: broken');
});

test('debug stops at expiry, limits memory and cannot resurrect cleared recordings',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const access={hasSession:id=>id==='owner'||id==='other',expires:()=>1300};
  const debug=createDebug(access,{limit:330,maxEntries:2,ttl:500});
  const command=(action,id)=>debug.command({action,id,confirmed:true},'owner');
  assert.equal(debug.begin({requestId:'before'}),undefined);
  assert.equal(command('start')[1].expiresAt,1300);
  const first=debug.begin({requestId:'a'});
  first.append('request','first');
  debug.begin({requestId:'b'}).finish();
  const current=debug.begin({requestId:'c'});
  assert.equal(command('read','a')[0],404);
  current.append('request','hello');
  current.append('response','x'.repeat(500));
  current.finish();
  assert.equal(command('read','c')[1].truncated,true);
  assert.equal(command('read','c')[1].request,'hello');
  const pending=debug.begin({requestId:'d'});
  command('clear');
  pending.append('response','late');
  pending.finish();
  assert.deepEqual(command('list')[1].items,[]);
  debug.begin({requestId:'e'}).finish();
  assert.equal(debug.command({action:'release'},'other')[0],403);
  assert.equal(debug.state().enabled,true);
  t.mock.timers.tick(300);
  assert.equal(debug.state().enabled,false);
  assert.equal(command('read','e')[0],404);
});

test('debug withholds partial replies, redacts across chunks and releases on page exit',()=>{
  const access={hasSession:()=>true,expires:()=>Date.now()+10000};
  const debug=createDebug(access);
  const run=action=>debug.command({action,id:'id',confirmed:true},'owner');
  run('start');
  const trace=debug.begin({requestId:'id'});
  trace.append('request','{"password":"sensitive"}');
  trace.append('response','Bearer split');
  assert.equal(run('read')[1].response,undefined);
  trace.append('response','-value');
  trace.finish();
  const record=run('read')[1];
  assert.equal(record.response,'Bearer [redacted]');
  assert.equal(JSON.parse(record.request).password,'[redacted]');
  assert.equal(run('release')[1].enabled,false);
  assert.equal(run('read')[0],404);
});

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
  for(const level of ['default','none','desktop','low','medium','high','xhigh','max'])
    assert.ok(en['effort_'+level]);
  const html=await source('index.html'),js=(await source('app.js'))+(await source('providers.js'))+(await source('debug.js'));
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
  for(const [name,type] of [['app.js','text/javascript'],['i18n.js','text/javascript'],['providers.js','text/javascript'],['debug.js','text/javascript'],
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
