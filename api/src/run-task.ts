// Stage 3C: the bridge between a run (the model-driven loop in runner.ts) and durable task state.
// A run's plan becomes a task with sequential steps. Plan progress, cancellation, deadlines, recovery and
// completion are written to task_state / task_steps / run_facts. Everything fails open: if task state
// cannot be written (for example the migration is not applied yet) the run carries on unchanged.
import type { Deps } from './env'
import type { Plan } from './tools'
import { createTask, idempotencyKey, summarize, type Step, type StepStatus, type TaskStatus } from './task-state'
import { closeStaleClaims } from './effect-guard'
import { recordEvent } from './events'

const goalOf = (runId: number) => `run:${runId}`
const failOpen = async <T>(what: string, f: () => Promise<T>, fallback: T): Promise<T> => { try { return await f() } catch (e) { console.error(`task state: ${what} failed`, (e as Error).message); return fallback } }

export const planStatus = (s: 'todo' | 'doing' | 'done' | 'skipped' | string): StepStatus => s === 'done' ? 'succeeded' : s === 'skipped' ? 'skipped' : s === 'doing' ? 'running' : 'pending'

export async function ensureRunTask(d: Deps, ws: string, runId: number, plan: Plan, wallSeconds: number, startedAt: Date): Promise<number | null> {
  return failOpen('ensure', async () => {
    const steps = plan.steps.slice(0, 50).map((s, i) => ({ key: `s${i + 1}`, name: s.text.slice(0, 200), dependsOn: i ? [`s${i}`] : [] }))
    if (!steps.length) return null
    const deadline = wallSeconds > 0 ? new Date(startedAt).getTime() + wallSeconds * 1000 : undefined
    const t = await createTask(d, ws, runId, goalOf(runId), steps, deadline)
    return t.ok ? t.taskId : null
  }, null)
}

// Mirror the plan's progress into task steps. Terminal steps are never moved backwards.
export async function syncPlan(d: Deps, ws: string, runId: number, plan: Plan | null): Promise<void> {
  if (!plan) return
  await failOpen('sync', async () => {
    for (let i = 0; i < Math.min(plan.steps.length, 50); i++) {
      const st = planStatus(plan.steps[i].status)
      await d.sql(
        `update task_steps set status = $4, started_at = case when $4 = 'running' then coalesce(started_at, now()) else started_at end,
                finished_at = case when $4 in ('succeeded','skipped') then now() else finished_at end
          where workspace_id = $1 and step_key = $3 and status not in ('succeeded','skipped','cancelled','failed','needs_review') and status <> $4
            and task_id = (select id from task_state where workspace_id = $1 and run_id = $2 and goal = $5 order by id desc limit 1)`,
        [ws, runId, `s${i + 1}`, st, goalOf(runId)])
    }
  }, undefined)
}

// Stop pressed or run failed: propagate to the task so nothing is left looking active.
export async function cancelRunTask(d: Deps, ws: string, runId: number, reason: string, status: 'cancelled' | 'failed' = 'cancelled'): Promise<void> {
  await failOpen('cancel', async () => {
    await d.sql(`update task_state set cancel_requested = true, updated_at = now() where workspace_id = $1 and run_id = $2 and status in ('pending','running')`, [ws, runId])
    await d.sql(`update task_steps set status = $3, error = $4, finished_at = now()
                  where workspace_id = $1 and status in ('pending','running') and task_id in (select id from task_state where workspace_id = $1 and run_id = $2)`, [ws, runId, status, reason])
    await closeRunTask(d, ws, runId, status, reason)
  }, undefined)
}

// Fact recorded when a side effect's outcome could not be confirmed; makes the task end as needs_review.
export async function noteUnknownOutcome(d: Deps, ws: string, runId: number, tool: string, callId: number | null): Promise<void> {
  await failOpen('unknown', async () => {
    await d.sql(
      `insert into run_facts (workspace_id, run_id, task_id, step_key, fact_key, value)
       select workspace_id, run_id, id, null, $3, $4::jsonb from task_state where workspace_id = $1 and run_id = $2 and goal = $5 order by id desc limit 1
       on conflict (task_id, fact_key) do nothing`, [ws, runId, `unknown_outcome:${tool}:${callId ?? 'x'}`, JSON.stringify({ tool, call_id: callId }), goalOf(runId)])
  }, undefined)
}

// Before a worker resumes a run: close claims left open by a dead worker (outcome unknown) and record them.
export async function recoverRunTask(d: Deps, ws: string, runId: number, staleMs: number): Promise<number> {
  return failOpen('recover', async () => {
    const closed = await closeStaleClaims(d, ws, runId, staleMs)
    for (const c of closed) await noteUnknownOutcome(d, ws, runId, c.tool, c.id)
    if (closed.length) await recordEvent(d, ws, runId, 'error', { kind: 'recovery', unknown_outcome: closed.map((c) => c.tool) })
    return closed.length
  }, 0)
}

// Close the task with a structured completion summary. Unknown side-effect outcomes end it as needs_review.
export async function closeRunTask(d: Deps, ws: string, runId: number, runStatus: string, reason?: string): Promise<void> {
  await failOpen('close', async () => {
    const [t] = await d.sql<{ id: number; goal: string }>(`select id, goal from task_state where workspace_id = $1 and run_id = $2 and goal = $3 order by id desc limit 1`, [ws, runId, goalOf(runId)])
    if (!t) return
    const rows = await d.sql<any>(`select * from task_steps where workspace_id = $1 and task_id = $2 order by id`, [ws, t.id])
    const facts = await d.sql<{ fact_key: string }>(`select fact_key from run_facts where workspace_id = $1 and task_id = $2 and fact_key like 'unknown_outcome:%'`, [ws, t.id])
    const steps = rows.map((r): Step => ({ key: r.step_key, name: r.name, dependsOn: r.depends_on ?? [], status: r.status, sideEffect: r.side_effect, idempotencyKey: r.idempotency_key, attempts: r.attempts, maxAttempts: r.max_attempts, timeoutMs: r.timeout_ms, input: null, output: null, error: r.error, outcomeUnknown: r.outcome_unknown, heartbeatAt: null }))
    const sum = { ...summarize({ id: Number(t.id), goal: t.goal }, steps, reason), run_status: runStatus, unknown_outcome_calls: facts.length }
    // finished runs have no open steps: unfinished plan steps are recorded as such, not silently marked done
    const status: TaskStatus = facts.length ? 'needs_review' : runStatus === 'stopped' ? 'cancelled' : runStatus === 'failed' ? 'failed' : steps.some((s) => s.status === 'pending' || s.status === 'running') ? (runStatus === 'done' || runStatus === 'waiting' ? 'succeeded' : 'failed') : sum.status === 'running' ? 'succeeded' : sum.status
    await d.sql(`update task_state set status = $3, summary = $4::jsonb, updated_at = now() where workspace_id = $1 and id = $2 and status in ('pending','running')`, [ws, t.id, status, JSON.stringify({ ...sum, status })])
  }, undefined)
}
export { idempotencyKey }
