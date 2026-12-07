// Stage 3C/3D: durable task state, dependency-ordered execution, resume, retry, cancel, idempotency.
// The executor talks to a TaskStore, so the same logic runs on PostgreSQL in production and in memory in tests.
import type { Deps } from './env'

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'needs_review'
export type TaskStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs_review'

export type PlanStep = { key: string; name: string; dependsOn?: string[]; sideEffect?: boolean; maxAttempts?: number; timeoutMs?: number; input?: unknown }
export type Step = {
  key: string; name: string; dependsOn: string[]; status: StepStatus; sideEffect: boolean; idempotencyKey: string
  attempts: number; maxAttempts: number; timeoutMs: number; input: unknown; output: unknown; error: string | null
  outcomeUnknown: boolean; heartbeatAt: number | null
}
export type Task = { id: number; workspace: string; goal: string; status: TaskStatus; cancelRequested: boolean; deadlineAt: number | null }

export const MAX_STEPS = 50

// ---- pure rules ----
export function validatePlan(plan: PlanStep[]): string | null {
  if (plan.length === 0) return 'empty_plan'
  if (plan.length > MAX_STEPS) return 'too_many_steps'
  const keys = new Set<string>()
  for (const s of plan) { if (!/^[a-z0-9_\-]{1,64}$/i.test(s.key)) return `bad_key:${s.key}`; if (keys.has(s.key)) return `duplicate_key:${s.key}`; keys.add(s.key) }
  for (const s of plan) for (const dep of s.dependsOn ?? []) { if (!keys.has(dep)) return `unknown_dependency:${s.key}->${dep}`; if (dep === s.key) return `self_dependency:${s.key}` }
  // Kahn: any step left over is on a cycle
  const indeg = new Map(plan.map((s) => [s.key, (s.dependsOn ?? []).length]))
  const q = plan.filter((s) => (s.dependsOn ?? []).length === 0).map((s) => s.key); let seen = 0
  while (q.length) { const k = q.shift()!; seen++; for (const s of plan) if ((s.dependsOn ?? []).includes(k)) { const n = indeg.get(s.key)! - 1; indeg.set(s.key, n); if (n === 0) q.push(s.key) } }
  return seen === plan.length ? null : 'dependency_cycle'
}

// Deterministic key: the same task and step always yield the same key, across retries and restarts.
export function idempotencyKey(taskId: number, stepKey: string): string {
  let h = 0x811c9dc5; const s = `${taskId}:${stepKey}`
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return `t${taskId}-${stepKey}-${h.toString(16)}`
}

const done = (s: Step) => s.status === 'succeeded'
export function readyKeys(steps: Step[]): string[] {
  const by = new Map(steps.map((s) => [s.key, s]))
  return steps.filter((s) => s.status === 'pending' && s.dependsOn.every((d) => done(by.get(d)!))).map((s) => s.key)
}
// Steps that can never run because a dependency failed, was skipped, cancelled, or needs review.
export function blockedKeys(steps: Step[]): string[] {
  const by = new Map(steps.map((s) => [s.key, s]))
  const dead = (s: Step) => ['failed', 'skipped', 'cancelled', 'needs_review'].includes(s.status)
  return steps.filter((s) => s.status === 'pending' && s.dependsOn.some((d) => dead(by.get(d)!))).map((s) => s.key)
}

export type RecoveryAction = { key: string; action: 'requeue' | 'fail' | 'needs_review'; reason: string }
// A step left 'running' with no heartbeat: if it had side effects we cannot know what happened, so we never re-run it.
export function recoverInterrupted(steps: Step[], now: number, staleMs: number): RecoveryAction[] {
  const out: RecoveryAction[] = []
  for (const s of steps) {
    if (s.status !== 'running') continue
    if (s.heartbeatAt != null && now - s.heartbeatAt < Math.max(staleMs, s.timeoutMs)) continue
    if (s.sideEffect) out.push({ key: s.key, action: 'needs_review', reason: 'interrupted_side_effect_unknown_outcome' })
    else if (s.attempts < s.maxAttempts) out.push({ key: s.key, action: 'requeue', reason: 'interrupted_read_only' })
    else out.push({ key: s.key, action: 'fail', reason: 'interrupted_attempts_exhausted' })
  }
  return out
}

export function settle(steps: Step[]): TaskStatus {
  if (steps.some((s) => s.status === 'running' || s.status === 'pending')) return 'running'
  if (steps.some((s) => s.status === 'needs_review')) return 'needs_review'   // escalate to a person
  if (steps.some((s) => s.status === 'failed')) return 'failed'
  if (steps.some((s) => s.status === 'cancelled')) return 'cancelled'
  return 'succeeded'
}

