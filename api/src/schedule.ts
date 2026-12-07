import { CLAIM_LEASE_MS, renewJob } from './queue'
import { cancelRunTask, recoverRunTask } from './run-task'
import type { Deps } from './env'
import { lagos, LAGOS_OFFSET_MIN } from './util'
import { startRun, execute, advance } from './runner'
import { recoverSending } from './approvals'
import { cleanupExpired } from './retention'
import { enqueue, claimJobs, completeJob, releaseJob, failJob, RUN_TURN } from './queue'
import { cancelRunWork } from './cancel'
import { recoveryConfig } from './recovery'
import { resolveBudget } from './budget'
import { recordEvent } from './events'

// Schedules are the presets the dashboard offers, read in Lagos time:
//   "Only when I ask", "Every day at 09:00", "Weekdays at 08:30", "Mondays at 10:00"
// The cron fires every 2 minutes; a schedule is due once its slot today has
// passed, it has not run since that slot, and the slot is under an hour old
// (so a missed hour is skipped rather than run late).

const DAYS = ['sundays', 'mondays', 'tuesdays', 'wednesdays', 'thursdays', 'fridays', 'saturdays']
const WINDOW_MIN = 60

export type Plan = { days: number[]; hour: number; minute: number } | null

export function parseSchedule(s: string): Plan {
  const m = /^(every day|weekdays|(?:sun|mon|tues|wednes|thurs|fri|satur)days) at (\d{1,2}):(\d{2})$/i.exec(s.trim())
  if (!m) return null
  const hour = Number(m[2]), minute = Number(m[3])
  if (hour > 23 || minute > 59) return null
  const w = m[1].toLowerCase()
  const days = w === 'every day' ? [0, 1, 2, 3, 4, 5, 6] : w === 'weekdays' ? [1, 2, 3, 4, 5] : [DAYS.indexOf(w)]
  return { days, hour, minute }
}

// The UTC instant of today's slot, if today is a scheduled day.
function slotToday(p: NonNullable<Plan>, now: Date): Date | null {
  const l = lagos(now)
  if (!p.days.includes(l.day)) return null
  const local = Date.UTC(Number(l.date.slice(0, 4)), Number(l.date.slice(5, 7)) - 1, Number(l.date.slice(8, 10)), p.hour, p.minute)
  return new Date(local - LAGOS_OFFSET_MIN * 60_000)
}

export function isDue(schedule: string, now: Date, last: Date | null): boolean {
  const p = parseSchedule(schedule)
  if (!p) return false
  const slot = slotToday(p, now)
  if (!slot) return false
  const age = (now.getTime() - slot.getTime()) / 60_000
  if (age < 0 || age >= WINDOW_MIN) return false
  return !last || last.getTime() < slot.getTime()
}

// Agents whose turn it is. Each is claimed (last_scheduled_at set) before it
// runs, so an overlapping cron cannot start it twice.
export async function runDueAgents(d: Deps, ws: string): Promise<number[]> {
  const now = d.now()
  const agents = await d.sql<{ kind: string; schedule: string; standing_task: string; last_scheduled_at: Date | null }>(
    `select kind, schedule, standing_task, last_scheduled_at from agents where workspace_id = $1 and enabled and standing_task <> ''`, [ws])
  const started: number[] = []
  for (const a of agents) {
    const last = a.last_scheduled_at ? new Date(a.last_scheduled_at) : null
    if (!isDue(a.schedule, now, last)) continue
    const claimed = await d.sql(`update agents set last_scheduled_at = $3 where workspace_id = $1 and kind = $2 and last_scheduled_at is not distinct from $4 returning kind`,
      [ws, a.kind, now, last])
    if (!claimed.length) continue
    const id = await startRun(d, ws, a.kind, a.standing_task, 'schedule')
    started.push(id)
    await execute(d, ws, id)
  }
  return started
}

// Runs the browser stopped driving (the tab closed) are carried on here.
//
// A heartbeat is the liveness mark. A run is LIVE while its lock is held or its
// heartbeat is newer than RUN_STALE_SECONDS: live runs are never resumed and
// never failed by the cron (their own turn enforces the budget gracefully).
// A run that is not live is either failed, on an explicit and configurable
// budget, or resumed:
//   * past its wall-clock budget (its own budget.max_wall_seconds, else
//     RUN_MAX_WALL_SECONDS; 0 means no cap)   -> failed, reason wall_clock
//   * no heartbeat for RUN_ABANDON_SECONDS    -> failed, reason abandoned
//   * otherwise                               -> resumed through the queue
// Failing bumps the attempt, so a Worker that is somehow still going cannot
// write to the run afterwards.
export async function resumeRuns(d: Deps, ws: string): Promise<{ resumed: number; failed: number }> {
  const cfg = recoveryConfig(d)
  const nowDate = d.now()
  const now = nowDate.getTime()
  // A claimed send with no result is ambiguous, never silently retried.
  await recoverSending(d, ws)
  // Discovery jobs of stopped runs stop too, whenever and however they were created.
  await cancelRunWork(d, ws).catch((e) => console.error('stopped-run sweep failed', e))
  const running = await d.sql<{ id: number; attempt: number; started_at: Date; alive: Date; lock_until: Date | null; budget: unknown }>(
    `select id, attempt, started_at, coalesce(heartbeat_at, touched_at, started_at) as alive, lock_until, budget
       from runs where workspace_id = $1 and status = 'running'`, [ws])
  let failed = 0
  for (const r of running) {
    const locked = r.lock_until != null && new Date(r.lock_until).getTime() > now
    const alive = new Date(r.alive).getTime()
    if (locked || alive > now - cfg.staleMs) continue // live
    const wallMs = resolveBudget(r.budget, cfg.maxWallSeconds).max_wall_seconds * 1000
    let reason: 'wall_clock' | 'abandoned' | null = null
    if (wallMs > 0 && now - new Date(r.started_at).getTime() >= wallMs) reason = 'wall_clock'
    else if (now - alive >= cfg.abandonMs) reason = 'abandoned'
    if (!reason) continue
    if (await failStaleRun(d, ws, Number(r.id), Number(r.attempt), reason, wallMs)) failed++
  }
  const idle = await d.sql<{ id: number }>(
    `select id from runs where workspace_id = $1 and status = 'running'
        and coalesce(heartbeat_at, touched_at, started_at) < $2 and (lock_until is null or lock_until < $3)
      order by id limit 5`,
    [ws, new Date(now - cfg.staleMs), nowDate])
  // Runs from before the queue existed have no job: give them one, then consume.
  for (const r of idle) await enqueue(d, ws, Number(r.id))
  const resumedCount = await processQueue(d, ws, 5)
  // Expired raw records are pruned here; the canonical contact and message
  // rows are not touched by retention.
  await cleanupExpired(d, ws)
  return { resumed: resumedCount, failed }
}

