import { createServer } from 'node:http';
import { exec, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { defaultPort, startGateway } from './ports.mjs';
import { desktopManager } from './desktop.mjs';
export { listenOnce } from './ports.mjs';
import { generationId, lookupGeneration, observeResponse } from './request-log.mjs';
import { createMonitor } from './monitor.mjs';
import { readFile, writeFile, rename } from 'node:fs/promises';

// 保留旧配置与历史会话使用的免费别名，始终指向 openrouter/free。
export const alias = 'openrouter-free/claude-sonnet-4-5';
// 上游地址固定在服务端，客户端无法通过请求字段指定密钥的接收地址。
const upstream = 'https://openrouter.ai/api/v1/messages';
const label = 'OpenRouter Free (non-Claude)';
const free = 'openrouter/free';
function concreteModel(id) {
  return typeof id === 'string' && id.length <= 200 && !/sk-or-|^openrouter(?:-free)?\//i.test(id)
    && /^[a-z0-9][\w.-]*\/[a-z0-9][\w.+-]*(?::free)?$/i.test(id);
}
// 模型目录是本机生成的兼容数据，创建时间是固定值，查询目录不会消耗推理额度。
const model = { id: alias, display_name: label, type: 'model', created_at: '2026-01-01T00:00:00Z' };

// Claude Desktop 通过兼容后缀识别模型。别名绑定具体 ID，避免列表变动后旧会话误用其他模型。
function entry(id) {
  return { id: 'openrouter-' + id + '/claude-sonnet-4-5', display_name: 'OpenRouter · ' + id,
    type:'model', created_at:model.created_at };
}

// 本地文件只保存手动添加的 ID。缺少文件时仅提供免费项，格式错误时拒绝启动。
export async function loadPicker(file) {
  let ids = [];
  try { ids = JSON.parse(await readFile(file,'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!Array.isArray(ids) || !ids.every(concreteModel)) throw Error('Invalid local model list');
  return { file, ids };
}

// 创建未监听端口的 HTTP 服务器。生产环境默认用 fetch，测试可注入模拟上游。
// 将监听操作留给调用方，允许测试使用临时端口并与桌面网关同时运行。
export function bridge(send = fetch, log = null, monitor = null, picker = {ids:[]}, sync = null) {
  let revision = randomUUID(), writing = false;
  const service = { defaultPort, instance: randomUUID(), pid: process.pid, startedAt: Date.now() - Math.round(process.uptime()*1000) };
  let closing = false, messages = 0;
  let syncing, desktopVersion=0;
  // 启动和手动重试共用同一任务。端口始终来自本实例，不接受浏览器指定的地址。
  function updateDesktop(action='sync'){
    syncing=sync(server.address().port,action).then(result=>{
      if(!result.notice){
        service.desktop=result;
        // 同端口、同状态也可能切换了目录。用版本号刷新其他标签页，不在响应头携带路径。
        desktopVersion++;
      }
      return result;
    }).finally(()=>{syncing=null});
    return syncing;
  }
  const models = () => [model,...picker.ids.map(entry)];
  const menu = () => ({ revision, ids:picker.ids });
  // 仅添加模型时读取公开目录，多个页面共享五分钟缓存。Claude 自动发现只读本机列表。
  let catalog, pendingCatalog;
  async function loadCatalog() {
    const response = await send('https://openrouter.ai/api/v1/models', {
      redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) { await response.body?.cancel(); throw Error(); }
    const {data} = await response.json();
    const models = data.filter(m => concreteModel(m?.id) &&
      (!m.architecture?.output_modalities || m.architecture.output_modalities.includes('text')))
      .map(m => ({id:m.id, name:typeof m.name === 'string' ? m.name : m.id,
        input:m.pricing?.prompt, output:m.pricing?.completion}))
      .sort((a,b)=>a.id.localeCompare(b.id));
    if (!models.length) throw Error();
    return {models, updatedAt:Date.now()};
  }
  const server = createServer(async (req, res) => {
    const start = performance.now();
    // 本地响应统一禁用缓存。错误结构与 Messages 接口保持一致，方便客户端显示原因。
    const json = (status, value) => res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(value));
    const fail = (status, message) => json(status, {type:'error', error:{type:status===401?'authentication_error':'invalid_request_error',message}});
    // 每个请求独享取消信号。客户端断开时及时释放对应的上游连接。
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    let row;
    let auth;
    let sent = false;
    try {
      // 只有 Dashboard 的同源管理请求允许携带 Origin。
      // 本机程序仍可自行构造请求，不能把这项检查当作用户身份验证。
      if (req.headers.host !== '127.0.0.1:' + req.socket.localPort) return fail(403,'Local desktop clients only');
      // 路径匹配忽略查询串。单项报价另行校验模型 ID，不透传客户端查询串。
      const path = req.url.split('?')[0];
      if (closing) return fail(503,'Gateway shutting down');
      if (monitor && ['/dashboard/model','/dashboard/service'].includes(path) && req.method === 'POST') {
        if (req.headers.origin !== 'http://' + req.headers.host ||
            (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
            req.headers['content-type'] !== 'application/json') return fail(403,'Dashboard only');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 1024) return fail(413,'Selection too large');
          chunks.push(chunk);
        }
        let selection;
        try { selection = JSON.parse(Buffer.concat(chunks).toString()); }
        catch { return fail(400,'Invalid JSON'); }
        if (closing) return fail(503,'Gateway shutting down');
        if (path === '/dashboard/service') {
          const action = selection?.action;
          if (!['stop','restart','sync','choose','auto'].includes(action) || selection.confirmed !== true) return fail(400,'Confirmation required');
          if (selection.instance !== service.instance) return fail(409,'Gateway changed');
          if (syncing) return fail(409,'Gateway busy');
          if (['sync','choose','auto'].includes(action)){
            if(!sync)return fail(400,'Sync unavailable');
            return json(200,await updateDesktop(action));
          }
          if (messages || writing) return fail(409,'Gateway busy');
          closing = true;
          res.setHeader('Connection','close');
          // 浏览器预连接或未发完的 HTTP 头会阻塞 close 回调。先发完确认，再清理连接。
          res.once('close', () => server.closeAllConnections());
          server.close(() => {
            if (action === 'restart') server.emit('restart');
          });
          json(202,{action});
          return;
        }
        const id = selection?.model;
        if (!concreteModel(id) || !['add','remove'].includes(selection.action)) return fail(400,'Invalid model');
        const add = selection.action === 'add';
        if (add && selection.confirmed !== true) return fail(400,'Confirmation required');
        // 旧标签页或并发提交不能覆盖已更新的列表。文件替换成功后才发布新版本。
        if (writing || selection.revision !== revision || picker.ids.includes(id) === add) return fail(409,'Menu changed');
        const next = add ? [...picker.ids,id] : picker.ids.filter(item=>item!==id);
        writing = true;
        try {
          if (picker.file) {
            const temp = new URL(picker.file.href+'.tmp');
            await writeFile(temp,JSON.stringify(next)+'\n',{mode:0o600});
            await rename(temp,picker.file);
          }
          picker.ids = next;
          revision = randomUUID();
          return json(200,menu());
        } catch { return fail(500,'Cannot save model list'); }
        finally { writing=false; }
      }
      if (req.headers.origin) return fail(403,'Local desktop clients only');
      if (path === '/dashboard/identity' && req.method === 'GET') {
        return json(200,{gateway:'claude-desktop-3p-gateway',port:req.socket.localPort});
      }
      if (monitor && req.method === 'GET' && ['/dashboard', '/dashboard/data', '/dashboard/models', '/dashboard/price', '/dashboard/config'].includes(path)) {
        if (req.headers['sec-fetch-site'] === 'cross-site') return fail(403,'Local access only');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        if (path === '/dashboard/config') {
          // 固定 inferenceModels 会覆盖自动发现。新会话使用本机目录的第一项。
          res.setHeader('Content-Disposition','attachment; filename="OpenRouter-Free.json"');
          return json(200,{
            inferenceProvider:'gateway', inferenceCredentialKind:'static',
            inferenceGatewayBaseUrl:'http://'+req.headers.host, inferenceGatewayAuthScheme:'bearer',
            alwaysStartWithDefaultModel:true
          });
        }
        if (path === '/dashboard/price') {
          const id = new URL(req.url,'http://127.0.0.1').searchParams.get('model');
          if (!concreteModel(id) || !picker.ids.includes(id)) return fail(400,'Model not in menu');
          // 单模型报价不带密钥，不依赖目录缓存，失败时也不读取全量目录。
          try {
            const response = await send('https://openrouter.ai/api/v1/model/'+id, {
              redirect:'error', cache:'no-store', signal:AbortSignal.any([abort.signal,AbortSignal.timeout(10000)])
            });
            if (!response.ok) { await response.body?.cancel(); throw Error(); }
            const {data} = await response.json();
            const {prompt:input,completion:output} = data?.pricing || {};
            const valid = n => (typeof n==='string' || typeof n==='number') && String(n).trim()!=='' && Number.isFinite(Number(n)) && Number(n)>=0;
            if (data?.id!==id || !valid(input) || !valid(output)) throw Error();
            return json(200,{id,input,output,at:Date.now()});
          } catch { return fail(502,'Model price unavailable'); }
        }
        if (path === '/dashboard/models') {
          // 旧版页面的刷新按钮不能再触发全量查询。
          if (req.url.includes('?')) return fail(400,'Reload dashboard');
          if (!catalog || Date.now()-catalog.updatedAt >= 300000) {
            pendingCatalog ??= loadCatalog().finally(()=>{ pendingCatalog = null; });
            try { catalog = await pendingCatalog; }
            catch { return fail(502,'Model catalog unavailable'); }
          }
          res.setHeader('X-Catalog-Updated-At',String(catalog.updatedAt));
          return json(200,catalog.models);
        }
        if (path === '/dashboard/data') {
          const tag = monitor.etag(revision+'-'+desktopVersion);
          if (tag) res.setHeader('etag', tag);
          if (tag && req.headers['if-none-match'] === tag) return res.writeHead(304).end();
          return json(200, {...monitor.snapshot(),menu:menu(),service});
        }
        const page = await readFile(new URL('./dashboard.html', import.meta.url));
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        });
        return res.end(page);
      }
      // 免费模型始终排在第一位。
      if (req.method === 'GET' && path === '/v1/models') {
        const data = models();
        return json(200,{data,has_more:false,first_id:alias,last_id:data.at(-1).id});
      }
      // 其余路径默认拒绝，避免把网关变成通用 HTTP 转发器。
      if (req.method !== 'POST' || path !== '/v1/messages') return fail(404,'Unsupported endpoint');
      // 模型发现不产生推理，只有消息请求需要记录。
      messages++;
      row = { time: new Date().toISOString(), requestId: randomUUID(), outcome: 'rejected' };
      // 这里只识别凭据的基本格式，实际有效性由 OpenRouter 判断。
      // 密钥仅用于当前请求，切勿在调试日志中输出请求头。
      auth = req.headers.authorization || '';
      if (!/^Bearer sk-or-[a-zA-Z0-9_-]+$/.test(auth)) return fail(401,'OpenRouter bearer key required');
      // 按实际收到的字节数限制单次请求，即使没有 Content-Length 也执行上限检查。
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16*1024*1024) return fail(413,'Request exceeds 16 MiB');
        chunks.push(chunk);
      }
      // 先拼接原始字节再解码，避免中文等多字节字符在分块边界被截断。
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return fail(400,'Invalid JSON'); }
      // 先确认请求使用约定别名，并具备消息数组，再构造上游请求。
      const selected = input?.model === alias ? free : picker.ids.find(id=>entry(id).id===input?.model);
      if (!selected || !Array.isArray(input.messages)) return fail(400,'Unknown route or missing messages');
      // 仅转发带输入模式的客户端工具声明。遇到不支持的服务端工具时明确报错。
      if (input.tools && (!Array.isArray(input.tools) || input.tools.some(t=>!t?.input_schema || (t.type && t.type!=='custom')))) {
        return fail(400,'Only client-defined tools are supported');
      }
      // 按本次会话请求中的别名路由。免费别名永远不指向付费模型。
      row.route = selected;
      const body = {model:row.route};
      // 仅复制显式提供的自有字段，保留 temperature 为 0、stream 为 false 等有效值。
      for (const key of ['messages','system','max_tokens','stream','temperature','top_p','stop_sequences','tools','tool_choice']) {
        if (Object.hasOwn(input,key)) body[key] = input[key];
      }
      // 禁止自动跟随重定向。客户端断开或达到五分钟总时限，任一条件都会取消请求。
      sent = true;
      monitor?.start(row);
      const response = await send(upstream, {
        method:'POST', redirect:'error', signal: AbortSignal.any([abort.signal,AbortSignal.timeout(300000)]),
        // 重新构造最小请求头，不转发客户端 Cookie、本机 Host 或自行指定的附加标头。
        headers:{authorization:auth,'content-type':'application/json','anthropic-version':'2023-06-01'},
        body: JSON.stringify(body)
      });
      // 保留上游媒体类型以区分 JSON 与 SSE。响应体可能已解压，不能沿用原始长度。
      row.outcome = response.ok ? 'ok' : 'error';
      row.generationId = generationId(response.headers.get('x-generation-id'));
      const headers = {'content-type':response.headers.get('content-type') || 'application/json','cache-control':'no-store'};
      // 保留上游重试建议，由客户端决定何时重试，避免代理反复消耗请求额度。
      if (response.headers.has('retry-after')) headers['retry-after']=response.headers.get('retry-after');
      res.writeHead(response.status,headers);
      if (!response.body) return res.end();
      // 将 Web Stream 转为 Node 流，按下游读取速度转发，避免等完整回答生成后再显示。
      const streaming = /^text\/event-stream/i.test(headers['content-type']);
      row.stream = streaming;
      await pipeline(Readable.fromWeb(response.body), observeResponse(row, streaming, start), res);
    } catch {
      if (row) row.outcome = res.destroyed ? 'interrupted' : 'error';
      // 流式响应开始后不能再改状态码或拼入 JSON 错误，只能中断连接。
      // 尚未发送响应头时返回通用错误，不把上游异常细节泄露给客户端。
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) fail(502,'OpenRouter connection failed or timed out');
    } finally {
      if (row && (log || monitor)) {
        row.duration = Math.round(performance.now() - start);
        row.status = res.headersSent ? res.statusCode : null;
        if (sent && monitor) void monitor.refresh(auth, send);
        if (sent && row.generationId && row.outcome === 'ok' && (!row.model || (row.route !== free && row.cost == null))) {
          try { await lookupGeneration(row, auth, send); }
          catch { /* 元数据暂时不可用时，保留生成 ID 以便手动核对。 */ }
        }
        row.model ??= sent ? 'unknown' : 'not-sent';
        try { await (monitor ? monitor.finish(row) : log(row)); }
        catch { console.error('Cannot write model log. Check logs/ permissions and disk space.'); }
      }
      if (row) messages--;
    }
  });
  if(sync)server.once('gatewayReady',updateDesktop);
  else service.desktop={status:'unsupported'};
  return server;
}