export function summarize(task: Pick<Task, 'id' | 'goal'>, steps: Step[], reason?: string) {
  const c = (st: StepStatus) => steps.filter((s) => s.status === st).map((s) => s.key)
  return {
    task_id: task.id, goal: task.goal, status: settle(steps), reason: reason ?? null,
    succeeded: c('succeeded'), failed: c('failed'), skipped: c('skipped'), cancelled: c('cancelled'), needs_review: c('needs_review'),
    unknown_outcome: steps.filter((s) => s.outcomeUnknown).map((s) => s.key),   // side effects whose result we could not confirm
    attempts: Object.fromEntries(steps.map((s) => [s.key, s.attempts])),
  }
}

// ---- executor ----
export class StepError extends Error {
  // definitelyNotApplied: the side effect certainly did not happen, so a retry cannot duplicate it.
  constructor(msg: string, public opts: { retryable?: boolean; definitelyNotApplied?: boolean } = {}) { super(msg) }
}
export type StepCtx = { taskId: number; step: Step; idempotencyKey: string; signal: AbortSignal; facts: Record<string, unknown>; outputs: Record<string, unknown> }
export type StepResult = { output?: unknown; facts?: Record<string, unknown> }
export type Handler = (ctx: StepCtx) => Promise<StepResult | void>

export interface TaskStore {
  load(taskId: number): Promise<{ task: Task; steps: Step[]; facts: Record<string, unknown> }>
  claimStep(taskId: number, key: string, now: number): Promise<boolean>
  finishStep(taskId: number, key: string, patch: { status: StepStatus; output?: unknown; error?: string | null; outcomeUnknown?: boolean }): Promise<void>
  requeueStep(taskId: number, key: string): Promise<void>
  setTask(taskId: number, status: TaskStatus, summary?: unknown): Promise<void>
  putFact(taskId: number, stepKey: string, k: string, v: unknown): Promise<void>
  heartbeat(taskId: number, key: string, now: number): Promise<void>
}

export type RunOpts = { now?: () => number; staleMs?: number; shouldCancel?: () => Promise<boolean> | boolean; onEvent?: (e: { type: string; step?: string; detail?: unknown }) => void }

export async function runTask(store: TaskStore, taskId: number, handlers: Record<string, Handler>, o: RunOpts = {}): Promise<ReturnType<typeof summarize>> {
  const now = o.now ?? Date.now, ev = o.onEvent ?? (() => {})
  let { task, steps } = await store.load(taskId)
  if (['succeeded', 'failed', 'cancelled'].includes(task.status)) return summarize(task, steps, 'already_final')

  // 1. recover steps stranded by an interrupted worker, before doing anything else
  for (const r of recoverInterrupted(steps, now(), o.staleMs ?? 60_000)) {
    ev({ type: 'recovery', step: r.key, detail: r.reason })
    if (r.action === 'requeue') await store.requeueStep(taskId, r.key)
    else await store.finishStep(taskId, r.key, { status: r.action === 'fail' ? 'failed' : 'needs_review', error: r.reason, outcomeUnknown: r.action === 'needs_review' })
  }
  await store.setTask(taskId, 'running')

  const cancelAll = async (reason: string, status: StepStatus = 'cancelled') => {
    for (const s of (await store.load(taskId)).steps) if (s.status === 'pending') await store.finishStep(taskId, s.key, { status, error: reason })
    ev({ type: 'cancelled', detail: reason })
  }

  for (let guard = 0; guard < MAX_STEPS * 4; guard++) {
    const cur = await store.load(taskId); task = cur.task; steps = cur.steps
    if (task.cancelRequested || (await o.shouldCancel?.())) { await cancelAll('cancel_requested'); break }
    if (task.deadlineAt != null && now() > task.deadlineAt) { await cancelAll('deadline_exceeded', 'failed'); break }
    // propagate to a fixpoint: skipping one step can block the steps that depend on it
    for (let b = blockedKeys((await store.load(taskId)).steps); b.length > 0; b = blockedKeys((await store.load(taskId)).steps))
      for (const k of b) await store.finishStep(taskId, k, { status: 'skipped', error: 'dependency_not_satisfied' })
    const ready = readyKeys((await store.load(taskId)).steps)
    if (ready.length === 0) break
    const key = ready[0]                                         // deterministic order
    const step = steps.find((s) => s.key === key)!
    if (!(await store.claimStep(taskId, key, now()))) continue   // another worker owns it
    const handler = handlers[key] ?? handlers['*']
    if (!handler) { await store.finishStep(taskId, key, { status: 'failed', error: 'no_handler' }); continue }
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), step.timeoutMs)
    const fresh = await store.load(taskId)
    const outputs = Object.fromEntries(fresh.steps.filter(done).map((s) => [s.key, s.output]))
    try {
      const res = await Promise.race([
        handler({ taskId, step: { ...step, attempts: step.attempts + 1 }, idempotencyKey: step.idempotencyKey, signal: ctl.signal, facts: fresh.facts, outputs }),
        new Promise<never>((_, rej) => ctl.signal.addEventListener('abort', () => rej(new StepError('step_timeout', { retryable: true })))),
      ])
      for (const [k, v] of Object.entries(res?.facts ?? {})) await store.putFact(taskId, key, k, v)
      await store.finishStep(taskId, key, { status: 'succeeded', output: res?.output ?? null })
      ev({ type: 'step_succeeded', step: key })
    } catch (e) {
      const err = e instanceof StepError ? e : new StepError(e instanceof Error ? e.message : String(e))
      const timedOut = err.message === 'step_timeout'
      const safeToRepeat = !step.sideEffect || err.opts.definitelyNotApplied === true
      if (!safeToRepeat) {
        // a side effect may or may not have happened: stop and hand it to a person, never repeat it
        await store.finishStep(taskId, key, { status: 'needs_review', error: err.message, outcomeUnknown: true })
        ev({ type: 'escalated', step: key, detail: timedOut ? 'timeout_unknown_outcome' : err.message })
      } else if (step.attempts + 1 < step.maxAttempts && (err.opts.retryable || timedOut || !step.sideEffect)) {
        await store.requeueStep(taskId, key); ev({ type: 'retry', step: key, detail: err.message })
      } else {
        await store.finishStep(taskId, key, { status: 'failed', error: err.message }); ev({ type: 'step_failed', step: key, detail: err.message })
      }
    } finally { clearTimeout(timer) }
  }
  const final = await store.load(taskId)
  const sum = summarize(final.task, final.steps)
  await store.setTask(taskId, sum.status, sum)
  return sum
}

