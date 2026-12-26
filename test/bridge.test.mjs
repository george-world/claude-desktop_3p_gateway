import {bridge,alias} from '../src/free-bridge.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
// Count actual upstream calls to catch requests that should have been rejected locally.
let count=0;
// Use real loopback HTTP and a mock upstream without credentials or quota.
const server=bridge(async(url,options)=>{
  count++;
  // Assert the final outbound request at the upstream boundary.
  const b=JSON.parse(options.body);
  assert.equal(url,'https://openrouter.ai/api/v1/messages');
  assert.equal(b.model,'openrouter/free');
  // Exclude client-supplied fallback models, plugins and routing overrides.
  assert.ok(!b.models && !b.plugins && !b.provider);
  assert.equal(options.redirect,'error');
  // The observer may ignore unrecognized events but must forward their bytes.
  // End the minimal SSE event with a blank line.
  if(b.stream) return new Response('data: test\n\n',{headers:{'content-type':'text/event-stream'}});
  return Response.json({ok:true});
}).listen(0,'127.0.0.1');
// Wait for the OS to assign an ephemeral port before reading its address.
await once(server,'listening');
try{
const base='http://127.0.0.1:'+server.address().port;
// Discovery returns only the free alias until a model is added.
const models=await (await fetch(base+'/v1/models')).json();
assert.deepEqual(models.data.map(m=>m.id),[alias]);
// Let tests override the default model and include query parameters.
// The query string exercises local path matching. The mock above expects the
// fixed upstream URL without client query parameters.
const post=(extra,auth='Bearer sk-or-mock')=>fetch(base+'/v1/messages?beta=true',{method:'POST',headers:{authorization:auth},body:JSON.stringify({model:alias,messages:[],...extra})});
// Reject missing credentials, unknown aliases and unsupported tools locally.
assert.equal((await post({},'')).status,401);
assert.equal((await post({model:'unlisted'})).status,400);
assert.equal((await post({tools:[{type:'web_search'}]})).status,400);
// Check the call count before positive cases so an accidental forward cannot
// be masked by a later request failing locally.
assert.equal(count,0);
// Verify that only the JSON and streaming requests reached the upstream.
assert.deepEqual(await (await post({models:['paid'],plugins:[{}],provider:{}})).json(),{ok:true});
assert.equal(await (await post({stream:true})).text(),'data: test\n\n');
assert.equal(count,2);
console.log('PASS: catalog, key check, model allowlist, server tools, default free routing, JSON, SSE');
// Close the listener even after failed assertions.
}finally{server.close()}
