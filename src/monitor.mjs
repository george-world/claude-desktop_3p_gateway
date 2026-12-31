import { mkdir, readFile, appendFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

const dayMs=86400000;
// Only explicit free aliases share this gate. Pricing metadata can change independently.
export const freeRoute=id=>id==='openrouter/free'||id?.endsWith(':free');
// All persisted times and reset boundaries use Unix milliseconds.
export const resetAt=at=>at-at%dayMs+dayMs;

// Keep only numeric counters. Cross-day and inconsistent responses cannot block a request.
function counters(source,at){
  const {limit,used,remaining=limit-used}=source??{};
  if(![limit,used,remaining,at].every(Number.isSafeInteger)||limit<=0||used<0||
     Math.max(0,remaining)!==Math.max(0,limit-used))return null;
  return {limit,used,remaining:Math.max(0,remaining),at};
}

// Serialize writes and rotation across both log files, bounded to 512 KiB in total.
export async function createMonitor(dir = fileURLToPath(new URL('../logs/', import.meta.url)), limit = 256 * 1024) {
  const file = join(dir, 'requests.jsonl');
  const previous = join(dir, 'previous.jsonl');
  await mkdir(dir, { recursive: true });
  // Recover each complete record separately. Account for every on-disk byte,
  // including skipped rows, when deciding whether the next append must rotate.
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
    // Keep damaged bytes for diagnosis. Separate the next record even if the
    // last line was valid JSON but lost its newline during a power failure.
    return { rows, size: Buffer.byteLength(raw), needsBreak: !!raw && !raw.endsWith('\n') };
  }
  let current = await load(file);
  let older = await load(previous);
  // Log appends, rotation and snapshot writes share one queue. A rejected write
  // must be handled locally so the next operation can still run.
  let pending = Promise.resolve();
  const quotaFile=join(dir,'free-quota.json');
  let quota = null;
  try{
    const saved=JSON.parse(await readFile(quotaFile,'utf8'));
    if(saved.at<=Date.now() && resetAt(saved.at)>Date.now())quota=counters(saved,saved.at);
  }catch{ /* A missing or damaged display snapshot is never a reason to block a request. */ }
  // The disk snapshot is for display only. Scope enforcement to the requesting credential in memory.
  const salt=randomBytes(32);
  const fingerprint=auth=>createHmac('sha256',salt).update(auth).digest('hex');
  const accounts=new Map();
  let warning = false;
  let quotaError = false;
  // This controller belongs to one gateway instance. Stop cancels outstanding
  // quota reads before a replacement process opens the same snapshot file.
  const shutdown = new AbortController();
  let sequence = 0;
  const active = new Map();
  // Use versions to avoid retransmitting unchanged history on every poll.
  const epoch = randomUUID();
  let version = 0;

  // Use credentials briefly after a client request. Dashboard polling reads only local snapshots.
  function refresh(auth, send) {
    if (shutdown.signal.aborted) return Promise.resolve(null);
    const ticket = ++sequence;
    const key=fingerprint(auth);
    const account=accounts.get(key)??{};
    // Bound the number of credential fingerprints retained for the life of the process.
    if(accounts.size>=64&&!accounts.has(key))accounts.delete(accounts.keys().next().value);
    accounts.set(key,account);
    account.ticket=ticket;
    // Publish the promise before a synchronous transport failure can clear it.
    account.pending=Promise.resolve().then(()=>readQuota(auth,send,ticket,account));
    return account.pending;
  }

  // Paid traffic cannot consume the free allowance. Reuse a recent reading
  // for this credential only, and never carry it over the UTC day boundary.
  function afterRequest(auth,send,isFree) {
    const account = accounts.get(fingerprint(auth));
    if (!account) return refresh(auth,send);
    if (!isFree) {
      if (account.pending) return account.pending;
      const now = Date.now();
      const at = account.quota?.at;
      if (at <= now && now - at < 30000 && now < resetAt(at)) {
        return Promise.resolve(account.quota);
      }
    }
    if (!account.pending) return refresh(auth,send);

    // A read already in flight may predate this completion. Share a single
    // follow-up across the burst, releasing its slot when the next read starts.
    account.trailing ??= account.pending.then(() => {
      account.trailing = null;
      return refresh(auth,send);
    });
    return account.trailing;
  }

  // Timestamp the start of the lookup. Discard a reply crossing midnight because
  // its counters could belong to either UTC day.
  async function readQuota(auth,send,ticket,account){
    const at=Date.now();
    try {
      const response = await send('https://openrouter.ai/api/v1/key', {
        headers: { authorization: auth }, redirect: 'error', signal: AbortSignal.any([shutdown.signal,AbortSignal.timeout(5000)])
      });
      if (!response.ok) { await response.body?.cancel(); throw Error(); }
      const daily=counters((await response.json()).data?.free_model_daily_requests,at);
      if(!daily||resetAt(at)<=Date.now())throw Error();
      // Per-key ordering controls enforcement. Global ordering only chooses
      // which account snapshot is displayed by this single local dashboard.
      if(account.ticket===ticket)account.quota=daily;
      if(ticket===sequence){
        quota=daily;
        quotaError=false;
        pending=pending.then(()=>writeFile(quotaFile,JSON.stringify(daily),{mode:0o600}))
          .catch(()=>{warning=true});
      }
      return daily;
    } catch {
      // Keep the last readable display snapshot on failure, but clear the affected
      // credential's enforcement state so OpenRouter can decide the next request.
      if(ticket===sequence)quotaError=true;
      if(account.ticket===ticket)account.quota=null;
      return null;
    } finally {
      if(account.ticket===ticket)account.pending=null;
      version++;
    }
  }

  async function freeReset(auth,send) {
    const key = fingerprint(auth);
    let account = accounts.get(key);
    const now = Date.now();
    const savedZero = !account && quota?.remaining === 0 && resetAt(quota.at) > now;
    const previous = account?.quota;
    const staleZero = previous?.remaining === 0 && resetAt(previous.at) > now
      && now - previous.at >= 300000;

    // Revalidate a saved or stale zero with this key. Concurrent callers join
    // the same read, including a trailing refresh scheduled during the wait.
    if (!account?.pending && !account?.trailing && (savedZero || staleZero)) {
      await refresh(auth,send);
      account = accounts.get(key);
    }
    // Tickets protect the cache even if replies arrive out of order. Read
    // the winning value instead of trusting the promise we first waited on.
    while (account?.trailing || account?.pending) {
      await (account.trailing ?? account.pending);
      account = accounts.get(key);
    }
    const daily = account?.quota;
    if (daily?.remaining === 0 && resetAt(daily.at) > Date.now()) return resetAt(daily.at);
    return null;
  }

  // Queue one final record after optional metadata lookups. The returned promise
  // settles after the write attempt and cache invalidation.
  function finish(row) {
    const line = JSON.stringify(row);
    console.log(line);
    pending = pending.then(async () => {
      const bytes = Buffer.byteLength(line) + 1;
      if (bytes > limit) throw Error('Record too large');
      const separator = current.needsBreak ? '\n' : '';
      if (current.size + separator.length + bytes > limit) {
        await rename(file, previous);
        older = current;
        current = { rows: [], size: 0 };
      }
      // Rotation starts a fresh file, so the separator belongs only to the old one.
      const prefix = current.needsBreak ? separator : '';
      await appendFile(file, prefix + line + '\n', { mode: 0o600 });
      current.needsBreak = false;
      current.size += bytes + prefix.length;
      // Replace the in-memory preview only once the durable row is visible.
      active.delete(row.requestId);
      current.rows.push(row);
      warning = false;
    }).catch(() => {
      active.delete(row.requestId);
      warning = true;
      console.error('Cannot write request history');
    })
      .finally(() => { version++; });
    return pending;
  }

  // Return display fields only. Exclude headers, generation IDs and model responses.
  function snapshot() {
    // A row with a duration has finished forwarding and may still be awaiting
    // metadata. Only rows without a final duration should appear as running.
    const rows = [...active.values(), ...current.rows, ...older.rows].map(row => ({
      time: row.time, model: row.model, status: row.status, input: row.input, output: row.output,
      outcome: active.has(row.requestId) && row.duration == null ? 'running' : row.outcome, duration: row.duration,
      provider:row.provider ?? (row.route ? 'openrouter' : undefined),
      first: row.first, stream: row.stream, cost: row.cost, route: row.route, effort: row.effort,
      rateLimit: row.rateLimit, local: row.local, upstreamStatus: row.upstreamStatus
    })).sort((a,b) => b.time.localeCompare(a.time));
    return { rows, quota, quotaError, warning, bytes: current.size + older.size, cap: limit * 2 };
  }
  // Model changes must invalidate snapshots even when they do not generate log entries.
  // Active rows can change between chunks without a disk write. Disable conditional
  // responses until the final records have been published.
  const etag = (revision = '') => active.size ? null : '"' + epoch + '-' + version + '-' + revision + '"';
  return {
    directory:dir,
    start: row => active.set(row.requestId, row),
    finish, refresh, afterRequest, freeReset, snapshot, etag,
    cancelRefresh: () => shutdown.abort(),
    drain: () => pending
  };
}
