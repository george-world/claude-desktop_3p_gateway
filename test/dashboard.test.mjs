import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { bridge, listenOnce } from '../src/free-bridge.mjs';
import { createDebug } from '../src/debug.mjs';
import { debugKind, debugPage, debugReason, parseBody, streamBlocks } from '../src/dashboard/debug.js';
import { approvalPage } from '../src/dashboard/approvals.js';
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

test('Debug table distinguishes local rejection, upstream error, probe and partial capture',()=>{
  const ok={id:'ok',provider:'openai',route:'gpt-6.2-sol',status:200,finished:true,endpoint:'https://example.com',effort:'high'};
  const local={id:'no-send',provider:'openai',route:ok.route,status:400,finished:true};
  const upstream={...ok,id:'api',status:400,upstreamStatus:400};
  const limited={...ok,id:'probe',upstreamStatus:400};
  const pending={...ok,id:'pending',finished:false};
  const partial={...ok,id:'cut',truncated:true};
  const streamError={...ok,id:'stream',outcome:'error'};
  const rows=[ok,local,upstream,limited,pending,partial,streamError];
  assert.deepEqual(rows.map(debugKind),['ok','local','error','limited','running','ok','error']);
  const find=(search,status)=>debugPage(rows,{search,status}).rows.map(r=>r.id);
  assert.deepEqual(find('400','local'),['no-send']);
  assert.deepEqual(find('400','failed'),['no-send','api']);
  assert.deepEqual(debugPage([{...ok,id:'request-400-id'},...rows],{search:'400'}).rows.map(r=>r.id),['no-send','api']);
  assert.deepEqual(find('400','limited'),[]);
  assert.deepEqual(find('200','limited'),['probe']);
  assert.deepEqual(find(' GPT-6.2 ','partial'),['cut']);
  assert.deepEqual(find('','failed'),['no-send','api','stream']);
  assert.deepEqual(find('HIGH','ok'),['ok','cut']);
  assert.deepEqual(find('no-send',''),['no-send']);
  assert.deepEqual(debugPage(rows,{search:'高',status:'ok',effortName:()=> '高 (High)'}).rows.map(r=>r.id),['ok','cut']);
  const response=JSON.stringify({error:{message:'OpenAI Responses does not support stop sequences'}});
  assert.equal(debugReason({...local,response}),'debugStops');
  assert.equal(debugReason({...upstream,response}),undefined);
  assert.equal(debugReason({...local,response:'unavailable'}),'debugLocal');
});

