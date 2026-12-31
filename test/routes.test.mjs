import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { alias, bind, discovery, resolveRoute } from '../src/routes.mjs';

test('Desktop discovery separates direct and routed models and binds each chat by alias', () => {
  const routes = [
    bind('openrouter', 'openai/gpt-4.1-mini'),
    bind('openai', 'gpt-4.1-mini'),
    bind('deepseek', 'deepseek-flash')
  ];
  const data = discovery(routes);
  assert.equal(data[0].id, 'openrouter-free/claude-sonnet-4-5');
  assert.equal(new Set(data.map(m=>m.id)).size, 4);
  for (const row of data.slice(1)) assert.match(row.id,/^gateway-[a-f0-9]{32}\/claude-sonnet-4-5$/);
  assert.equal(bind('openai','gpt-4.1-mini').alias, data[2].id);
  const legacy = 'openrouter-openai/gpt-4.1-mini/claude-sonnet-4-5';
  assert.deepEqual(resolveRoute(routes,legacy),routes[0]);
  assert.equal(resolveRoute(routes.slice(1),legacy),undefined);
  assert.equal(resolveRoute(routes.slice(2),data[2].id),undefined);
  assert.deepEqual(discovery(routes.toReversed()).slice(1).toReversed(),data.slice(1));
  assert.deepEqual(data.slice(1).map(m => m.display_name), [
    'OpenRouter · openai/gpt-4.1-mini', 'OpenAI · gpt-4.1-mini', 'DeepSeek · deepseek-flash'
  ]);
  assert.equal(resolveRoute(routes, alias).modelId, 'openrouter/free');
  for (const i of [1, 2, 3, 2, 1]) assert.deepEqual(resolveRoute(routes, data[i].id), routes[i-1]);
  assert.equal(resolveRoute(routes.slice(1), data[1].id), undefined);
  assert.equal(resolveRoute(routes, 'gpt-4.1-mini'), undefined);
  for (const id of ['../gpt-4.1-mini','openrouter/free','sk-test','bogus','claude-sonnet-4-5']) {
    assert.throws(() => bind('openai',id));
  }
});

test('Windows helper emits only the local token and fails closed when absent or malformed',
  {skip: process.platform !== 'win32'}, () => {
    const path = fileURLToPath(new URL('../scripts/gateway-token.cmd', import.meta.url));
    const run = token => execFileSync(process.env.ComSpec, ['/d','/c','call "'+path+'"'], {
      windowsVerbatimArguments:true, windowsHide:true, timeout:10000, encoding:'utf8',
      env:{SystemRoot:process.env.SystemRoot, PATH:process.env.PATH, CLAUDE_GATEWAY_TOKEN:token,
        OPENAI_API_KEY:'test-not-for-desktop', DEEPSEEK_API_KEY:'private-test'}
    });
    const token = 'test_local_0123456789-0123456789-0123456789';
    assert.equal(run(token),token);
    for (const bad of ['', 'invalid token', 'x'.repeat(35)+'&echo invalid']) {
      assert.throws(() => run(bad), e => e.status === 1 && !e.stdout && !e.stderr);
    }
  });
