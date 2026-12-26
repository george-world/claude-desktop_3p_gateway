import { mkdir, readFile, appendFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

// Serialize writes and rotation across both log files, bounded to 512 KiB in total.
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
      } catch { /* Skip truncated records left by interrupted writes. */ }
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
  // Use versions to avoid retransmitting unchanged history on every poll.
  const epoch = randomUUID();
  let version = 0;

  // Use credentials briefly after a client request. Dashboard polling reads only local snapshots.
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

  // Return display fields only. Exclude headers, generation IDs and model responses.
  function snapshot() {
    const rows = [...active.values(), ...current.rows, ...older.rows].map(row => ({
      time: row.time, model: row.model, status: row.status, input: row.input, output: row.output,
      outcome: active.has(row.requestId) ? 'running' : row.outcome, duration: row.duration,
      first: row.first, stream: row.stream, cost: row.cost, route: row.route
    })).sort((a,b) => b.time.localeCompare(a.time));
    return { rows, quota, quotaError, warning, bytes: current.size + older.size, cap: limit * 2 };
  }
  // Model changes must invalidate snapshots even when they do not generate log entries.
  const etag = (revision = '') => active.size ? null : '"' + epoch + '-' + version + '-' + revision + '"';
  return { start: row => active.set(row.requestId, row), finish, refresh, snapshot, etag };
}
