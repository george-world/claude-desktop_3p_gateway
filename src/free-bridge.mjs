import { createServer } from 'node:http';
import { exec, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { defaultPort, startGateway } from './ports.mjs';
import { desktopManager, pickProject, sameWindowsUser } from './desktop.mjs';
export { listenOnce } from './ports.mjs';
import { generationId, observeResponse } from './request-log.mjs';
import { createMonitor, freeRoute } from './monitor.mjs';
import { readFile } from 'node:fs/promises';
import { credentials, childEnvironment } from './credentials.mjs';
import { createDebug } from './debug.mjs';
import { createApprovals } from './approvals.mjs';
import { pickerStream, withoutPicker } from './approval-picker.mjs';
import { maxEnvelope } from './approval-channel.mjs';
import { effortOptions, requestEffort } from './effort.mjs';

import { alias, bind, concreteModel, definitions, desktopItems, desktopModels, discovery, editOrder, entries, loadRoutes, ordered, resolveRoute, saveRoutes } from './routes.mjs';
export { alias, loadPicker } from './routes.mjs';
import * as openrouter from './providers/openrouter.mjs';
import * as deepseek from './providers/deepseek.mjs';
import * as openai from './providers/openai.mjs';
import { catalogs } from './providers/catalog.mjs';
import { directInput, failure, messageStream, Unsupported } from './providers/messages.mjs';

const providers = {openrouter,deepseek,openai};
// Only serve known dashboard files. Never resolve arbitrary request paths.
const assets = new Map([
  ['/dashboard', ['index.html','text/html']],
  ['/dashboard/favicon.svg', ['favicon.svg','image/svg+xml']],
  ['/dashboard/style.css', ['style.css','text/css']],
  ['/dashboard/app.js', ['app.js','text/javascript']],
  ['/dashboard/providers.js', ['providers.js','text/javascript']],
  ['/dashboard/debug.js', ['debug.js','text/javascript']],
  ['/dashboard/approvals.js', ['approvals.js','text/javascript']],
  ['/dashboard/i18n.js', ['i18n.js','text/javascript']],
  ['/dashboard/locales/en.json', ['locales/en.json','application/json']],
  ['/dashboard/locales/zh-CN.json', ['locales/zh-CN.json','application/json']]
]);
// Create an unbound HTTP server with an injectable upstream for tests.
// The caller chooses the port so tests can run alongside the desktop gateway.
// The optional monitor enables management endpoints. A log callback alone
// lets a caller observe inference without exposing the dashboard.
export function bridge(send = fetch, log = null, monitor = null, picker = {ids:[]}, sync = null, access = credentials(picker,{}),
    verifyPeer = process.platform==='win32' ? sameWindowsUser : null, approvalConfig, approvalUserDir) {
  let revision = randomUUID(), writing = false;
  const service = { defaultPort, instance: randomUUID(), pid: process.pid, startedAt: Date.now() - Math.round(process.uptime()*1000) };
  if (access.multi) service.providers = { configured:access.configured, error:access.error, localUnlock:!!verifyPeer };
  let closing = false, messages = 0;
  // Once the response ends, only optional accounting remains. A restart can
  // cancel those lookups but must wait for the final JSONL writes to finish.
  const shutdown = new AbortController();
  const directories = catalogs(send,providers,access,shutdown.signal);
  const background = new Set();
  // A quota read can outlive the row that scheduled it. Track both lifetimes
  // so a new process cannot race an older snapshot write.
  function track(task) {
    background.add(task);
    task.then(() => background.delete(task), () => background.delete(task));
    return task;
  }
  let syncing, retry, queued=false, picking=false, verifying=false, desktopVersion=0;
  const mappings=()=>access.multi&&!picker.error?desktopModels(routes(),picker):undefined;
  function reportDesktop(result){
    if(JSON.stringify(service.desktop)===JSON.stringify(result))return;
    service.desktop=result;
    // Refresh other tabs without including the directory in response headers.
    desktopVersion++;
  }
  // Use the listening port for startup and retries. Ignore client-supplied addresses.
  function updateDesktop(action='sync',language){
    clearTimeout(retry);
    const args=[server.address().port,action,language];
    if(access.multi)args.push(mappings());
    picking=action==='choose';
    syncing=sync(...args).catch(()=>({status:'manual'})).then(result=>{
      if(!result.notice&&!queued)reportDesktop(result);
      return result;
    }).finally(()=>{
      syncing=null;
      picking=false;
      if(closing||!server.listening)return;
      // A running Desktop can rewrite its settings on exit. Retry only
      // pending mappings and always re-read the most recent saved order.
      if(queued){
        queued=false;
        updateDesktop();
      }else if(service.desktop?.models==='pending'){
        retry=setTimeout(()=>{if(!closing&&server.listening)updateDesktop()},3000).unref();
      }
    });
    return syncing;
  }
  // Duration and HTTP status are frozen before this step. Metadata enrichment
  // must never add time to the reported inference latency or resend the prompt.
  async function finalize(row, sent, auth) {
    if (sent && row.provider==='openrouter')
      await openrouter.account(row,auth,send,monitor,track,shutdown.signal);
    row.model ??= sent ? 'unknown' : 'not-sent';
    try { await (monitor ? monitor.finish(row) : log(row)); }
    catch { console.error('Cannot write model log. Check logs/ permissions and disk space.'); }
  }

  const routes = () => entries(picker);
  const debug=createDebug(access,{dir:monitor?.directory});
  const approvals=monitor?.directory&&!access.error?createApprovals(monitor.directory,approvalConfig,approvalUserDir):null;
  let choosingProject=false;
  const routerIds = () => routes().filter(r=>r.provider==='openrouter').map(r=>r.modelId);
  const menu = () => ({ revision, ids:routerIds(), definitions, items:desktopItems(routes(),picker), ...(access.multi ? {routes:routes()} : {}) });
  // Only the model picker loads the public catalog. Keep discovery local.
  let catalog, pendingCatalog;
  const server = createServer(async (req, res) => {
    const start = performance.now();
    // Disable caching and use the Messages error format for local responses.
    let trace;
    const json = (status,value)=>{
      const body=JSON.stringify(value);
      trace?.append('response',body);
      return res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'}).end(body);
    };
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
      // PreToolUse has a separate authenticated channel. It cannot reach the
      // model, management, request log or Debug capture paths.
      if(approvals&&path==='/hooks/pre-tool-use'&&req.method==='POST'){
        if(req.headers.origin||req.headers['sec-fetch-site']||req.headers['content-type']!=='application/octet-stream')
          return fail(403,'Local hook only');
        let data='';
        for await(const chunk of req){
          if(data.length+chunk.length>maxEnvelope)return fail(413,'Hook too large');
          data+=chunk.toString('ascii');
        }
        const answer=!closing&&approvals.handle(data);
        if(!answer)return fail(403,'Unknown hook');
        res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store'});
        return res.end(answer);
      }
      if (monitor && ['/dashboard/model','/dashboard/service','/dashboard/pair','/dashboard/unlock','/dashboard/catalog','/dashboard/debug','/dashboard/approvals'].includes(path) && req.method === 'POST') {
        if (req.headers.origin !== 'http://' + req.headers.host ||
            (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
            req.headers['content-type'] !== 'application/json') return fail(403,'Dashboard only');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > (path==='/dashboard/approvals'?8192:1024)) return fail(413,'Selection too large');
          chunks.push(chunk);
        }
        let selection;
        try { selection = JSON.parse(Buffer.concat(chunks).toString()); }
        catch { return fail(400,'Invalid JSON'); }
        if (closing) return fail(503,'Gateway shutting down');
        if (path === '/dashboard/unlock') {
          if (access.error || !verifyPeer || req.headers['sec-fetch-site']!=='same-origin')
            return fail(403,'Local dashboard only');
          if (selection?.instance!==service.instance || verifying) return fail(409,'Gateway changed or busy');
          verifying=true;
          try {
            if (!await verifyPeer(req.socket,abort.signal)) return fail(403,'Local account not verified');
            if (abort.signal.aborted || req.socket.destroyed || closing) return res.destroy();
            return json(200,{session:access.openSession()});
          } catch {
            if (!abort.signal.aborted) return fail(503,'Account check unavailable');
            return;
          } finally { verifying=false; }
        }
        if (path === '/dashboard/pair') {
          const session = access.pair?.(selection?.code);
          return session ? json(200,{session}) : fail(403,'Invalid or expired pairing code');
        }
        const session=req.headers['x-gateway-session'];
        const sensitive=path==='/dashboard/debug'||path==='/dashboard/approvals'||(path==='/dashboard/model'&&['default','definition','replace'].includes(selection?.action));
        if (sensitive?!access.hasSession(session):!access.manages(session)) {
          res.setHeader('X-Pair-Required','1');
          return fail(403,'Pair dashboard first');
        }
        if(path==='/dashboard/approvals'){
          if(!approvals)return fail(503,'Approvals unavailable');
          if(selection?.action==='choose'){
            if(process.platform!=='win32'||choosingProject)return fail(409,'Picker unavailable');
            choosingProject=true;
            try{
              const root=await pickProject(selection.language);
              if(closing||!access.hasSession(session))return fail(403,'Session expired');
              return json(200,{root});
            }catch{return fail(503,'Picker unavailable')}
            finally{choosingProject=false}
          }
          const [status,value]=approvals.command(selection??{});
          return value?json(status,value):fail(status,'Approval settings unavailable');
        }
        if (path === '/dashboard/debug') {
          // An old tab still promises memory-only capture. Require the new
          // confirmation before it can authorize writing conversations to disk.
          if(selection?.action==='start'&&selection.persist!==true)return fail(400,'Reload Dashboard before recording');
          const [status,value]=await debug.command(selection??{},session);
          return value?json(status,value):fail(status,'Debug request unavailable');
        }
        if (path === '/dashboard/catalog') {
          const result = await directories.check(selection?.provider,selection?.refresh===true);
          return result.status===200 ? json(200,result) : fail(result.status,'Catalog check failed');
        }
        if (path === '/dashboard/service') {
          const action = selection?.action;
          if (!['stop','restart','sync','choose','auto'].includes(action) || selection.confirmed !== true) return fail(400,'Confirmation required');
          // A tab can outlive its process and reconnect to the same port after a restart.
          if (selection.instance !== service.instance) return fail(409,'Gateway changed');
          if (syncing || writing) return fail(409,'Gateway busy');
          if (['sync','choose','auto'].includes(action)){
            if(!sync)return fail(400,'Sync unavailable');
            return json(200,await updateDesktop(action,selection.language==='zh-CN'?'zh-CN':'en'));
          }
          // Finish active inference and menu edits normally. Only optional lookups can
          // be interrupted safely once the response has been forwarded.
          if (messages) return fail(409,'Gateway busy');
          closing = true;
          const debugDrained=debug.shutdown();
          // Register before draining in case the browser closes the tab mid-stop.
          res.once('close', () => server.closeAllConnections());
          shutdown.abort();
          monitor.cancelRefresh();
          await Promise.allSettled(background);
          await Promise.all([monitor.drain(),debugDrained]);
          res.setHeader('Connection','close');
          // Incomplete HTTP headers can delay shutdown. Flush the acknowledgement before closing sockets.
          server.close(() => {
            if (action === 'restart') server.emit('restart');
          });
          json(202,{action});
          return;
        }
        const id = selection?.model;
        const provider = access.multi ? selection?.provider : 'openrouter';
        if (!selection || !['add','remove','default','definition','replace','up','down'].includes(selection.action) ||
            (!access.multi && selection.provider && selection.provider!=='openrouter')) return fail(400,'Invalid model');
        const add = selection.action === 'add';
        const replace=selection.action==='replace';
        const changeDefault=selection.action==='default';
        const define=selection.action==='definition';
        if ((add||replace||changeDefault||define) && selection.confirmed !== true) return fail(400,'Confirmation required');
        if ((changeDefault||replace) && access.multi && !access.configured[provider]) return fail(400,'Provider unavailable');
        if (writing || picking || selection.revision !== revision) return fail(409,'Menu changed');
        const current = ordered(routes(),picker.freeIndex);
        const profiles={...picker.profiles};
        const efforts={...picker.efforts};
        const target=current.find(r=>r.modelId===id&&r.provider===provider);
        let next,route;
        if(add||replace){
          try { route=bind(provider,id); } catch { return fail(400,'Invalid model'); }
          if (provider!=='openrouter' && !directories.listed(provider,id))
            return fail(400,'Check the provider catalog first');
          if (resolveRoute(current,route.alias)) return fail(409,'Menu changed');
          if(replace){
            // Resolve the currently advertised ID, never an old chat alias. A new
            // upstream gets its own ID so existing conversations cannot follow it.
            const index=desktopItems(routes(),picker).findIndex(item=>item.alias===selection.previous);
            if(index<0||current[index].alias===alias)return fail(400,'Invalid previous model');
            if(index===0&&selection.confirmDefault!==true)return fail(400,'Default change requires confirmation');
            next=current.with(index,route);
            delete profiles[current[index].alias];
            delete efforts[current[index].alias];
          }else next=[...current,route];
        }else if(define&&target){
          next=current;
        }else{
          next=editOrder(current,selection.action,provider,id);
          if(!next)return fail(400,'Invalid model change');
          if(selection.action==='remove'){
            delete profiles[target.alias];
            delete efforts[target.alias];
          }
        }
        if(define||replace||(add&&selection.definition!==undefined)){
          const definition=selection.definition;
          if(!definitions.includes(definition))return fail(400,'Invalid Desktop definition');
          const key=(route??target).alias;
          if(definition!==(profiles[key]?.[0]??definitions[0])){
            profiles[key]=[definition,...(profiles[key]||[]).filter(old=>old!==definition)];
          }
        }
        if(selection.effort!==undefined){
          if(!define&&!add&&!replace)return fail(400,'Invalid effort action');
          const selected=route??target;
          const options=effortOptions(selected);
          if(!options.includes(selection.effort))return fail(400,'Invalid reasoning effort');
          if(selection.effort===options[0])delete efforts[selected.alias];
          else efforts[selected.alias]=selection.effort;
        }
        writing = true;
        try {
          await saveRoutes(picker,next.filter(r=>r.alias!==alias),next.findIndex(r=>r.alias===alias),profiles,efforts);
          revision = randomUUID();
          // The menu is durable. Never tie the save response to a slow OS
          // process check, and coalesce multiple edits during that check.
          if(sync&&access.multi){
            reportDesktop({...service.desktop,status:'syncing',models:'syncing'});
            if(syncing)queued=true;
            else updateDesktop();
          }
          return json(200,menu());
        } catch { return fail(500,'Cannot save model list'); }
        finally { writing=false; }
      }
      // Browser module imports carry Origin even for same-origin GETs.
      const asset=monitor && req.method==='GET' && assets.get(path);
      if (req.headers.origin && (!asset || req.headers.origin!=='http://'+req.headers.host))
        return fail(403,'Local desktop clients only');
      if (path === '/dashboard/identity' && req.method === 'GET') {
        return json(200,{gateway:'claude-desktop-3p-gateway',port:req.socket.localPort,challenge:access.challenge?.()});
      }
      if (asset || (monitor && req.method === 'GET' && ['/dashboard/data', '/dashboard/models', '/dashboard/price', '/dashboard/config'].includes(path))) {
        if (req.headers['sec-fetch-site'] === 'cross-site') return fail(403,'Local access only');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        if (path === '/dashboard/config') {
          // Managed profiles use the same ordered mappings as automatic sync.
          // Legacy installations continue to use discovery.
          const profile = access.multi ? 'Claude-Gateway' : 'OpenRouter-Free';
          res.setHeader('Content-Disposition','attachment; filename="'+profile+'.json"');
          return json(200,{
            inferenceProvider:'gateway', inferenceCredentialKind:access.multi?'helper-script':'static',
            ...(access.multi ? {inferenceCredentialHelper:fileURLToPath(new URL('../scripts/gateway-token.cmd',import.meta.url))} : {}),
            inferenceGatewayBaseUrl:'http://'+req.headers.host, inferenceGatewayAuthScheme:'bearer',
            alwaysStartWithDefaultModel:true, inferenceModels:mappings()
          });
        }
        if (path === '/dashboard/price') {
          const id = new URL(req.url,'http://127.0.0.1').searchParams.get('model');
          if (!concreteModel(id) || !routerIds().includes(id)) return fail(400,'Model not in menu');
          // Fetch one public price without credentials or a full catalog fallback.
          try {
            return json(200,await openrouter.price(send,id,abort.signal));
          } catch { return fail(502,'Model price unavailable'); }
        }
        if (path === '/dashboard/models') {
          // Prevent old dashboards from forcing full catalog refreshes.
          if (req.url.includes('?')) return fail(400,'Reload dashboard');
          if (!catalog || Date.now()-catalog.updatedAt >= 300000) {
            pendingCatalog ??= openrouter.catalog(send).finally(()=>{ pendingCatalog = null; });
            try { catalog = await pendingCatalog; }
            catch { return fail(502,'Model catalog unavailable'); }
          }
          res.setHeader('X-Catalog-Updated-At',String(catalog.updatedAt));
          return json(200,catalog.models);
        }
        if (path === '/dashboard/data') {
          // Menu edits and desktop synchronization can change this response without
          // adding any inference records to the history.
          // A tab can lose its session when another tab unlocks. Report this
          // separately from the shared snapshot, even on a conditional 304.
          const session=req.headers['x-gateway-session'];
          if(session&&!access.hasSession(session))res.setHeader('X-Pair-Required','1');
          const debugState=debug.state();
          const tag = monitor.etag(revision+'-'+desktopVersion+'-'+debugState.version+'-'+(approvals?.version??0));
          if (tag) res.setHeader('etag', tag);
          if (tag && req.headers['if-none-match'] === tag) return res.writeHead(304).end();
          return json(200, {...monitor.snapshot(),menu:menu(),service,debug:debugState,approvalVersion:approvals?.version});
        }
        const [file,type]=asset;
        const page = await readFile(new URL('./dashboard/'+file, import.meta.url));
        res.writeHead(200, {
          'content-type': type+'; charset=utf-8', 'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'self'; img-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        });
        return res.end(page);
      }
      // The first entry is the explicitly selected default.
      if (req.method === 'GET' && path === '/v1/models') {
        const data = discovery(routes(),picker);
        return json(200,{data,has_more:false,first_id:data[0].id,last_id:data.at(-1).id});
      }
      // Reject other endpoints so the gateway cannot serve as a general HTTP proxy.
      if (req.method !== 'POST' || path !== '/v1/messages') return fail(404,'Unsupported endpoint');
      // Only message requests belong in the inference log.
      messages++;
      row = { time: new Date().toISOString(), requestId: randomUUID(), outcome: 'rejected' };
      if (access.error) return fail(503,'Gateway setup incomplete: '+access.error);
      if (!access.authorize(req.headers.authorization))
        return fail(401,access.multi?'Local gateway token required':'OpenRouter bearer key required');
      trace=debug.begin(row);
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
      const raw=Buffer.concat(chunks);
      trace?.append('request',raw);
      try { input = JSON.parse(raw.toString()); }
      catch { return fail(400,'Invalid JSON'); }
      // Validate the selected alias and messages array before calling the upstream.
      // Resolve the alias against the current local menu on every request. A removed
      // alias from an old chat must fail instead of changing its route silently.
      const route = resolveRoute(routes(),input?.model,picker.profiles);
      if (!route || !Array.isArray(input.messages)) return fail(400,'Unknown route or missing messages');
      // Forward only client-defined tools with input schemas. Reject unsupported server tools.
      if (input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.some(t=>!t?.input_schema || (t.type && t.type!=='custom')))) {
        return fail(400,'Only client-defined tools are supported');
      }
      // Route by the current conversation alias. Never send the free alias to a paid model.
      const selected = route.modelId;
      row.provider = route.provider;
      row.route = selected;
      auth = access.authorization(route.provider,req.headers.authorization);
      if (!auth) return fail(503,'No API key configured for '+route.provider);
      const question=!req.headers['x-claude-code-agent-id']&&approvals?.offer(req.headers['x-claude-code-session-id'],input);
      if(question){
        const body=pickerStream(question,input.model);
        row.localPrompt=true;
        row.stream=true;
        row.outcome='ok';
        trace?.append('response',body);
        return res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'}).end(body);
      }
      input.messages=withoutPicker(input.messages);
      if(route.provider==='openai')input=openai.desktopTurns(input);
      const provider = route.provider==='openai' ? openai.operation(input) : providers[route.provider];
      const router = route.provider === 'openrouter';
      if (!provider) return fail(400,'Provider not supported');
      const setting=picker.efforts?.[route.alias];
      const effort=requestEffort(route,setting,input);
      if(!effort)throw new Unsupported('Unsupported reasoning effort');
      const request = router ? input : directInput(input,{
        systemTurns:route.provider==='openai',
        adaptive:!!setting||/\/claude-\w+-5(?:-|$)/.test(input.model),
        deepThinking:route.provider==='deepseek'&&effort!=='none'
      });
      const body = provider.prepare(request,selected,effort);
      // Only explicitly free routes consult the quota gate. Paid requests never wait for it.
      if(monitor && router && freeRoute(selected)){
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
      // Reject redirects and cancel on disconnect or after five minutes.
      sent = true;
      // This is the resolved provider setting, never a raw client field.
      // Locally rejected requests have no outbound effort.
      row.effort=effort;
      monitor?.start(row);
      const payload=JSON.stringify(body);
      trace?.upstream(provider.endpoint,payload);
      let response = await send(provider.endpoint, {
        method:'POST', redirect:'error', signal: AbortSignal.any([abort.signal,AbortSignal.timeout(300000)]),
        // Rebuild minimal headers to exclude cookies, local hosts and arbitrary client headers.
        headers:{authorization:auth,'content-type':'application/json',
          ...(route.provider==='openai'?{}:{'anthropic-version':'2023-06-01'})},
        body: payload
      });
      if(trace)response=trace.observe('upstreamResponse',response);
      if (access.multi && !response.ok) {
        const truncated = await provider.truncation?.(response,selected);
        if (truncated) {
          row.upstreamStatus = response.status;
          // The normalized message names the route. The provider did not report a model.
          row.model = 'unknown';
        }
        if (router && response.status===429) row.rateLimit = await openrouter.rateLimit(response,selected);
        else if (!response.bodyUsed) {
          if(trace)await trace.drainError(response);
          else await response.body?.cancel();
        }
        response = truncated ?? failure(response.status,response.headers.get('retry-after'));
      } else if (!router) response = await provider.adapt(response,request,effort);
      else if (access.multi && /^text\/event-stream/i.test(response.headers.get('content-type')))
        response = messageStream(response.body,events=>events);
      // Keep the JSON or SSE media type. Decompression may invalidate the original length.
      if(trace)response=trace.observe('response',response);
      row.outcome = response.ok ? 'ok' : 'error';
      if(response.status===429){
        row.status=429;
        row.rateLimit ??= 'unknown';
      }
      if (router) row.generationId = generationId(response.headers.get('x-generation-id'));
      const headers = {'content-type':response.headers.get('content-type') || 'application/json','cache-control':'no-store'};
      // Let the client decide when to retry to avoid spending extra quota.
      if (response.headers.has('retry-after')) headers['retry-after']=response.headers.get('retry-after');
      res.writeHead(response.status,headers);
      if (!response.body) return res.end();
      // Respect downstream backpressure while forwarding response chunks as they arrive.
      // Use the actual response type. A streaming request can receive a JSON error.
      const streaming = /^text\/event-stream/i.test(headers['content-type']);
      row.stream = streaming;
      await pipeline(Readable.fromWeb(response.body), observeResponse(row, streaming, start, router && freeRoute(selected)), res);
    } catch (error) {
      if (!sent && error instanceof Unsupported) return fail(400,error.message);
      if (row) row.outcome = res.destroyed ? 'interrupted' : 'error';
      // Once streaming starts, terminate failed responses without appending an error object.
      // Hide upstream error details when headers have not been sent.
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) fail(502,'Provider connection failed or timed out');
    } finally {
      if (row) messages--;
      if (row && (log || monitor)) {
        row.duration = Math.round(performance.now() - start);
        row.status = res.headersSent ? res.statusCode : null;
        trace?.finish();
        if(!row.localPrompt)await track(finalize(row, sent, auth));
      }
    }
  });
  server.once('close',debug.shutdown);
  if(approvals){
    server.once('listening',()=>approvals.listen(server.address().port));
    server.once('close',approvals.close);
  }
  server.once('close',()=>clearTimeout(retry));
  if(sync)server.once('gatewayReady',updateDesktop);
  else service.desktop={status:'unsupported'};
  return server;
}

// Bind only when executed directly so imports never claim the active port.
// Listen on IPv4 loopback only. Use 127.0.0.1 in Claude Desktop.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const previous=Number(process.argv.find(arg=>arg.startsWith('--restart-from='))?.split('=')[1]);
    const picker = await loadRoutes();
    const access = credentials(picker,process.env);
    const desktop = process.platform==='win32' && !access.error ? desktopManager({multi:access.multi}) : null;
    const server = bridge(fetch,null,await createMonitor(),picker,desktop,access,undefined,
      fileURLToPath(new URL('../config/',import.meta.url)));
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
      exec(`start "" "${dashboard}"`, { windowsHide: true, env:childEnvironment() }, error => {
        if (error) console.warn(`Could not open the browser. Open ${dashboard} manually.`);
      });
    } else {
      console.log(started
        ? `${dashboard}  |  Default: ${discovery(entries(picker),picker)[0].display_name}  |  Ctrl+C to stop`
        : 'Claude Gateway is already running at '+dashboard);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
