import { concreteModel } from '../routes.mjs';
import { classify429, lookupGeneration } from '../request-log.mjs';
import { freeRoute, resetAt } from '../monitor.mjs';

export const endpoint = 'https://openrouter.ai/api/v1/messages';

export { messagesBody as prepare } from './messages.mjs';

// Keep only the quota category. Embedded diagnostics may echo the upstream credential.
export async function rateLimit(response, route) {
  if (!response.body) return 'unknown';
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 65536) return 'unknown';
      chunks.push(chunk);
    }
    return classify429(JSON.parse(Buffer.concat(chunks).toString()),freeRoute(route));
  } catch { return 'unknown'; }
}

export async function catalog(send) {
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

export async function price(send,id,signal) {
  const response = await send('https://openrouter.ai/api/v1/model/'+id, {
    redirect:'error', cache:'no-store', signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])
  });
  if (!response.ok) { await response.body?.cancel(); throw Error(); }
  const {data} = await response.json();
  const {prompt:input,completion:output} = data?.pricing || {};
  const valid = n => (typeof n==='string' || typeof n==='number') && String(n).trim()!=='' && Number.isFinite(Number(n)) && Number(n)>=0;
  if (data?.id!==id || !valid(input) || !valid(output)) throw Error();
  return {id,input,output,at:Date.now()};
}

// Only this provider supports quota refresh and post-response generation lookups.
export async function account(row, auth, send, monitor, track, signal) {
  if (monitor) {
    const refresh = track(monitor.afterRequest(auth,send,freeRoute(row.route)));
    if (row.status===429 && freeRoute(row.route) && row.rateLimit==='unknown') {
      const daily=await refresh;
      if (daily?.remaining===0 && daily.at<resetAt(Date.parse(row.time))) row.rateLimit='daily';
    }
  }
  if (row.generationId && row.outcome === 'ok' && (!row.model || (row.route !== 'openrouter/free' && row.cost == null))) {
    try { await lookupGeneration(row, auth, send, signal); }
    catch { /* The original inference completed. Do not retry it. */ }
  }
}
