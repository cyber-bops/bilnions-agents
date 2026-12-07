import type { Deps } from './env'

// Durable job queue (Phase C). Postgres is the queue: one open job per
// (run, kind), claimed with a lease. Cloudflare Queues could replace the
// consumer later behind these functions. This module is SQL only and imports
// nothing from the runner, so the runner can enqueue without a cycle.

export const RUN_TURN = 'run_turn'
// A run whose heartbeat is newer than this is considered alive.
// Default only: the live value comes from recoveryConfig (RUN_STALE_SECONDS).
export const STALE_MS = 60_000
export const CLAIM_LEASE_MS = 5 * 60_000
const BACKOFF_BASE_MS = 30_000
const BACKOFF_MAX_MS = 10 * 60_000

export type Job = { id: number; run_id: number | null; kind: string; attempts: number; locked_until: Date }

// Idempotent: a second call for the same open job only brings its
// available_at forward, never creates a duplicate.
export async function enqueue(d: Deps, ws: string, runId: number, opts: { kind?: string; delayMs?: number } = {}): Promise<void> {
  const at = new Date(d.now().getTime() + (opts.delayMs ?? 0))
  await d.sql(
    `insert into job_queue (workspace_id, run_id, kind, available_at) values ($1, $2, $3, $4)
     on conflict (run_id, kind) where completed_at is null
     do update set available_at = least(job_queue.available_at, excluded.available_at)`,
    [ws, runId, opts.kind ?? RUN_TURN, at])
}

// Claims at most `limit` due jobs. Two callers can never claim the same job.
// Jobs that used up their attempts without completing (a crashed consumer)
// are dead-lettered first, so they are visible and cannot block a re-enqueue.
export async function claimJobs(d: Deps, ws: string, limit: number, leaseMs = CLAIM_LEASE_MS): Promise<Job[]> {
  const now = d.now()
  await d.sql(
    `update job_queue set completed_at = $2, locked_until = null, last_error = coalesce(last_error, 'Gave up after the maximum number of attempts')
      where workspace_id = $1 and completed_at is null and attempts >= max_attempts and (locked_until is null or locked_until < $2)`,
    [ws, now])
  const rows = await d.sql<{ id: number; run_id: number | null; kind: string; attempts: number; locked_until: Date }>(
    `update job_queue set locked_until = $3, attempts = attempts + 1
      where id in (
        select id from job_queue
         where workspace_id = $1 and completed_at is null and available_at <= $2
           and (locked_until is null or locked_until < $2) and attempts < max_attempts
         order by available_at, id limit $4 for update skip locked)
      returning id, run_id, kind, attempts, locked_until`,
    [ws, now, new Date(now.getTime() + leaseMs), Math.max(1, Math.min(limit, 50))])
  return rows.map((r) => ({ id: Number(r.id), run_id: r.run_id == null ? null : Number(r.run_id), kind: r.kind, attempts: Number(r.attempts), locked_until: new Date(r.locked_until) }))
}

// Renew only the lease currently owned by this consumer.
export async function renewJob(d: Deps, ws: string, id: number, currentLease: Date, leaseMs = CLAIM_LEASE_MS): Promise<Date | null> {
  const next = new Date(d.now().getTime() + leaseMs)
  const rows = await d.sql<{ locked_until: Date }>(
    `update job_queue set locked_until = $4
      where workspace_id = $1 and id = $2 and completed_at is null and locked_until = $3
      returning locked_until`,
    [ws, id, currentLease, next])
  return rows.length ? new Date(rows[0].locked_until) : null
}

export async function completeJob(d: Deps, ws: string, id: number, lease?: Date): Promise<void> {
  await d.sql(
    `update job_queue set completed_at = $3, locked_until = null
      where workspace_id = $1 and id = $2 and completed_at is null
        and ($4::timestamptz is null or locked_until = $4)`,
    [ws, id, d.now(), lease ?? null])
}

// The job made progress but is not finished: unlock it and reset its attempts.
export async function releaseJob(d: Deps, ws: string, id: number, delayMs = 0, lease?: Date): Promise<void> {
  await d.sql(
    `update job_queue set locked_until = null, attempts = 0, available_at = $3
      where workspace_id = $1 and id = $2 and completed_at is null
        and ($4::timestamptz is null or locked_until = $4)`,
    [ws, id, new Date(d.now().getTime() + delayMs), lease ?? null])
}

export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS)
}

// The attempt failed. Retry later with backoff, or dead-letter at max_attempts.
export async function failJob(d: Deps, ws: string, id: number, error: string, lease?: Date): Promise<void> {
  const now = d.now()
  const [j] = await d.sql<{ attempts: number }>(
    `select attempts from job_queue where workspace_id = $1 and id = $2
      and completed_at is null and ($3::timestamptz is null or locked_until = $3)`,
    [ws, id, lease ?? null])
  if (!j) return
  const wait = backoffMs(Number(j.attempts))
  await d.sql(
    `update job_queue set last_error = left($3, 500), locked_until = null, available_at = $4,
            completed_at = case when attempts >= max_attempts then $5::timestamptz else null end
      where workspace_id = $1 and id = $2 and completed_at is null
        and ($6::timestamptz is null or locked_until = $6)`,
    [ws, id, error, new Date(now.getTime() + wait), now, lease ?? null])
}
