import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { alias, bridge, listenOnce } from '../src/free-bridge.mjs';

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

// 模拟上游响应。单独等待日志写入，因为元数据查询可能晚于客户端收到最后一个字节。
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
      for (const byte of Buffer.from(raw)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }
  }), { headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' } }));
  assert.equal(text, raw);
  assert.equal(row.model, 'vendor/live');
  assert.equal(row.outcome, 'error');
});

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

test('distinguish missing metadata from requests blocked locally', async t => {
  const missing = await request(t, async () => Response.json({model: alias}));
  assert.equal(missing.row.model, 'unknown');
  const blocked = await request(t, async () => assert.fail(), 'unsupported');
  assert.equal(blocked.row.model, 'not-sent');
  assert.equal(blocked.row.status, 400);
});
