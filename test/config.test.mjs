import { test } from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { bridge } from '../src/free-bridge.mjs';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { desktopManager, syncDesktop } from '../src/desktop.mjs';
import { randomUUID } from 'node:crypto';

// Deliberately include CRLF, an escaped placeholder and an integer beyond
// JS precision. Parsing and reserializing the whole profile would alter it.
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'gateway-profile-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const id=randomUUID();
  const index=join(dir,'_meta.json'),file=join(dir,id+'.json');
  const meta={appliedId:id,entries:[{id,name:'OpenRouter-Free'}]};
  const raw='{\r\n  "inferenceGatewayBaseUrl" : "http://127.0.0.1:6868",\r\n'+
    '"inferenceProvider":"gateway","inferenceCredentialKind":"static",'+
    '"inferenceGatewayApiKey":"opaque-test\\u0031","other":{"n":9007199254740993,"text":"示例 6868"}}\r\n';
  await writeFile(index,JSON.stringify(meta));
  await writeFile(file,raw);
  return {dir,index,file,meta,raw};
}

// Construct the Windows directory layout under a temporary root so discovery
// cannot accidentally use an installed application profile.
test('local, roaming and package libraries are discovered without searching unrelated directories',async t=>{
  const {dir,meta,index,file,raw}=await fixture(t);
  const env={LOCALAPPDATA:join(dir,'local'),APPDATA:join(dir,'roaming')};
  const manage=desktopManager({env,preference:join(dir,'choice.json'),running:async()=>false});
  assert.deepEqual(await manage(38681),{mode:'auto',status:'missing'});
  for(const root of [
    join(env.LOCALAPPDATA,'Claude-3p'),
    join(env.APPDATA,'Claude'),
    join(env.LOCALAPPDATA,'Packages','Claude_test123','LocalCache','Roaming','Claude-3p')
  ]){
    const library=join(root,'configLibrary');
    await mkdir(library,{recursive:true});
    await copyFile(index,join(library,'_meta.json'));
    const target=join(library,meta.appliedId+'.json');
    await copyFile(file,target);
    assert.deepEqual(await manage(38681),{mode:'auto',library,status:'updated',port:38681});
    assert.equal(await readFile(target,'utf8'),raw.replace('6868','38681'));
    await rm(library,{recursive:true});
  }
  assert.equal(await readFile(file,'utf8'),raw);
});

// A saved choice remains authoritative if it disappears. Selecting the remaining
// installation automatically could edit the wrong profile.
test('multiple libraries pause sync, native selection persists and stale choices never fall back',async t=>{
  const {dir,meta,index,file,raw}=await fixture(t);
  const preference=join(dir,'desktop.local.json');
  const env={LOCALAPPDATA:dir};
  let choice=dir;
  const starts=[];
  const options={env,preference,running:async()=>false,pick:async current=>{starts.push(current);return choice}};
  const manage=desktopManager(options);
  const libs=['Claude','Claude-3p'].map(app=>join(dir,app,'configLibrary'));
  for(const library of libs){
    await mkdir(library,{recursive:true});
    await copyFile(index,join(library,'_meta.json'));
    await copyFile(file,join(library,meta.appliedId+'.json'));
  }
  assert.deepEqual(await manage(38681),{mode:'auto',status:'ambiguous'});
  assert.deepEqual(await manage(38681,'choose'),{mode:'custom',library:dir,status:'ready',port:6868});
  assert.equal(await readFile(file,'utf8'),raw);
  choice='';
  assert.deepEqual(await manage(38681,'choose'),{notice:'cancelled'});
  assert.deepEqual(starts,[undefined,dir]);
  choice=join(dir,'invalid');
  assert.deepEqual(await manage(38681,'choose'),{notice:'invalid'});
  assert.deepEqual(JSON.parse(await readFile(preference,'utf8')),{library:dir});
  assert.deepEqual(await desktopManager(options)(38681),{mode:'custom',library:dir,status:'updated',port:38681});
  assert.equal(await readFile(file,'utf8'),raw.replace('6868','38681'));
  await rm(index);
  await rm(libs[1],{recursive:true});
  assert.deepEqual(await manage(38681),{mode:'custom',status:'missing'});
  assert.deepEqual(await manage(38681,'auto'),{mode:'auto',library:libs[0],status:'ready',port:6868});
  assert.equal(await readFile(join(libs[0],meta.appliedId+'.json'),'utf8'),raw);
  await assert.rejects(readFile(preference),{code:'ENOENT'});
});

test('sync replaces only port digits and preserves opaque key, precision, formatting and metadata',async t=>{
  const {dir,index,file,meta,raw}=await fixture(t);
  const sync=(port,running=async()=>false)=>syncDesktop(port,dir,running);
  assert.deepEqual(await sync(38681,async()=>true),{status:'pending',port:6868});
  assert.equal(await readFile(file,'utf8'),raw);
  for(const port of [38681,38682,38780]){
    assert.deepEqual(await sync(port),{status:'updated',port});
    assert.equal(await readFile(file,'utf8'),raw.replace('6868',String(port)));
    assert.deepEqual(await sync(port),{status:'matched',port});
  }
  assert.equal(await readFile(index,'utf8'),JSON.stringify(meta));
});

