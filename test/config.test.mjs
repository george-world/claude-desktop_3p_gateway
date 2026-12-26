import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { bridge } from '../src/free-bridge.mjs';
import { once } from 'node:events';
import assert from 'node:assert/strict';

// 以测试模块的位置为基准读取发行模板，确保解压后仍能按相对路径找到它。
test('Desktop template matches the local gateway and contains no credentials', async () => {
  const raw = await readFile(new URL('../config/OpenRouter-Free.json', import.meta.url), 'utf8');
  const config = JSON.parse(raw);
  // 同时约束连接地址、自动发现与认证方式，防止模板和本地服务配置脱节。
  assert.equal(config.inferenceGatewayBaseUrl, 'http://127.0.0.1:6868');
  assert.ok(!Object.hasOwn(config,'inferenceModels'));
  assert.equal(config.alwaysStartWithDefaultModel,true);
  assert.equal(config.inferenceGatewayAuthScheme, 'bearer');
  // 既检查已知密钥字段，也检查模板中其他位置可能误粘贴的凭据前缀。
  assert.equal(config.inferenceGatewayApiKey, undefined);
  assert.doesNotMatch(raw, /sk-or-/i);
});

// 用调用计数验证错误请求未触达上游，仅验证 HTTP 状态码无法证明这一点。
test('browser and invalid requests never reach the upstream', async t => {
  let requests = 0;
  const server = bridge(() => { requests++; }).listen(0, '127.0.0.1');
  // 测试结束自动释放临时端口，包括断言抛错的情况。
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  // 浏览器来源检查同样适用于无需密钥的模型目录。
  const crossOrigin = await fetch(url + '/v1/models', { headers: { origin: 'https://example.org' } });
  assert.equal(crossOrigin.status, 403);
  // 提供格式正确的模拟凭据，让请求进入 JSON 解析分支。
  const invalid = await fetch(url + '/v1/messages', {
    method: 'POST', headers: { authorization: 'Bearer sk-or-mock' }, body: '{'
  });
  assert.equal(invalid.status, 400);
  assert.equal((await fetch(url + '/unknown')).status, 404);
  assert.equal(requests, 0);
});
