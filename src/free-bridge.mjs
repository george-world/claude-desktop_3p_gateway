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
import { createMonitor, freeRoute, resetAt } from './monitor.mjs';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';

// Keep the original free alias for existing configurations and conversations.
export const alias = 'openrouter-free/claude-sonnet-4-5';
// The client cannot redirect credentials to a different upstream.
const upstream = 'https://openrouter.ai/api/v1/messages';
const label = 'OpenRouter Free (non-Claude)';
const free = 'openrouter/free';
// Only serve known dashboard files. Never resolve arbitrary request paths.
const assets = new Map([
  ['/dashboard', ['index.html','text/html']],
  ['/dashboard/style.css', ['style.css','text/css']],
  ['/dashboard/app.js', ['app.js','text/javascript']],
  ['/dashboard/i18n.js', ['i18n.js','text/javascript']],
  ['/dashboard/locales/en.json', ['locales/en.json','application/json']],
  ['/dashboard/locales/zh-CN.json', ['locales/zh-CN.json','application/json']]
]);
// IDs become part of an alias and a price lookup path. Accept one provider/model
// pair and reserve router aliases for the built-in routes.
function concreteModel(id) {
  return typeof id === 'string' && id.length <= 200 && !/sk-or-|^openrouter(?:-free)?\//i.test(id)
    && /^[a-z0-9][\w.-]*\/[a-z0-9][\w.+-]*(?::free)?$/i.test(id);
}
// Discovery uses local compatibility records with a fixed creation date and consumes no inference quota.
const model = { id: alias, display_name: label, type: 'model', created_at: '2026-01-01T00:00:00Z' };

// Claude Desktop recognizes compatible suffixes. Each alias remains bound to a specific model ID.
function entry(id) {
  return { id: 'openrouter-' + id + '/claude-sonnet-4-5', display_name: 'OpenRouter · ' + id,
    type:'model', created_at:model.created_at };
}

