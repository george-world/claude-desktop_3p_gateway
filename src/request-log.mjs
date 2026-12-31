import { setTimeout as delay } from 'node:timers/promises';
import { Transform } from 'node:stream';

// Record only a category. Error text and provider metadata can contain sensitive details.
export function classify429(event,free){
  const error=event?.error??event;
  const metadata=error?.metadata??{};
  const reason=[error?.message,error?.type,error?.code,metadata.limit_source,metadata.reason]
    .filter(value=>typeof value==='string').join(' ').replace(/[_-]/g,' ');
  // Provider errors can quote their own daily limits. Give provider attribution
  // precedence over words that would otherwise imply account exhaustion.
  if(metadata.provider_name||metadata.provider||/upstream|provider returned error/i.test(reason))return 'provider';
  if(free && /\b(daily|per day|requests?\/day|rpd)\b/i.test(reason))return 'daily';
  if(/\b(per (?:1 )?min(?:ute)?|requests?\/min(?:ute)?|rpm|tpm)\b/i.test(reason))return 'minute';
  return 'unknown';
}

// Output counts in message_delta are cumulative. Include cache reads and writes in the input count.
function usage(row, data) {
  // Use reported costs only. Current prices cannot reconstruct historical charges.
  if (Number.isFinite(data?.cost) && data.cost >= 0) row.cost = data.cost;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  if (valid(data?.input_tokens)) {
    const total = [data.input_tokens, data.cache_read_input_tokens, data.cache_creation_input_tokens]
      .filter(valid).reduce((sum, n) => sum + n, 0);
    // Later events may omit cache counters. Preserve the largest observed total.
    row.input = Math.max(row.input ?? 0, total);
  }
  if (valid(data?.output_tokens)) row.output = data.output_tokens;
}

// Accept only provider/model IDs as resolved models and ignore arbitrary text.
function modelName(value) {
  if (typeof value !== 'string' || value.length > 200 || /(?:^|\/)sk-|sk-or-/i.test(value)) return;
  if (/^(openrouter|openrouter-free)\//i.test(value)) return;
  if (/^[\w.-]+\/[\w.:@+/-]+$/.test(value)) return value;
}

// The ID can enter both a log record and a lookup URL. Restrict its shape and size.
export function generationId(value) {
  return typeof value === 'string' && /^gen-[\w-]{1,150}$/.test(value) ? value : undefined;
}

// Look up missing model or cost metadata after success. Recent requests may not be indexed yet.
// This GET does not generate another completion or block the response to Claude.
export async function lookupGeneration(row, auth, send, shutdown = new AbortController().signal) {
  // Budget includes backoff and response bodies. Stop interrupts even a retry
  // sleep so an optional lookup cannot keep the old process alive.
  const budget = AbortSignal.any([shutdown, AbortSignal.timeout(10000)]);
  const id = row.generationId;
  for (const wait of [0, 1500, 3500]) {
    if (wait) await delay(wait, undefined, {signal:budget});
    budget.throwIfAborted();
    const response = await send('https://openrouter.ai/api/v1/generation?id=' + encodeURIComponent(id), {
      headers: { authorization: auth }, redirect: 'error', signal: AbortSignal.any([budget, AbortSignal.timeout(4000)])
    });
    if (!response.ok) {
      await response.body?.cancel();
      // Indexing can lag behind generation. Other errors end the lookup immediately.
      if (response.status === 404) continue;
      break;
    }
    const data = (await response.json()).data;
    row.model ??= modelName(data?.model);
    if (Number.isFinite(data?.total_cost) && data.total_cost >= 0) row.cost = data.total_cost;
    if (row.model) return;
  }
}

// Observe bytes without rewriting them. Bound JSON storage and parse SSE event by event.
// Isolate partial frames and identifiers across concurrent requests.
export function observeResponse(row, streaming, start = performance.now(), free = false) {
  let pending = '';
  const decoder = new TextDecoder();
  const limit = 1024 * 1024;
  let overflow = false;

  // Skip frames that cannot be parsed. The caller still forwards the original bytes.
  function inspect(text) {
    try {
      const event = JSON.parse(text);
      if(row.status===429){
        if(!row.rateLimit||row.rateLimit==='unknown')row.rateLimit=classify429(event,free);
        return;
      }
      if (event?.type === 'error') row.outcome = 'error';
      if (streaming && event?.type === 'message_delta') usage(row, event.usage);
      // Heartbeat and message headers arrive before content and must not set first latency.
      if (streaming && event?.type === 'content_block_delta' && row.first == null) {
        row.first = Math.round(performance.now() - start);
      }
      if (streaming && event?.type !== 'message_start') return;
      const message = streaming ? event.message : event;
      usage(row, message?.usage);
      if (row.provider && row.provider!=='openrouter') {
        const id = message?.model;
        if (typeof id==='string' && /^(gpt-|deepseek-)[a-z0-9.-]{1,100}$/i.test(id) && !/sk-/i.test(id))
          row.model ??= id;
      } else {
        row.generationId ??= generationId(message?.id);
        row.model ??= modelName(message?.model);
      }
    } catch {
      // Ignore heartbeat, end markers and nonstandard frames without disrupting forwarding.
    }
  }

  // JSON needs one complete document. SSE can release completed events while
  // holding just the unfinished suffix for the next chunk.
  function consume(text, end = false) {
    if (!streaming) {
      if (overflow) return;
      if (pending.length + text.length > limit) {
        overflow = true;
        pending = '';
        return;
      }
      pending += text;
      if (end) inspect(pending);
      return;
    }
    // A chunk can contain multiple events or only part of one event.
    // Decode before splitting so both multi-byte characters and CRLF
    // boundaries can span chunks without changing the forwarded stream.
    const events = (pending + text).split(/\r?\n\r?\n/);
    pending = end ? '' : events.pop();
    for (const block of events) {
      if (!overflow && block.length <= limit) {
        const data = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (data && data !== '[DONE]') inspect(data);
      }
      overflow = false;
    }
    if (pending.length > limit) {
      overflow = true;
      // A four-byte CRLF/CRLF separator may be missing only its final byte.
      pending = pending.slice(-3);
    }
  }

  return new Transform({
    transform(chunk, encoding, done) {
      consume(decoder.decode(chunk, { stream: true }));
      done(null, chunk);
    },
    flush(done) {
      consume(decoder.decode(), true);
      done();
    }
  });
}