// ---- stores ----
const ms = (v: unknown) => (v == null ? null : new Date(v as string).getTime())
const stepRow = (r: any): Step => ({ key: r.step_key, name: r.name, dependsOn: r.depends_on ?? [], status: r.status, sideEffect: r.side_effect, idempotencyKey: r.idempotency_key, attempts: r.attempts, maxAttempts: r.max_attempts, timeoutMs: r.timeout_ms, input: r.input, output: r.output, error: r.error, outcomeUnknown: r.outcome_unknown, heartbeatAt: ms(r.heartbeat_at) })

export class SqlTaskStore implements TaskStore {
  constructor(private d: Deps, private ws: string) {}
  async load(id: number) {
    const [t] = await this.d.sql<any>(`select * from task_state where workspace_id=$1 and id=$2`, [this.ws, id])
    if (!t) throw new Error('task_not_found')
    const steps = (await this.d.sql<any>(`select * from task_steps where workspace_id=$1 and task_id=$2 order by id`, [this.ws, id])).map(stepRow)
    const facts = Object.fromEntries((await this.d.sql<any>(`select fact_key, value from run_facts where workspace_id=$1 and task_id=$2`, [this.ws, id])).map((f) => [f.fact_key, f.value]))
    return { task: { id: Number(t.id), workspace: t.workspace_id, goal: t.goal, status: t.status, cancelRequested: t.cancel_requested, deadlineAt: ms(t.deadline_at) } as Task, steps, facts }
  }
  async claimStep(id: number, key: string) {
    return (await this.d.sql(`update task_steps set status='running', attempts=attempts+1, started_at=now(), heartbeat_at=now() where workspace_id=$1 and task_id=$2 and step_key=$3 and status='pending' returning id`, [this.ws, id, key])).length > 0
  }
  async finishStep(id: number, key: string, p: { status: StepStatus; output?: unknown; error?: string | null; outcomeUnknown?: boolean }) {
    await this.d.sql(`update task_steps set status=$4, output=$5::jsonb, error=$6, outcome_unknown=$7, finished_at=now() where workspace_id=$1 and task_id=$2 and step_key=$3 and status not in ('succeeded')`, [this.ws, id, key, p.status, p.output === undefined ? null : JSON.stringify(p.output), p.error ?? null, p.outcomeUnknown ?? false])
  }
  async requeueStep(id: number, key: string) { await this.d.sql(`update task_steps set status='pending' where workspace_id=$1 and task_id=$2 and step_key=$3 and status='running'`, [this.ws, id, key]) }
  async setTask(id: number, status: TaskStatus, summary?: unknown) { await this.d.sql(`update task_state set status=$3, summary=coalesce($4::jsonb, summary), updated_at=now() where workspace_id=$1 and id=$2`, [this.ws, id, status, summary === undefined ? null : JSON.stringify(summary)]) }
  async putFact(id: number, stepKey: string, k: string, v: unknown) { await this.d.sql(`insert into run_facts (workspace_id, run_id, task_id, step_key, fact_key, value) select workspace_id, run_id, id, $3, $4, $5::jsonb from task_state where workspace_id=$1 and id=$2 on conflict (task_id, fact_key) do nothing`, [this.ws, id, stepKey, k, JSON.stringify(v)]) }
  async heartbeat(id: number, key: string) { await this.d.sql(`update task_steps set heartbeat_at=now() where workspace_id=$1 and task_id=$2 and step_key=$3 and status='running'`, [this.ws, id, key]) }
}

