import type { Deps } from './env'

// True cancellation (Phase C item 4).
//
// The flag is the run row itself: a run is "active" for a turn only while its
// status is 'running' AND its attempt is the one that turn claimed. Pressing
// Stop, a timeout failure, or a newer Worker taking the run all change one of
// the two, so a turn that is no longer active must not cause any further side
// effect. Three layers use that one fact:
//   1. between tools, renewLease() both renews the lease and says whether the turn is still active;
//   2. every write that creates a contact, an approval or a memory is a single
//      statement gated on the same condition, so a stop that lands between
//      the check and the write cannot be overtaken;
//   3. an AbortSignal lets the turn stop waiting for a slow tool at once.

export class Cancelled extends Error {
  constructor() { super('The run was stopped, so nothing more was saved.') }
}

export async function isActive(d: Deps, ws: string, runId: number, attempt: number): Promise<boolean> {
  const rows = await d.sql(`select 1 from runs where workspace_id = $1 and id = $2 and attempt = $3 and status = 'running'`, [ws, runId, attempt])
  return rows.length > 0
}

// Heartbeat and lease renewal in one statement. A long turn keeps its lock
// while it works, so the cron does not start a second turn beside it. Returns
// false when the turn is no longer active (stopped, failed, or superseded).
export async function renewLease(d: Deps, ws: string, runId: number, attempt: number, lockSec: number): Promise<boolean> {
  const now = d.now()
  const rows = await d.sql(
    `update runs set heartbeat_at = $4, touched_at = $4, lock_until = $5
      where workspace_id = $1 and id = $2 and attempt = $3 and status = 'running' returning id`,
    [ws, runId, attempt, now, new Date(now.getTime() + lockSec * 1000)])
  return rows.length > 0
}

// Stops waiting for `p` when the signal aborts. `p` itself cannot be killed,
// so anything it writes must be gated (layer 2); its late rejection is absorbed.
export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  p.catch(() => {})
  if (signal.aborted) return Promise.reject(new Cancelled())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Cancelled())
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v) },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e) })
  })
}

// Polls the run while a turn is in flight and aborts `ctl` as soon as the turn
// stops being active. Returns a function that ends the watch.
//
// With `lease`, the same poll also keeps the turn's lock alive (at most every
// `lease.everyMs`). Without it, a turn longer than the lock (a slow model call
// and a batch of slow tools can pass 90s) lost its lock to the cron, which then
// started a second turn; the first turn's answer was thrown away when it tried
// to save, after its tokens were already spent.
export function watchCancel(d: Deps, ws: string, runId: number, attempt: number, ctl: AbortController, everyMs = 2000, lease?: { lockSec: number; everyMs: number }): () => void {
  let busy = false, done = false, renewedAt = Date.now()
  const t = setInterval(async () => {
    if (busy || done) return
    busy = true
    try {
      const renew = lease && Date.now() - renewedAt >= lease.everyMs
      const active = renew ? await renewLease(d, ws, runId, attempt, lease!.lockSec) : await isActive(d, ws, runId, attempt)
      if (renew) renewedAt = Date.now()
      if (!active) { ctl.abort(); done = true; clearInterval(t) }
    } catch (e) { console.error('cancel watch failed', e) } finally { busy = false }
  }, everyMs)
  return () => { done = true; clearInterval(t) }
}

// Discovery jobs a run started must not keep saving contacts after it is stopped.
export async function cancelRunWork(d: Deps, ws: string, runId?: number): Promise<number> {
  const set = `update discovery_jobs set status = 'cancelled', error = 'Cancelled because the run was stopped.', updated_at = $2, finished_at = coalesce(finished_at, $2)
      where workspace_id = $1 and status in ('queued', 'running', 'paused')`
  const rows = runId == null
    ? await d.sql(`${set} and run_id in (select id from runs where workspace_id = $1 and status = 'stopped') returning id`, [ws, d.now()])
    : await d.sql(`${set} and run_id = $3 returning id`, [ws, d.now(), runId])
  return rows.length
}