test('Debug list paginates without reading bodies and keeps an expanded request on its page',()=>{
  const rows=Array.from({length:25},(_,i)=>({id:'record-'+i,finished:true,status:200,
    get request(){throw Error('List must never read bodies')}}));
  const first=debugPage(rows);
  assert.deepEqual([first.total,first.page,first.pages,first.rows.length],[25,1,3,12]);
  const kept=debugPage(rows,{selected:'record-12'});
  assert.equal(kept.page,2);
  assert.equal(kept.rows[0].id,'record-12');
  assert.equal(debugPage(rows,{page:8}).rows[0].id,'record-24');
  assert.deepEqual(debugPage(rows,{status:'local'}).rows,[]);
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

async function debugFixture(t,options={}) {
  const dir=await mkdtemp(join(tmpdir(),'gateway-debug-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const access={hasSession:id=>id==='owner'||id==='other',expires:()=>Date.now()+1800000,
    debugKey:()=>Buffer.alloc(32,7)};
  const open=(override={})=>createDebug({...access,...override},{dir,...options});
  const run=(debug,action,id,session='owner')=>debug.command({action,id,confirmed:true},session);
  const debug=open();
  return {dir,debug,open,run,command:(action,id)=>run(debug,action,id)};
}

test('debug stops at expiry, limits memory and cannot resurrect cleared recordings',async t=>{
  const {open,run}=await debugFixture(t,{limit:330,maxEntries:2,ttl:500});
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const debug=open({expires:()=>1300});
  const command=(action,id)=>run(debug,action,id);
  assert.equal(debug.begin({requestId:'before'}),undefined);
  assert.equal((await command('start'))[1].expiresAt,1300);
  const first=debug.begin({requestId:'a'});
  first.append('request','first');
  debug.begin({requestId:'b'});
  const current=debug.begin({requestId:'c'});
  assert.equal((await command('read','a'))[0],404);
  current.append('request','hello');
  current.append('response','x'.repeat(500));
  current.finish();
  assert.equal((await command('read','c'))[1].truncated,true);
  assert.equal((await command('read','c'))[1].request,'hello');
  const pending=debug.begin({requestId:'d'});
  await command('clear');
  pending.append('response','late');
  pending.finish();
  assert.deepEqual((await command('list'))[1].items,[]);
  debug.begin({requestId:'e'}).finish();
  assert.equal((await run(debug,'release',undefined,'other'))[0],403);
  assert.equal(debug.state().enabled,true);
  t.mock.timers.tick(300);
  assert.equal(debug.state().enabled,false);
  assert.equal((await command('read','e'))[0],200);
});

test('debug withholds partial replies, redacts across chunks and releases on page exit',async t=>{
  const {debug,command}=await debugFixture(t);
  const run=action=>command(action,'id');
  await run('start');
  const trace=debug.begin({requestId:'id'});
  trace.append('request','{"password":"sensitive"}');
  trace.append('response','Bearer split');
  assert.equal((await run('read'))[1].response,undefined);
  trace.append('response','-value');
  trace.finish();
  const record=(await run('read'))[1];
  assert.equal(record.response,'Bearer [redacted]');
  assert.equal(JSON.parse(record.request).password,'[redacted]');
  assert.equal((await run('release'))[1].enabled,false);
  assert.deepEqual((await run('read'))[1],record);
});

test('stopping Debug keeps encrypted captures across restarts, with no record-count cutoff',async t=>{
  const {debug,command,dir,open,run}=await debugFixture(t);
  assert.equal((await command('start'))[0],200);
  for(let i=0;i<28;i++){
    const row={requestId:'msg-'+i,time:new Date(1000*i).toISOString(),provider:'openai',effort:'high',status:200,outcome:i===27?'error':'ok'};
    const trace=debug.begin(row);
    trace.append('request','private prompt '+i);
    trace.append('response','私密回答 '+i);
    trace.finish();
  }
  const [code,stopped]=await command('stop');
  assert.equal(code,200);
  assert.equal(stopped.enabled,false);
  assert.equal(stopped.cap,4*1024*1024);
  assert.ok(stopped.bytes>0);
  assert.equal(debug.begin({requestId:'off'}),undefined);
  const items=(await command('list'))[1].items;
  assert.equal(items.length,28);
  assert.equal(items[0].effort,'high');
  assert.equal(debugKind(items[0]),'error');
  assert.equal(debugKind(items[1]),'ok');
  assert.doesNotMatch(JSON.stringify(items),/private prompt|私密回答/);
  assert.equal(items.at(-1).id,'msg-0');
  const files=await readdir(dir);
  assert.deepEqual(files,['debug.jsonl']);
  const disk=await readFile(join(dir,files[0]),'utf8');
  assert.doesNotMatch(disk,/private prompt|私密回答/);
  assert.equal(Buffer.byteLength(disk),stopped.bytes);
  const restored=open();
  assert.equal(restored.state().enabled,false);
  assert.equal(restored.state().bytes,stopped.bytes);
  assert.equal((await run(restored,'list',undefined,'unpaired'))[0],403);
  assert.deepEqual((await run(restored,'list'))[1].items,items);
  assert.equal((await run(restored,'read','msg-0'))[1].response,'私密回答 0');
  await run(restored,'start');
  const interrupted=restored.begin({requestId:'partial'});
  interrupted.append('request','Started');
  interrupted.append('response','Bearer unfinished');
  await run(restored,'stop');
  interrupted.append('response','sent after stop');
  interrupted.finish();
  const partial=(await run(restored,'read','partial'))[1];
  assert.equal(partial.request,'Started');
  assert.equal(partial.truncated,true);
  assert.equal(partial.response,undefined);
  assert.equal((await run(restored,'list'))[1].items.length,29);
  assert.equal((await run(restored,'clear'))[1].bytes,0);
  assert.deepEqual(await readdir(dir),[]);
  assert.deepEqual((await run(open(),'list'))[1].items,[]);
});

test('the default Debug limit is 2 MiB per file including encryption and line breaks',async t=>{
  const {debug,command,dir,open,run}=await debugFixture(t);
  const limit=2*1024*1024;
  await command('start');
  const text=randomBytes(850*1024).toString('base64');
  for(let i=0;i<3;i++){
    const trace=debug.begin({requestId:'r'+i});
    trace.append('request',text);
    trace.finish();
  }
  const [,saved]=await command('stop');
  const files=await readdir(dir);
  assert.deepEqual(files.sort(),['debug.jsonl','debug.previous.jsonl']);
  let bytes=0;
  for(const name of files){
    const fileSize=(await stat(join(dir,name))).size;
    assert.ok(fileSize>limit/2&&fileSize<=limit);
    bytes+=fileSize;
  }
  assert.equal(saved.bytes,bytes);
  assert.equal(saved.cap,2*limit);
  const restored=open();
  assert.deepEqual((await run(restored,'list'))[1].items.map(r=>r.id),['r2','r1']);
  assert.ok((await run(restored,'read','r1'))[1].request===text);
  await run(restored,'start');
  const large=restored.begin({requestId:'oversize'});
  large.append('request',text+text);
  large.append('response','Short complete answer');
  large.finish();
  const [,partial]=await run(restored,'read','oversize');
  assert.equal(partial.truncated,true);
  assert.ok(partial.request.length>0&&(text+text).startsWith(partial.request));
  assert.equal(partial.response,'Short complete answer');
  await run(restored,'stop');
  assert.ok((await stat(join(dir,'debug.jsonl'))).size<=limit);
});

test('Debug rotates two bounded files by stored bytes and never restores discarded or cleared rows',async t=>{
  const fileLimit=1024;
  const {debug,command,dir,open,run}=await debugFixture(t,{fileLimit});
  await command('start');
  for(let i=0;i<8;i++){
    const trace=debug.begin({requestId:String(i)});
    trace.append('request',randomBytes(375).toString('hex'));
    trace.finish();
  }
  const [,result]=await command('list');
  assert.deepEqual(result.items.map(r=>r.id),['7','6']);
  assert.equal(result.cap,fileLimit*2);
  let total=0;
  for(const file of ['debug.jsonl','debug.previous.jsonl']){
    const {size}=await stat(join(dir,file));
    assert.ok(size>0&&size<=fileLimit);
    total+=size;
  }
  assert.equal(total,result.bytes);
  const restored=open();
  assert.deepEqual((await run(restored,'list'))[1].items,result.items);
  assert.equal((await run(restored,'read','6'))[1].request.length,750);
  assert.equal((await command('read','5'))[0],404);
  const huge=debug.begin({requestId:'large'});
  huge.append('request',randomBytes(4096).toString('hex'));
  huge.finish();
  assert.equal((await command('read','large'))[1].truncated,true);
  const late=debug.begin({requestId:'late'});
  late.finish();
  await command('clear');
  assert.equal(debug.state().enabled,true);
  await command('stop');
  assert.deepEqual(await readdir(dir),[]);
});

test('closing a tab cancels a delayed Debug start and shutdown drains queued writes',async t=>{
  const {open,run}=await debugFixture(t);
  const {promise,resolve}=Promise.withResolvers();
  const ready=Promise.withResolvers();
  const debug=open({debugKey:async()=>{ready.resolve();return promise}});
  const start=run(debug,'start');
  await ready.promise;
  const leaving=run(debug,'release');
  resolve(Buffer.alloc(32,7));
  assert.equal((await start)[0],409);
  assert.equal((await leaving)[1].enabled,false);
  assert.equal(debug.begin({requestId:'after close'}),undefined);
  assert.equal((await run(debug,'start'))[0],200);
  const row=debug.begin({requestId:'last'});
  row.append('request','complete before closing');
  row.finish();
  await debug.shutdown();
  assert.equal((await run(open(),'read','last'))[1].request,'complete before closing');
});

test('Debug skips damaged lines, rejects another key and keeps later records readable',async t=>{
  const {debug,dir,open,command,run}=await debugFixture(t);
  await command('start');
  debug.begin({requestId:'ok'}).finish();
  await command('stop');
  const path=join(dir,'debug.jsonl');
  await appendFile(path,'partial line');
  const other=open({debugKey:()=>Buffer.alloc(32,3)});
  assert.notEqual((await run(other,'read','ok'))[0],200);
  const restored=open();
  const [,data]=await run(restored,'list');
  assert.equal(data.warning,true);
  assert.equal(data.items[0].id,'ok');
  await run(restored,'start');
  restored.begin({requestId:'again'}).finish();
  await run(restored,'stop');
  assert.deepEqual((await run(open(),'list'))[1].items.map(r=>r.id),['again','ok']);
  await writeFile(path,'garbage');
  const broken=open();
  assert.equal((await run(broken,'list'))[1].warning,true);
  assert.equal((await run(broken,'clear'))[1].warning,false);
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

test('approval history filters by project first and never shows a stale page after clearing',()=>{
  const rows=Array.from({length:43},(_,index)=>({project:index%2?'A':'B',decision:index%4?'ask':'deny',index}));
  const last=approvalPage(rows,'B','deny',3);
  assert.deepEqual([last.page,last.pages,last.rows.map(x=>x.index)],[2,2,[40]]);
  const first=approvalPage(rows,'A','',1);
  assert.equal(first.pages,3);
  assert.equal(first.rows.length,10);
  assert.ok(first.rows.every(x=>x.project==='A'));
  assert.deepEqual(approvalPage([],'A','ask',3),{page:1,pages:1,rows:[]});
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
  for(const category of ['read','edit','test','external','sensitive','exposure']){
    assert.ok(en['rule_'+category]&&en['hint_'+category]);
  }
  for(const [prefix,values] of Object.entries({
    decision:['allow','ask','deny','inherit','mode'],reason:['category','exception','unmatched','unconfirmed','changed','guarded','mode'],
    mode:['follow','cautious','development','autonomous'],modeHint:['cautious','development','autonomous'],
    scope:['once','session','day','project'],rule:['search','web','organize','gitRead','gitWrite','install','cleanup','tracked'],
    approvalDialog:['enable','disable','remove','rules','remember','forget','clear','mode']
  }))for(const value of values)assert.ok(en[prefix+'_'+value]);
  const html=await source('index.html'),js=(await source('app.js'))+(await source('providers.js'))+(await source('debug.js'))+(await source('approvals.js'));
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
  for(const [name,type] of [['app.js','text/javascript'],['i18n.js','text/javascript'],['providers.js','text/javascript'],['debug.js','text/javascript'],['approvals.js','text/javascript'],
      ['favicon.svg','image/svg+xml'],['style.css','text/css'],['locales/en.json','application/json'],['locales/zh-CN.json','application/json']]){
    const res=await get(name,{origin});
    assert.equal(res.status,200);
    assert.ok(res.headers.get('content-type').startsWith(type));
    assert.equal(await res.text(),await source(name));
  }
  const page=await fetch(origin+'/dashboard');
  assert.match(page.headers.get('content-security-policy'),/img-src 'self'/);
  const html=await page.text();
  // The first management tab must be selected before the first poll.
  const tabs=html.split('id="tabs"')[1].split('</div>')[0];
  const selected=tabs.match(/<button[^>]*aria-selected="true"[^>]*>/g);
  assert.equal(selected.length,1);
  assert.match(selected[0],/id="serviceTitle"/);
  assert.doesNotMatch(selected[0],/tabindex="-1"/);
  assert.match(html,/<div id="service" role="tabpanel" aria-labelledby="serviceTitle">/);
  assert.match(html,/<div id="routing" role="tabpanel" aria-labelledby="menuTitle" hidden>/);
  assert.match(tabs,/id="approvalTitle"[^>]*aria-controls="approvals"/);
  assert.match(html,/<div id="approvals" role="tabpanel" aria-labelledby="approvalTitle" hidden>/);
  assert.match(html,/id="approvalHistoryTab"[^>]*aria-controls="approvalHistory"/);
  assert.match(html,/id="approvalHistoryTab"[^>]*aria-selected="true"/);
  assert.match(html,/id="approvalTrustTab"[^>]*aria-controls="approvalTrust"/);
  assert.match(html,/id="approvalRulesTab"[^>]*aria-selected="false"/);
  for(const id of ['Mode','Today','Duration'])assert.ok(html.includes('id="approval'+id+'"'));
  assert.match(html,/id="approvalEditor"[^>]*hidden/);
  assert.match(html,/id="approvalCodeDefault"[^>]*aria-labelledby="approvalCodeTitle"/);
  assert.match(html,/id="approvalCodeState"[^>]*role="status"/);
  assert.match(html,/id="approvalCodeApply"[^>]*aria-describedby="approvalCodeHelp"/);
  assert.match(html,/id="approvalGlobal"[^>]*aria-labelledby="approvalGlobalTitle"/);
  assert.match(html,/id="approvalGlobalChoices"[^>]*aria-labelledby="approvalGlobalTitle"/);
  assert.deepEqual([...html.matchAll(/name="globalMode" value="(\w+)"/g)].map(m=>m[1]),['cautious','development','autonomous']);
  assert.match(html,/id="approvalCompare"[^>]*>[\s\S]*?<summary data-i18n="approvalCompare"/);
  for(const id of ['GlobalState','GlobalApply','GlobalDisable','GlobalHelp','AddMode','Guide','NoProjects'])
    assert.ok(html.includes('id="approval'+id+'"'),id);
  assert.match(html,/id="approvalUnlock"[^>]*data-i18n="approvalView"/);
  assert.match(html,/id="routing"[^]*?id="unlock"[^>]*data-i18n="unlock"/);
  assert.match(html,/<link rel="icon"[^>]*href="\/dashboard\/favicon.svg"/);
  assert.match(html,/<nav><img src="\/dashboard\/favicon.svg"/);
  assert.equal((await get('app.js',{origin:'https://example.org'})).status,403);
  assert.equal((await get('data',{origin})).status,403);
  assert.equal((await get('locales/other.json')).status,404);
  assert.equal((await get('free-bridge.mjs')).status,404);
});
