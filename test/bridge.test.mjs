import {bridge,alias} from '../src/free-bridge.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
// 统计真正到达模拟上游的次数，防止本地拒绝请求后仍触发外部调用。
let count=0;
// 用真实的本地 HTTP 连接配合模拟上游，无需任何真实密钥或网络额度。
const server=bridge(async(url,options)=>{
  count++;
  // 在上游边界验证最终发出的请求，而不是仅检查传入代理的原始参数。
  const b=JSON.parse(options.body);
  assert.equal(url,'https://openrouter.ai/api/v1/messages');
  assert.equal(b.model,'openrouter/free');
  // 即使调用方主动指定备用模型、插件和路由覆盖，转发结果中也不应包含这些字段。
  assert.ok(!b.models && !b.plugins && !b.provider);
  assert.equal(options.redirect,'error');
  // 用最小 SSE 事件模拟增量返回，保留结尾的空行作为事件分隔符。
  if(b.stream) return new Response('data: test\n\n',{headers:{'content-type':'text/event-stream'}});
  return Response.json({ok:true});
}).listen(0,'127.0.0.1');
// 端口 0 由操作系统动态分配，必须等监听就绪后才能读取实际端口。
await once(server,'listening');
try{
const base='http://127.0.0.1:'+server.address().port;
// 未添加模型时，自动发现只返回免费别名。
const models=await (await fetch(base+'/v1/models')).json();
assert.deepEqual(models.data.map(m=>m.id),[alias]);
// 统一构造带查询参数的消息请求。extra 放在最后，允许用例故意传入错误模型。
const post=(extra,auth='Bearer sk-or-mock')=>fetch(base+'/v1/messages?beta=true',{method:'POST',headers:{authorization:auth},body:JSON.stringify({model:alias,messages:[],...extra})});
// 缺少凭据、错误别名和不受支持的工具均应在本地被拦截。
assert.equal((await post({},'')).status,401);
assert.equal((await post({model:'unlisted'})).status,400);
assert.equal((await post({tools:[{type:'web_search'}]})).status,400);
assert.equal(count,0);
// 分别走普通 JSON 与流式响应路径，最后核对只有这两次请求被转发。
assert.deepEqual(await (await post({models:['paid'],plugins:[{}],provider:{}})).json(),{ok:true});
assert.equal(await (await post({stream:true})).text(),'data: test\n\n');
assert.equal(count,2);
console.log('PASS: catalog, key check, model allowlist, server tools, default free routing, JSON, SSE');
// 断言失败时也要关闭监听，避免测试进程挂起。
}finally{server.close()}