// 仅直接执行入口文件时选择端口。导入模块运行测试时不会抢占正在使用的端口。
// 仅绑定 IPv4 回环地址，Claude 的 Gateway base URL 也需使用 127.0.0.1。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const previous=Number(process.argv.find(arg=>arg.startsWith('--restart-from='))?.split('=')[1]);
    const picker = await loadPicker(new URL('../config/models.local.json',import.meta.url));
    const server = bridge(fetch, null, await createMonitor(), picker, process.platform==='win32'?desktopManager():null);
    // 释放端口后只启动固定入口，避免重复打开浏览器或依赖原终端。
    server.once('restart', () => {
      const child = spawn(process.execPath, ['--use-system-ca', process.argv[1], '--restart-from='+port], {
        // 新进程必须独立于即将退出的父进程，同时隐藏窗口并断开标准流。
        detached:true, windowsHide:true, stdio:'ignore'
      });
      child.once('error', error => console.error('Gateway restart failed:',error.message));
      child.unref();
    });
    const state=fileURLToPath(new URL('../config/port.local.json',import.meta.url));
    const {started,port}=await startGateway(server,state);
    if(started)server.emit('gatewayReady');
    const dashboard = 'http://127.0.0.1:'+port+'/dashboard';
    // 隐藏启动时由 Dashboard 管理进程，npm start 保留前台诊断输出。
    if (process.platform === 'win32' && (process.argv.includes('--open-dashboard') || (previous && previous!==port))) {
      exec(`start "" "${dashboard}"`, { windowsHide: true }, error => {
        if (error) console.warn(`Could not open the browser. Open ${dashboard} manually.`);
      });
    } else {
      console.log(started
        ? `${dashboard}  |  Default: openrouter/free  |  Ctrl+C to stop`
        : 'Claude Gateway is already running at '+dashboard);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