// Fenced by the attempt the cron saw: if a Worker advanced the run in the
// meantime, nothing is written.
async function failStaleRun(d: Deps, ws: string, runId: number, attempt: number, reason: 'wall_clock' | 'abandoned', wallMs: number): Promise<boolean> {
  const text = reason === 'wall_clock' ? 'The run took too long and was stopped' : 'The run stopped responding and was stopped'
  const rows = await d.sql<{ attempt: number }>(
    `update runs set status = 'failed', error = $4, finished_at = $5, lock_until = null, heartbeat_at = null, attempt = attempt + 1
      where workspace_id = $1 and id = $2 and attempt = $3 and status = 'running' returning attempt`,
    [ws, runId, attempt, text, d.now()])
  if (!rows.length) return false
  await d.sql(`insert into steps (run_id, icon, text, state) values ($1, 'x', $2, 'failed')`, [runId, text])
  await cancelRunTask(d, ws, runId, reason, 'failed')
  if (reason === 'wall_clock') await recordEvent(d, ws, runId, 'budget', { kind: 'wall_clock', limit_seconds: Math.round(wallMs / 1000), by: 'recovery' }, { attempt: Number(rows[0].attempt) })
  await recordEvent(d, ws, runId, 'status', { from: 'running', to: 'failed', reason, by: 'recovery' }, { attempt: Number(rows[0].attempt) })
  return true
}

// The queue consumer: claims a bounded batch of due jobs and drives each run
// one at a time. A run that is finished, or that a live Worker is still
// driving (free lock + fresh heartbeat test), is never executed here.
export async function processQueue(d: Deps, ws: string, limit = 5): Promise<number> {
  let ran = 0

  for (let i = 0; i < Math.max(1, Math.min(limit, 50)); i++) {
    const [j] = await claimJobs(d, ws, 1)
    if (!j) break
    let leaseUntil = new Date(j.locked_until)
    let leaseLost = false
    let renewal = Promise.resolve()

    const timer = setInterval(() => {
      renewal = renewal.then(async () => {
        if (leaseLost) return
        try {
          const next = await renewJob(d, ws, j.id, leaseUntil, CLAIM_LEASE_MS)
          if (!next) leaseLost = true
          else leaseUntil = next
        } catch (e) {
          console.error('job lease renewal failed', e)
        }
      })
    }, 60_000)

    const stopRenewal = async () => {
      clearInterval(timer)
      await renewal
    }

    try {
      if (j.kind !== RUN_TURN || j.run_id == null) {
        await stopRenewal()
        if (!leaseLost) await completeJob(d, ws, j.id, leaseUntil)
        continue
      }

      const [r] = await d.sql<{ status: string; lock_until: Date | null; alive: Date }>(
        `select status, lock_until, coalesce(heartbeat_at,touched_at,started_at) as alive
          from runs where workspace_id = $1 and id = $2`, [ws, j.run_id])

      if (!r || r.status !== 'running') {
        await stopRenewal()
        if (!leaseLost) await completeJob(d, ws, j.id, leaseUntil)
        continue
      }

      const stale = recoveryConfig(d).staleMs
      const now = d.now().getTime()
      const locked = r.lock_until != null && new Date(r.lock_until).getTime() > now
      const fresh = new Date(r.alive).getTime() > now - stale

      if (locked || fresh) {
        await stopRenewal()
        if (!leaseLost) await releaseJob(d, ws, j.id, stale, leaseUntil)
        continue
      }

      await recoverRunTask(d, ws, j.run_id, stale)
      const status = await execute(d, ws, j.run_id)
      ran++

      await stopRenewal()
      if (!leaseLost) {
        if (status === 'running') await releaseJob(d, ws, j.id, 0, leaseUntil)
        else await completeJob(d, ws, j.id, leaseUntil)
      }
    } catch (e) {
      await stopRenewal()
      if (!leaseLost) {
        await failJob(d, ws, j.id, (e as Error).message ?? String(e), leaseUntil)
          .catch((e2) => console.error('job fail not recorded', e2))
      }
    }
  }

  return ran
}
