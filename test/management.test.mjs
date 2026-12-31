import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { bridge } from '../src/free-bridge.mjs';
import { loadRoutes } from '../src/routes.mjs';
import { startGateway } from '../src/ports.mjs';
import { createMonitor } from '../src/monitor.mjs';
import { credentials } from '../src/credentials.mjs';
import { pathToFileURL } from 'node:url';

test('CLI migrates a disposable installation and pairs its own listener without printing or saving keys',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gateway cli '));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  for (const file of ['scripts/manage.mjs','src/routes.mjs','src/ports.mjs','src/credentials.mjs']) {
    await cp(new URL('../'+file,import.meta.url),join(dir,file));
  }
  const config=join(dir,'config');
  await mkdir(config);
  await writeFile(join(config,'models.local.json'),'["old/provider"]');
  const env={CLAUDE_GATEWAY_TOKEN:'local-test-token-for-cli-'.repeat(2),OPENAI_API_KEY:'sk-never-emit'};
  if (process.platform==='win32') env.SystemRoot=process.env.SystemRoot;
  const cli=async command=>{
    const result=await promisify(execFile)(process.execPath,[join(dir,'scripts/manage.mjs'),command],
      {cwd:dir,env,windowsHide:true,timeout:15000});
    assert.equal(result.stderr,'');
    for(const secret of [env.CLAUDE_GATEWAY_TOKEN,env.OPENAI_API_KEY]) assert.ok(!result.stdout.includes(secret));
    return result.stdout;
  };
  env.DEEPSEEK_API_KEY=env.OPENAI_API_KEY;
  await assert.rejects(cli('setup'),error=>error.code===1 && !error.stderr.includes(env.OPENAI_API_KEY));
  await assert.rejects(readFile(join(config,'routes.local.json')),{code:'ENOENT'});
  delete env.DEEPSEEK_API_KEY;
  assert.match(await cli('setup'),/Initialized/);
  assert.match(await cli('setup'),/Kept/);
  const picker=await loadRoutes(pathToFileURL(config+'/'));
  assert.equal(picker.routes[0].modelId,'old/provider');
  const send=()=>assert.fail('Setup must not call any provider');
  const server=bridge(send,null,await createMonitor(join(dir,'logs')),picker,null,credentials(picker,env));
  // Use the top of the gateway range and do not probe the legacy listener.
  const state=join(config,'port.local.json');
  const {port,started}=await startGateway(server,state,Array.from({length:10},(_,i)=>38780-i),false);
  t.after(()=>server.close());
  assert.ok(started);
  const code=(await cli('pair')).trim().split(' ').at(-1);
  const origin='http://127.0.0.1:'+port;
  const pair=()=>fetch(origin+'/dashboard/pair',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({code})});
  const response=await pair();
  assert.equal(response.status,200);
  assert.ok((await response.json()).session);
  assert.equal((await pair()).status,403);
  for(const file of [state,picker.file]) {
    const raw=await readFile(file,'utf8');
    for(const secret of [env.CLAUDE_GATEWAY_TOKEN,env.OPENAI_API_KEY,code]) assert.ok(!raw.includes(secret));
  }
});
