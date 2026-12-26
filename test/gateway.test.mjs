import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGateway } from '../src/ports.mjs';
import { alias, bridge, listenOnce } from '../src/free-bridge.mjs';

test('busy ports fall back, remember the new listener and reuse it on concurrent launches',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gateway-ports-'));
  const state=join(dir,'port.local.json');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // This listener deliberately responds with unrelated JSON. Port discovery
  // must leave it running and never send a credential to identify it.
  const busy=createServer((req,res)=>{
    assert.equal(req.headers.authorization,undefined);
    res.end('{}');
  });
  const spare=bridge();
  await listenOnce(busy,0);
  await listenOnce(spare,0);
  const ports=[busy.address().port,spare.address().port];
  const servers=[bridge(),bridge(),bridge()];
  t.after(()=>[busy,...servers].forEach(s=>s.close()));
  await new Promise(resolve=>spare.close(resolve));
  await writeFile(state,'{"port":1}');
  await assert.rejects(startGateway(bridge(),state,[ports[0]],false),/No available/);
  const launches=await Promise.all(servers.slice(0,2).map(s=>startGateway(s,state,ports,false)));
  assert.equal(launches.filter(l=>l.started).length,1);
  assert.ok(launches.every(l=>l.port===ports[1]));
  assert.deepEqual(JSON.parse(await readFile(state,'utf8')),{port:ports[1]});
  assert.ok(busy.listening);
  await new Promise(resolve=>busy.close(resolve));
  await new Promise(resolve=>servers.find(s=>s.listening).close(resolve));
  assert.deepEqual(await startGateway(servers[2],state,ports,false),{port:ports[1],started:true});
});

// The identity probe must distinguish a running gateway from an arbitrary HTTP server.
test('simultaneous launches leave one server, unrelated listeners are not replaced', async t => {
  const first = bridge();
  t.after(() => first.close());
  assert.equal(await listenOnce(first, 0), true);
  const port = first.address().port;
  assert.deepEqual(await Promise.all([listenOnce(bridge(), port), listenOnce(bridge(), port)]), [false, false]);
  assert.ok(first.listening);
  const other = createServer((req, res) => res.end('{}'));
  t.after(() => other.close());
  await listenOnce(other, 0);
  await assert.rejects(listenOnce(bridge(), other.address().port), /busy/);
  assert.ok(other.listening);
});

// Wait for the log separately because metadata can arrive after the response ends.
async function request(t, send, model = alias) {
  const { promise, resolve } = Promise.withResolvers();
  const server = bridge(send, resolve);
  t.after(() => server.close());
  await listenOnce(server, 0);
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/messages', {
    method: 'POST', headers: { authorization: 'Bearer sk-or-mock' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'private-input' }] })
  });
  const text = await response.text();
  // Check the whole persisted object so newly added fields cannot silently leak content.
  const row = await promise;
  assert.doesNotMatch(JSON.stringify(row), /private-input|private-output|sk-or-/);
  return { text, row };
}

test('JSON logs a concrete model without prompt, reply or credentials', async t => {
  const { row } = await request(t, async () => Response.json({
    id: 'gen-test', model: 'vendor/example:free', content: 'private-output'
  }));
  assert.equal(row.model, 'vendor/example:free');
  assert.equal(row.generationId, 'gen-test');
  assert.equal(row.status, 200);
});

test('SSE survives split UTF-8, CRLF and a mid-stream error', async t => {
  const raw = ': 心跳\r\n\r\nevent: message_start\r\ndata: {"type":"message_start","message":{"model":"vendor/live"}}\r\n\r\ndata: {"type":"error"}\n\n';
  const { row, text } = await request(t, async () => new Response(new ReadableStream({
    start(controller) {
      // Split every UTF-8 character and CRLF delimiter at the transport layer.
      for (const byte of Buffer.from(raw)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }
  }), { headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' } }));
  assert.equal(text, raw);
  assert.equal(row.model, 'vendor/live');
  assert.equal(row.outcome, 'error');
});

// Only the generation endpoint should follow the first POST. Retrying inference
// would spend another request and could yield a different model.
test('a router alias triggers only a generation lookup, never another inference', async t => {
  const calls = [];
  const { row } = await request(t, async (url, options) => {
    calls.push(url);
    if (options.method === 'POST') return Response.json({ model: 'openrouter/free' },
      { headers: { 'x-generation-id': 'gen-123' } });
    return Response.json({ data: { model: 'vendor/resolved' } });
  });
  assert.equal(row.model, 'vendor/resolved');
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'https://openrouter.ai/api/v1/generation?id=gen-123');
});

// An unresolved upstream model and a locally rejected request need distinct log labels.
test('distinguish missing metadata from requests blocked locally', async t => {
  const missing = await request(t, async () => Response.json({model: alias}));
  assert.equal(missing.row.model, 'unknown');
  const blocked = await request(t, async () => assert.fail(), 'unsupported');
  assert.equal(blocked.row.model, 'not-sent');
  assert.equal(blocked.row.status, 400);
});
