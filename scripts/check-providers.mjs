import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { bridge } from '../src/free-bridge.mjs';
import { credentials } from '../src/credentials.mjs';
import { alias, bind, resolveRoute } from '../src/routes.mjs';

const openAIProbe = 'gpt-6-luna';

// This diagnostic has its own loopback listener, no logs, no real Desktop
// profile and no quota, catalog or generation metadata calls.
export async function checkProviders(env, live, send) {
  const routes=[bind('openai',openAIProbe),bind('deepseek','deepseek-flash')];
  const checks=[resolveRoute(routes,alias),...routes];
  const token=randomUUID();
  const access=credentials({routes},{...env,CLAUDE_GATEWAY_TOKEN:token});
  if (access.error || checks.some(({provider})=>env.CLAUDE_GATEWAY_TOKEN &&
      access.authorization(provider)==='Bearer '+env.CLAUDE_GATEWAY_TOKEN)) {
    throw Error('Invalid credentials');
  }
  const rows=checks.map(({provider,modelId})=>({
    provider,modelId,result:access.configured[provider]?'ready':'missing'
  }));
  if (!live || !rows.some(r=>r.result==='ready')) return rows;

  // Consume the allowance before the network call. Even a timeout is an attempt.
  const allowed=new Map([
    ['https://openrouter.ai/api/v1/messages','openrouter/free'],
    ['https://api.openai.com/v1/responses',openAIProbe],
    ['https://api.deepseek.com/anthropic/v1/messages','deepseek-flash']
  ]);
  const single=(url,opts)=>{
    const body=JSON.parse(opts.body);
    if (!allowed.has(url) || allowed.get(url)!==body.model || opts.method!=='POST' ||
        opts.redirect!=='error' || (body.max_tokens ?? body.max_output_tokens)!==16) throw Error();
    allowed.delete(url);
    return send(url,opts);
  };
  const server=bridge(single,null,null,{routes},null,access).listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const url='http://127.0.0.1:'+server.address().port+'/v1/messages';
    for (const [i,row] of rows.entries()) {
      if (row.result!=='ready') continue;
      try {
        const response=await fetch(url,{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
          headers:{authorization:'Bearer '+token,'content-type':'application/json'},
          body:JSON.stringify({model:checks[i].alias,max_tokens:16,messages:[{role:'user',content:'Reply OK only.'}]})
        });
        const reply=await response.json();
        row.result=!response.ok?'HTTP '+response.status:
          reply?.type==='message' && reply.content?.some(b=>b.type==='text' && b.text?.trim()) ? 'ok' : 'invalid reply';
      } catch { row.result='request failed'; }
    }
  } finally {
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
  }
  return rows;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const live=process.argv.length===3 && process.argv[2]==='--live';
  if (process.argv.length>2 && !live) {
    console.error('Use npm run check:providers or npm run check:providers -- --live.');
    process.exitCode=1;
  } else {
    try {
      const rows=await checkProviders(process.env,live,fetch);
      console.log(live?'Live check (one request per configured provider)':'Offline only. The --live option can incur charges.');
      for (const row of rows) console.log(row.provider,row.modelId,row.result);
      if (live && (rows.every(r=>r.result==='missing') ||
          rows.some(r=>!['ok','missing'].includes(r.result)))) process.exitCode=1;
    } catch {
      console.error('Cannot run provider checks. Verify environment variables and loopback access.');
      process.exitCode=1;
    }
  }
}
