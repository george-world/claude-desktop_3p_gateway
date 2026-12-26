import { setTimeout as delay } from 'node:timers/promises';
import { Transform } from 'node:stream';

// message_delta 的输出量是累计值，不能逐帧相加。输入包含缓存读取和写入。
function usage(row, data) {
  // 请求费用只取上游报告值，不能用 Dashboard 的当前参考价推算历史账单。
  if (Number.isFinite(data?.cost) && data.cost >= 0) row.cost = data.cost;
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  if (valid(data?.input_tokens)) {
    const total = [data.input_tokens, data.cache_read_input_tokens, data.cache_creation_input_tokens]
      .filter(valid).reduce((sum, n) => sum + n, 0);
    row.input = Math.max(row.input ?? 0, total);
  }
  if (valid(data?.output_tokens)) row.output = data.output_tokens;
}

// 路由名不代表实际模型。只接受形如供应商/模型的标识，忽略任意文本。
function modelName(value) {
  if (typeof value !== 'string' || value.length > 200 || /sk-or-/i.test(value)) return;
  if (/^(openrouter|openrouter-free)\//i.test(value)) return;
  if (/^[\w.-]+\/[\w.:@+/-]+$/.test(value)) return value;
}

export function generationId(value) {
  return typeof value === 'string' && /^gen-[\w-]{1,150}$/.test(value) ? value : undefined;
}

// 在成功响应缺少实际模型或指定模型费用时查元数据。刚结束的请求可能尚未入库。
// 此 GET 不会重新生成对话，也不应阻塞给 Claude 的回复。
export async function lookupGeneration(row, auth, send) {
  const id = row.generationId;
  for (const wait of [0, 1500, 3500]) {
    if (wait) await delay(wait);
    const response = await send('https://openrouter.ai/api/v1/generation?id=' + encodeURIComponent(id), {
      headers: { authorization: auth }, redirect: 'error', signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) continue;
      break;
    }
    const data = (await response.json()).data;
    row.model ??= modelName(data?.model);
    if (Number.isFinite(data?.total_cost) && data.total_cost >= 0) row.cost = data.total_cost;
    if (row.model) return;
  }
}

// 同步旁读响应，原始字节不改写。普通 JSON 只缓存有限长度，流式响应逐事件解析。
// 每次调用独立保存分块状态，避免并发请求之间串用模型和生成 ID。
export function observeResponse(row, streaming, start = performance.now()) {
  let pending = '';
  const decoder = new TextDecoder();
  const limit = 1024 * 1024;
  let overflow = false;

  function inspect(text) {
    try {
      const event = JSON.parse(text);
      if (event?.type === 'error') row.outcome = 'error';
      if (streaming && event?.type === 'message_delta') usage(row, event.usage);
      if (streaming && event?.type === 'content_block_delta' && row.first == null) {
        row.first = Math.round(performance.now() - start);
      }
      if (streaming && event?.type !== 'message_start') return;
      const message = streaming ? event.message : event;
      usage(row, message?.usage);
      row.generationId ??= generationId(message?.id);
      row.model ??= modelName(message?.model);
    } catch {
      // 心跳、结束标记及非标准响应不应影响原始转发。
    }
  }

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
    // 一个事件可能跨多个网络块，一个块也可能包含多个事件。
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