test('sync refuses ambiguous, inactive, malformed, nonlocal and concurrently edited profiles',async t=>{
  const {dir,index,file,meta,raw}=await fixture(t);
  const sync=(running=async()=>false)=>syncDesktop(38681,dir,running);
  await writeFile(index,JSON.stringify({...meta,appliedId:null}));
  assert.equal((await sync()).status,'inactive');
  await writeFile(index,JSON.stringify({...meta,entries:[...meta.entries,...meta.entries]}));
  assert.equal((await sync()).status,'manual');
  await writeFile(index,JSON.stringify(meta));
  assert.equal((await sync(async()=>{throw Error('opaque-test')})).status,'manual');
  assert.equal(await readFile(file,'utf8'),raw);
  for(const value of [raw.replace('6868','8080'),raw.replace('127.0.0.1','example.org'),raw.slice(0,100)]){
    await writeFile(file,value);
    assert.deepEqual(await sync(),{status:'manual'});
    assert.equal(await readFile(file,'utf8'),value);
  }
  await writeFile(file,raw);
  // Change the file during the second process check to simulate an external editor.
  let count=0;
  assert.equal((await sync(async()=>{
    if(++count===2)await writeFile(file,raw+' ');
    return false;
  })).status,'changed');
  assert.equal(await readFile(file,'utf8'),raw+' ');
});

test('multi-provider sync updates only the active Claude-Gateway helper profile', async t => {
  const {dir,index,file,meta,raw} = await fixture(t);
  const library = join(dir,'Claude-3p','configLibrary');
  await mkdir(library,{recursive:true});
  const active = join(library,meta.appliedId+'.json');
  const helper = raw.replace('static','helper-script').replace('"inferenceGatewayApiKey"', '"inferenceCredentialHelper"');
  await writeFile(active,helper);
  const entries = [{name:'Claude-Gateway',id:meta.appliedId},{name:'OpenRouter-Free',id:randomUUID()}];
  await writeFile(join(library,'_meta.json'),JSON.stringify({...meta,entries}));
  const options = {env:{APPDATA:dir},preference:join(dir,'prefs.json'),running:async()=>false};
  assert.equal((await desktopManager(options)(38689)).status,'inactive');
  const manage = desktopManager({...options,multi:true});
  assert.equal((await manage(38689)).status,'updated');
  assert.equal(await readFile(active,'utf8'),helper.replace(':6868',':38689'));
  assert.equal(await readFile(file,'utf8'),raw);
  assert.deepEqual(JSON.parse(await readFile(index)),meta);
  await writeFile(active,helper.replace('helper-script','interactive'));
  assert.equal((await manage(38688)).status,'manual');
});

// Exercise the real CMD launcher without WScript, a browser or the live port.
test('Windows launcher passes the dashboard flag and system CA option from a spaced path',
  {skip:process.platform!=='win32'}, async t => {
    const dir=await mkdtemp(join(tmpdir(),'Gateway (test) '));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
    const launcher='Start-Claude-Gateway(OpenRouter-Free).cmd';
    await mkdir(join(dir,'src'));
    await copyFile(new URL('../'+launcher,import.meta.url),join(dir,launcher));
    await writeFile(join(dir,'src/free-bridge.mjs'),`
      import {writeFileSync} from 'node:fs';
      writeFileSync(new URL('../result.json',import.meta.url),
        JSON.stringify([...process.execArgv,...process.argv.slice(2)]));
    `);
    execFileSync(process.env.ComSpec,['/d','/c','call "'+join(dir,launcher)+'"'],
      {windowsVerbatimArguments:true,windowsHide:true,stdio:'ignore',timeout:10000});
    // The CMD launcher returns before Node finishes. Poll for the fake entry point's
    // result instead of assuming a fixed Windows startup delay.
    for(let i=0;i<100;i++){
      try {
        const args=JSON.parse(await readFile(join(dir,'result.json'),'utf8'));
        assert.deepEqual(args,['--use-system-ca','--open-dashboard']);
        return;
      } catch(error) {
        if(error.code!=='ENOENT')throw error;
        await delay(100);
      }
    }
    assert.fail('Windows launcher did not start Node.js');
  });

// Resolve the template relative to this module to test extracted distributions.
test('Desktop template matches the local gateway and contains no credentials', async () => {
  const raw = await readFile(new URL('../config/OpenRouter-Free.json', import.meta.url), 'utf8');
  const config = JSON.parse(raw);
  // Check the gateway address, discovery and authentication against the release template.
  assert.equal(config.inferenceGatewayBaseUrl, 'http://127.0.0.1:38681');
  assert.ok(!Object.hasOwn(config,'inferenceModels'));
  assert.equal(config.alwaysStartWithDefaultModel,true);
  assert.equal(config.inferenceGatewayAuthScheme, 'bearer');
  // Check for known key fields and misplaced credential prefixes.
  assert.equal(config.inferenceGatewayApiKey, undefined);
  assert.doesNotMatch(raw, /sk-or-/i);
});

// Count upstream calls because an HTTP status alone cannot prove a request stayed local.
test('browser and invalid requests never reach the upstream', async t => {
  let requests = 0;
  const server = bridge(() => { requests++; }).listen(0, '127.0.0.1');
  // Release the temporary port on failure as well as success.
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  // Apply origin checks to unauthenticated model discovery too.
  const crossOrigin = await fetch(url + '/v1/models', { headers: { origin: 'https://example.org' } });
  assert.equal(crossOrigin.status, 403);
  // Use a syntactically valid dummy credential to reach JSON parsing.
  const invalid = await fetch(url + '/v1/messages', {
    method: 'POST', headers: { authorization: 'Bearer sk-or-mock' }, body: '{'
  });
  assert.equal(invalid.status, 400);
  assert.equal((await fetch(url + '/unknown')).status, 404);
  assert.equal(requests, 0);
});