// Persist only explicitly added IDs. Missing files default to free only. Reject malformed files.
// Keep the file URL alongside the IDs so later edits replace the same file.
export async function loadPicker(file) {
  let ids = [];
  try { ids = JSON.parse(await readFile(file,'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!Array.isArray(ids) || !ids.every(concreteModel)) throw Error('Invalid local model list');
  return { file, ids };
}

// Create an unbound HTTP server with an injectable upstream for tests.
// The caller chooses the port so tests can run alongside the desktop gateway.
// The optional monitor enables management endpoints. A log callback alone
// lets a caller observe inference without exposing the dashboard.
export function bridge(send = fetch, log = null, monitor = null, picker = {ids:[]}, sync = null) {
  let revision = randomUUID(), writing = false;
  const service = { defaultPort, instance: randomUUID(), pid: process.pid, startedAt: Date.now() - Math.round(process.uptime()*1000) };
  let closing = false, messages = 0;
  // Once the response ends, only optional accounting remains. A restart can
  // cancel those lookups but must wait for the final JSONL writes to finish.
  const shutdown = new AbortController();
  const background = new Set();
  // A quota read can outlive the row that scheduled it. Track both lifetimes
  // so a new process cannot race an older snapshot write.
  function track(task) {
    background.add(task);
    task.then(() => background.delete(task), () => background.delete(task));
    return task;
  }
  let syncing, desktopVersion=0;
  // Use the listening port for startup and retries. Ignore client-supplied addresses.
  function updateDesktop(action='sync',language){
    syncing=sync(server.address().port,action,language).then(result=>{
      if(!result.notice){
        service.desktop=result;
        // Refresh other tabs on folder changes without including the path in response headers.
        desktopVersion++;
      }
      return result;
    }).finally(()=>{syncing=null});
    return syncing;
  }
  // Duration and HTTP status are frozen before this step. Metadata enrichment
  // must never add time to the reported inference latency or resend the prompt.
  async function finalize(row, sent, auth) {
    if (sent && monitor){
      const refresh = track(monitor.afterRequest(auth,send,freeRoute(row.route)));
      // The response has already been forwarded. Only an ambiguous free 429 needs confirmation.
      if(row.status===429&&freeRoute(row.route)&&row.rateLimit==='unknown'){
        // Keep classification and persistence in the same shutdown barrier.
        const daily=await refresh;
        if(daily?.remaining===0 && daily.at<resetAt(Date.parse(row.time)))row.rateLimit='daily';
      }
    }
    if (sent && row.generationId && row.outcome === 'ok' && (!row.model || (row.route !== free && row.cost == null))) {
      try { await lookupGeneration(row, auth, send, shutdown.signal); }
      catch { /* Keep the generation ID for later checks when metadata is unavailable. */ }
    }
    row.model ??= sent ? 'unknown' : 'not-sent';
    try { await (monitor ? monitor.finish(row) : log(row)); }
    catch { console.error('Cannot write model log. Check logs/ permissions and disk space.'); }
  }

  const models = () => [model,...picker.ids.map(entry)];
  const menu = () => ({ revision, ids:picker.ids });
  // Only the add dialog loads the public catalog. Share it for five minutes and keep discovery local.
  let catalog, pendingCatalog;
  // Exclude models that explicitly lack text output. Older records may omit
  // modality information, so absence alone is insufficient to exclude an ID.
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
    // Disable caching and use the Messages error format for local responses.
    const json = (status, value) => res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(value));
    const fail = (status, message) => json(status, {type:'error', error:{type:status===401?'authentication_error':'invalid_request_error',message}});
    // Cancel the upstream request when its downstream client disconnects.
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    let row;
    let auth;
    let sent = false;
    try {
      // Only same-origin dashboard actions may carry an Origin header.
      // Local clients can forge these headers. They do not authenticate users.
      if (req.headers.host !== '127.0.0.1:' + req.socket.localPort) return fail(403,'Local desktop clients only');
      // Match paths independently of queries. Validate price IDs separately and never forward raw queries.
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
          // A tab can outlive its process and reconnect to the same port after a restart.
          if (selection.instance !== service.instance) return fail(409,'Gateway changed');
          if (syncing) return fail(409,'Gateway busy');
          if (['sync','choose','auto'].includes(action)){
            if(!sync)return fail(400,'Sync unavailable');
            return json(200,await updateDesktop(action,selection.language==='zh-CN'?'zh-CN':'en'));
          }
          // Finish active inference and menu edits normally. Only optional lookups can
          // be interrupted safely once the response has been forwarded.
          if (messages || writing) return fail(409,'Gateway busy');
          closing = true;
          // Register before draining in case the browser closes the tab mid-stop.
          res.once('close', () => server.closeAllConnections());
          shutdown.abort();
          monitor.cancelRefresh();
          await Promise.allSettled(background);
          await monitor.drain();
          res.setHeader('Connection','close');
          // Incomplete HTTP headers can delay shutdown. Flush the acknowledgement before closing sockets.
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
        // Reject stale edits and publish a revision only after the file replacement succeeds.
        if (writing || selection.revision !== revision || picker.ids.includes(id) === add) return fail(409,'Menu changed');
        const next = add ? [...picker.ids,id] : picker.ids.filter(item=>item!==id);
        writing = true;
        try {
          if (picker.file) {
            // Stage beside the destination so rename stays on the same volume.
            // Never follow an existing temporary file or truncate another writer's work.
            const temp = new URL(picker.file.href+'.'+randomUUID()+'.tmp');
            try {
              await writeFile(temp,JSON.stringify(next)+'\n',{mode:0o600,flag:'wx'});
              await rename(temp,picker.file);
            } catch (error) {
              if (error.code !== 'EEXIST') await unlink(temp).catch(()=>{});
              throw error;
            }
          }
          picker.ids = next;
          revision = randomUUID();
          return json(200,menu());
        } catch { return fail(500,'Cannot save model list'); }
        finally { writing=false; }
      }
      // Browser module imports carry Origin even for same-origin GETs.
      const asset=monitor && req.method==='GET' && assets.get(path);
      if (req.headers.origin && (!asset || req.headers.origin!=='http://'+req.headers.host))
        return fail(403,'Local desktop clients only');
      if (path === '/dashboard/identity' && req.method === 'GET') {
        return json(200,{gateway:'claude-desktop-3p-gateway',port:req.socket.localPort});
      }
      if (asset || (monitor && req.method === 'GET' && ['/dashboard/data', '/dashboard/models', '/dashboard/price', '/dashboard/config'].includes(path))) {
        if (req.headers['sec-fetch-site'] === 'cross-site') return fail(403,'Local access only');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        if (path === '/dashboard/config') {
          // A fixed inferenceModels list overrides discovery. New chats start with the first local model.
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
          // Fetch one public price without credentials or a full catalog fallback.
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
          // Prevent old dashboards from forcing full catalog refreshes.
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
          // Menu edits and desktop synchronization can change this response without
          // adding any inference records to the history.
          const tag = monitor.etag(revision+'-'+desktopVersion);
          if (tag) res.setHeader('etag', tag);
          if (tag && req.headers['if-none-match'] === tag) return res.writeHead(304).end();
          return json(200, {...monitor.snapshot(),menu:menu(),service});
        }
        const [file,type]=asset;
        const page = await readFile(new URL('./dashboard/'+file, import.meta.url));
        res.writeHead(200, {
          'content-type': type+'; charset=utf-8', 'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        });
        return res.end(page);
      }
      // Keep the free route first.
      if (req.method === 'GET' && path === '/v1/models') {
        const data = models();
        return json(200,{data,has_more:false,first_id:alias,last_id:data.at(-1).id});
      }
      // Reject other endpoints so the gateway cannot serve as a general HTTP proxy.
      if (req.method !== 'POST' || path !== '/v1/messages') return fail(404,'Unsupported endpoint');
      // Only message requests belong in the inference log.
      messages++;
      row = { time: new Date().toISOString(), requestId: randomUUID(), outcome: 'rejected' };
      // Check the credential format locally. OpenRouter verifies the key.
      // Use credentials for this request only. Never log request headers.
      auth = req.headers.authorization || '';
      if (!/^Bearer sk-or-[a-zA-Z0-9_-]+$/.test(auth)) return fail(401,'OpenRouter bearer key required');
      // Enforce the byte limit even without Content-Length.
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16*1024*1024) return fail(413,'Request exceeds 16 MiB');
        chunks.push(chunk);
      }
      // Decode after concatenating chunks to preserve split UTF-8 characters.
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return fail(400,'Invalid JSON'); }
      // Validate the selected alias and messages array before calling the upstream.
      // Resolve the alias against the current local menu on every request. A removed
      // alias from an old chat must fail instead of changing its route silently.
      const selected = input?.model === alias ? free : picker.ids.find(id=>entry(id).id===input?.model);
      if (!selected || !Array.isArray(input.messages)) return fail(400,'Unknown route or missing messages');
      // Forward only client-defined tools with input schemas. Reject unsupported server tools.
      if (input.tools && (!Array.isArray(input.tools) || input.tools.some(t=>!t?.input_schema || (t.type && t.type!=='custom')))) {
        return fail(400,'Only client-defined tools are supported');
      }
      // Route by the current conversation alias. Never send the free alias to a paid model.
      row.route = selected;
      // Only explicitly free routes consult the quota gate. Paid requests never wait for it.
      if(monitor && freeRoute(selected)){
        const reset=await monitor.freeReset(auth,send);
        if(reset){
          row.rateLimit='daily';
          row.local=true;
          res.setHeader('Retry-After',String(Math.max(1,Math.ceil((reset-Date.now())/1000))));
          return json(429,{type:'error',error:{type:'rate_limit_error',
            message:'Daily free quota exhausted. Resets at '+new Date(reset).toISOString()+'. No inference request was sent.'}});
        }
        // The client may have disconnected while this request waited for a quota read.
        if(res.destroyed)return;
      }
      const body = {model:row.route};
      // Copy only allowed own properties, including explicit zero and false values.
      for (const key of ['messages','system','max_tokens','stream','temperature','top_p','stop_sequences','tools','tool_choice']) {
        if (Object.hasOwn(input,key)) body[key] = input[key];
      }
      // Reject redirects and cancel on disconnect or after five minutes.
      sent = true;
      monitor?.start(row);
      const response = await send(upstream, {
        method:'POST', redirect:'error', signal: AbortSignal.any([abort.signal,AbortSignal.timeout(300000)]),
        // Rebuild minimal headers to exclude cookies, local hosts and arbitrary client headers.
        headers:{authorization:auth,'content-type':'application/json','anthropic-version':'2023-06-01'},
        body: JSON.stringify(body)
      });
      // Keep the JSON or SSE media type. Decompression may invalidate the original length.
      row.outcome = response.ok ? 'ok' : 'error';
      if(response.status===429){
        row.status=429;
        row.rateLimit='unknown';
      }
      row.generationId = generationId(response.headers.get('x-generation-id'));
      const headers = {'content-type':response.headers.get('content-type') || 'application/json','cache-control':'no-store'};
      // Let the client decide when to retry to avoid spending extra quota.
      if (response.headers.has('retry-after')) headers['retry-after']=response.headers.get('retry-after');
      res.writeHead(response.status,headers);
      if (!response.body) return res.end();
      // Respect downstream backpressure while forwarding response chunks as they arrive.
      // Use the actual response type. A streaming request can receive a JSON error.
      const streaming = /^text\/event-stream/i.test(headers['content-type']);
      row.stream = streaming;
      await pipeline(Readable.fromWeb(response.body), observeResponse(row, streaming, start, freeRoute(selected)), res);
    } catch {
      if (row) row.outcome = res.destroyed ? 'interrupted' : 'error';
      // Once streaming starts, terminate failed responses without appending an error object.
      // Hide upstream error details when headers have not been sent.
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) fail(502,'OpenRouter connection failed or timed out');
    } finally {
      if (row) messages--;
      if (row && (log || monitor)) {
        row.duration = Math.round(performance.now() - start);
        row.status = res.headersSent ? res.statusCode : null;
        await track(finalize(row, sent, auth));
      }
    }
  });
  if(sync)server.once('gatewayReady',updateDesktop);
  else service.desktop={status:'unsupported'};
  return server;
}

// Bind only when executed directly so imports never claim the active port.
// Listen on IPv4 loopback only. Use 127.0.0.1 in Claude Desktop.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const previous=Number(process.argv.find(arg=>arg.startsWith('--restart-from='))?.split('=')[1]);
    const picker = await loadPicker(new URL('../config/models.local.json',import.meta.url));
    const server = bridge(fetch, null, await createMonitor(), picker, process.platform==='win32'?desktopManager():null);
    // Start the fixed entry point after releasing the port and avoid duplicate browser tabs.
    server.once('restart', () => {
      const child = spawn(process.execPath, ['--use-system-ca', process.argv[1], '--restart-from='+port], {
        // Detach from the exiting parent without creating a visible console.
        detached:true, windowsHide:true, stdio:'ignore'
      });
      child.once('error', error => console.error('Gateway restart failed:',error.message));
      child.unref();
    });
    const state=fileURLToPath(new URL('../config/port.local.json',import.meta.url));
    const {started,port}=await startGateway(server,state);
    if(started)server.emit('gatewayReady');
    const dashboard = 'http://127.0.0.1:'+port+'/dashboard';
    // Background launches use the dashboard. npm start keeps foreground diagnostics.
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
