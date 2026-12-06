import type { Deps } from './env'
import { lagos, LAGOS_OFFSET_MIN } from './util'
import { startRun, execute, advance } from './runner'
import { recoverSending } from './approvals'
import { cleanupExpired } from './retention'
import { enqueue, claimJobs, completeJob, releaseJob, failJob, RUN_TURN, STALE_MS } from './queue'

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

// Runs the browser stopped driving (the tab closed) are carried on here; a run
// still going after 30 minutes is stopped. A heartbeat is the liveness mark:
// a Worker that is still working keeps it fresh, so recovery does not steal a
// turn from it.
export async function resumeRuns(d: Deps, ws: string): Promise<{ resumed: number; failed: number }> {
  const now = d.now().getTime()
  // A claimed send with no result is ambiguous, never silently retried.
  await recoverSending(d, ws)
  const old = await d.sql<{ id: number }>(
    `update runs set status = 'failed', error = 'The run took too long and was stopped', finished_at = $3, heartbeat_at = null
       where workspace_id = $1 and status = 'running' and coalesce(heartbeat_at, touched_at, started_at) < $2 returning id`, [ws, new Date(now - 30 * 60_000), d.now()])
  for (const r of old) await d.sql(`insert into steps (run_id, icon, text, state) values ($1, 'x', 'The run took too long and was stopped', 'failed')`, [r.id])
  const idle = await d.sql<{ id: number }>(
    `select id from runs where workspace_id = $1 and status = 'running'
        and coalesce(heartbeat_at, touched_at, started_at) < $2 and (lock_until is null or lock_until < $3)
      order by id limit 5`,
    [ws, new Date(now - 60_000), d.now()])
  // Runs from before the queue existed have no job: give them one, then consume.
  for (const r of idle) await enqueue(d, ws, Number(r.id))
  const resumedCount = await processQueue(d, ws, 5)
  // Expired raw records are pruned here; the canonical contact and message
  // rows are not touched by retention.
  await cleanupExpired(d, ws)
  return { resumed: resumedCount, failed: old.length }
}

// The queue consumer: claims a bounded batch of due jobs and drives each run
// one at a time. A run that is finished, or that a live Worker is still
// driving (free lock + fresh heartbeat test), is never executed here.
export async function processQueue(d: Deps, ws: string, limit = 5): Promise<number> {
  const jobs = await claimJobs(d, ws, limit)
  let ran = 0
  for (const j of jobs) {
    try {
      if (j.kind !== RUN_TURN || j.run_id == null) { await completeJob(d, ws, j.id); continue }
      const [r] = await d.sql<{ status: string; lock_until: Date | null; alive: Date }>(
        `select status, lock_until, coalesce(heartbeat_at, touched_at, started_at) as alive from runs where workspace_id = $1 and id = $2`, [ws, j.run_id])
      if (!r || r.status !== 'running') { await completeJob(d, ws, j.id); continue }
      const now = d.now().getTime()
      const locked = r.lock_until != null && new Date(r.lock_until).getTime() > now
      const fresh = new Date(r.alive).getTime() > now - STALE_MS
      if (locked || fresh) { await releaseJob(d, ws, j.id, STALE_MS); continue }
      const status = await execute(d, ws, j.run_id)
      ran++
      if (status === 'running') await releaseJob(d, ws, j.id, 0)
      else await completeJob(d, ws, j.id)
    } catch (e) {
      await failJob(d, ws, j.id, (e as Error).message ?? String(e)).catch((e2) => console.error('job fail not recorded', e2))
    }
  }
  return ran
}