// Creating the same goal twice for a run returns the open task, so a resumed run continues instead of duplicating.
export async function createTask(d: Deps, ws: string, runId: number | null, goal: string, plan: PlanStep[], deadlineAt?: number): Promise<{ ok: true; taskId: number; resumed: boolean } | { ok: false; error: string }> {
  const bad = validatePlan(plan); if (bad) return { ok: false, error: bad }
  const open = await d.sql<{ id: number }>(`select id from task_state where workspace_id=$1 and run_id is not distinct from $2 and goal=$3 and status in ('pending','running','needs_review') order by id desc limit 1`, [ws, runId, goal])
  if (open[0]) return { ok: true, taskId: Number(open[0].id), resumed: true }
  const [t] = await d.sql<{ id: number }>(`insert into task_state (workspace_id, run_id, goal, deadline_at) values ($1,$2,$3,$4) returning id`, [ws, runId, goal, deadlineAt ? new Date(deadlineAt).toISOString() : null])
  const id = Number(t.id)
  for (const s of plan) await d.sql(`insert into task_steps (task_id, workspace_id, step_key, name, depends_on, side_effect, idempotency_key, max_attempts, timeout_ms, input) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) on conflict (task_id, step_key) do nothing`,
    [id, ws, s.key, s.name, s.dependsOn ?? [], s.sideEffect ?? false, idempotencyKey(id, s.key), s.maxAttempts ?? 2, s.timeoutMs ?? 30_000, s.input === undefined ? null : JSON.stringify(s.input)])
  return { ok: true, taskId: id, resumed: false }
}
export const requestCancel = async (d: Deps, ws: string, taskId: number): Promise<boolean> =>
  (await d.sql(`update task_state set cancel_requested=true, updated_at=now() where workspace_id=$1 and id=$2 and status in ('pending','running') returning id`, [ws, taskId])).length > 0

// In-memory store for tests and local dry runs. Behaviourally identical for the executor.
export class MemoryTaskStore implements TaskStore {
  facts: Record<string, unknown> = {}; task: Task; steps: Step[]
  constructor(goal: string, plan: PlanStep[], id = 1, deadlineAt: number | null = null) {
    this.task = { id, workspace: 'w', goal, status: 'pending', cancelRequested: false, deadlineAt }
    this.steps = plan.map((s) => ({ key: s.key, name: s.name, dependsOn: s.dependsOn ?? [], status: 'pending', sideEffect: s.sideEffect ?? false, idempotencyKey: idempotencyKey(id, s.key), attempts: 0, maxAttempts: s.maxAttempts ?? 2, timeoutMs: s.timeoutMs ?? 30_000, input: s.input ?? null, output: null, error: null, outcomeUnknown: false, heartbeatAt: null }))
  }
  private s(k: string) { return this.steps.find((x) => x.key === k)! }
  async load() { return { task: { ...this.task }, steps: this.steps.map((s) => ({ ...s })), facts: { ...this.facts } } }
  async claimStep(_: number, k: string, now: number) { const s = this.s(k); if (s.status !== 'pending') return false; s.status = 'running'; s.attempts++; s.heartbeatAt = now; return true }
  async finishStep(_: number, k: string, p: { status: StepStatus; output?: unknown; error?: string | null; outcomeUnknown?: boolean }) { const s = this.s(k); if (s.status === 'succeeded') return; s.status = p.status; s.output = p.output ?? null; s.error = p.error ?? null; s.outcomeUnknown = p.outcomeUnknown ?? false }
  async requeueStep(_: number, k: string) { const s = this.s(k); if (s.status === 'running') s.status = 'pending' }
  async setTask(_: number, st: TaskStatus) { this.task.status = st }
  async putFact(_: number, __: string, k: string, v: unknown) { if (!(k in this.facts)) this.facts[k] = v }
  async heartbeat(_: number, k: string, now: number) { this.s(k).heartbeatAt = now }
}
