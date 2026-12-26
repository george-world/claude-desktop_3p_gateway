import { mkdir, readFile, appendFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

// 单写入队列保证并发完成时也不会同时轮转。两份文件合计最多 512 KiB。
export async function createMonitor(dir = fileURLToPath(new URL('../logs/', import.meta.url)), limit = 256 * 1024) {
  const file = join(dir, 'requests.jsonl');
  const previous = join(dir, 'previous.jsonl');
  await mkdir(dir, { recursive: true });
  async function load(path) {
    let raw;
    try { raw = await readFile(path, 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return { rows: [], size: 0 }; throw e; }
    const rows = [];
    for (const line of raw.split('\n')) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (row?.requestId && Number.isFinite(Date.parse(row.time))) rows.push(row);
      } catch { /* 断电留下的残行不影响其他历史记录。 */ }
    }
    return { rows, size: Buffer.byteLength(raw) };
  }
  let current = await load(file);
  let older = await load(previous);
  let pending = Promise.resolve();
  let quota = null;
  let warning = false;
  let quotaError = false;
  let sequence = 0;
  const active = new Map();
  // 空闲轮询仅比较版本，避免每两秒重新传输整份历史。
  const epoch = randomUUID();
  let version = 0;

  // 仅在客户端发起请求后短暂使用其凭据。Dashboard 的统计轮询只读取本地快照。
  async function refresh(auth, send) {
    const ticket = ++sequence;
    try {
      const response = await send('https://openrouter.ai/api/v1/key', {
        headers: { authorization: auth }, redirect: 'error', signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) { await response.body?.cancel(); throw Error(); }
      const daily = (await response.json()).data?.free_model_daily_requests;
      if (!Number.isSafeInteger(daily?.limit) || !Number.isSafeInteger(daily.used)) throw Error();
      if (ticket !== sequence) return;
      quota = { limit: daily.limit, used: daily.used, at: Date.now(),
        remaining: Math.max(0, Number.isSafeInteger(daily.remaining) ? daily.remaining : daily.limit - daily.used) };
      quotaError = false;
    } catch { if (ticket === sequence) quotaError = true; }
    finally { version++; }
  }

  function finish(row) {
    active.delete(row.requestId);
    const line = JSON.stringify(row);
    console.log(line);
    pending = pending.then(async () => {
      const bytes = Buffer.byteLength(line) + 1;
      if (bytes > limit) throw Error('Record too large');
      if (current.size + bytes > limit) {
        await rename(file, previous);
        older = current;
        current = { rows: [], size: 0 };
      }
      await appendFile(file, line + '\n', { mode: 0o600 });
      current.size += bytes;
      current.rows.push(row);
      warning = false;
    }).catch(() => { warning = true; console.error('Cannot write request history'); })
      .finally(() => { version++; });
    return pending;
  }

  // 浏览器仅获得展示所需的字段，不返回请求头、生成 ID 或模型回复。
  function snapshot() {
    const rows = [...active.values(), ...current.rows, ...older.rows].map(row => ({
      time: row.time, model: row.model, status: row.status, input: row.input, output: row.output,
      outcome: active.has(row.requestId) ? 'running' : row.outcome, duration: row.duration,
      first: row.first, stream: row.stream, cost: row.cost, route: row.route
    })).sort((a,b) => b.time.localeCompare(a.time));
    return { rows, quota, quotaError, warning, bytes: current.size + older.size, cap: limit * 2 };
  }
  // 模型增删不写推理历史，仍需让其他标签页的旧快照失效。
  const etag = (revision = '') => active.size ? null : '"' + epoch + '-' + version + '-' + revision + '"';
  return { start: row => active.set(row.requestId, row), finish, refresh, snapshot, etag };
}
