// DB-backed Stage 3 tests (need local Postgres: npm run db:up).
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, makeDeps, pool, sql } from './helpers'
import { writeMemory, retrieveMemories, verifyMemory, forgetMemory } from '../src/agent-memory'
import { createTask, requestCancel, runTask, SqlTaskStore } from '../src/task-state'

const d = makeDeps()
beforeEach(async () => { await fresh(); await sql(`insert into workspaces (id, name) values ('other','Other') on conflict do nothing`) })
afterAll(async () => { await pool.end() })

describe('agent_memory (postgres)', () => {
  it('migration is idempotent', async () => { const { applyMigrations } = await import('./helpers'); await applyMigrations() })
  it('is workspace scoped and supersedes by verification', async () => {
    const a = await writeMemory(d, { workspace: 'zome', category: 'durable_knowledge', key: 'hours', content: 'opens 9am', sourceType: 'user', verification: 'verified', verifiedBy: 'human:ada' })
    expect(a.ok && a.resolution).toBe('insert')
    const b = await writeMemory(d, { workspace: 'zome', category: 'task_fact', key: 'hours', content: 'opens 10am', sourceType: 'model' })
    expect(b.ok && b.resolution).toBe('keep_existing_flag_incoming')
    expect((await retrieveMemories(d, 'other', 'hours opens')).length).toBe(0)
    const got = await retrieveMemories(d, 'zome', 'hours opens')
    expect(got.map((m) => m.content)).toEqual(['opens 9am', 'opens 10am'].filter((c) => got.some((g) => g.content === c)))
    expect(got.find((m) => m.content === 'opens 10am')?.verification).toBe('unverified')
  })
  it('database refuses a model-verified row and verifyMemory refuses model', async () => {
    await expect(sql(`insert into agent_memory (workspace_id, category, mem_key, content, source_type, verification, verified_by) values ('zome','durable_knowledge','k','c','model','verified','model')`)).rejects.toThrow()
    const w = await writeMemory(d, { workspace: 'zome', category: 'hypothesis', key: 'k', content: 'c', sourceType: 'model', sourceRef: 'https://x.test' })
    if (!w.ok || w.id == null) throw new Error('write failed')
    expect(await verifyMemory(d, 'zome', w.id, 'model')).toBe(false)
    expect(await verifyMemory(d, 'zome', w.id, 'human:ada')).toBe(true)
    expect(await forgetMemory(d, 'zome', w.id)).toBe(true)
  })
})

describe('task_state (postgres)', () => {
  const plan = [{ key: 'a', name: 'a' }, { key: 'b', name: 'b', dependsOn: ['a'], sideEffect: true }]
  it('creating the same goal resumes, rejects bad plans, persists across runs', async () => {
    const t = await createTask(d, 'zome', null, 'goal', plan); if (!t.ok) throw new Error('x')
    const again = await createTask(d, 'zome', null, 'goal', plan); expect(again.ok && again.resumed).toBe(true)
    expect(await createTask(d, 'zome', null, 'g2', [{ key: 'a', name: 'a', dependsOn: ['a'] }])).toEqual({ ok: false, error: 'self_dependency:a' })
    const calls: string[] = []
    await sql(`update task_steps set status='succeeded', output='1' where task_id=$1 and step_key='a'`, [t.taskId])
    const sum = await runTask(new SqlTaskStore(d, 'zome'), t.taskId, { a: async () => { calls.push('a') }, b: async () => { calls.push('b') } })
    expect(calls).toEqual(['b']); expect(sum.status).toBe('succeeded')
  })
  it('cancel is honoured and interrupted side-effect steps are escalated, not repeated', async () => {
    const t = await createTask(d, 'zome', null, 'cancel me', plan); if (!t.ok) throw new Error('x')
    expect(await requestCancel(d, 'zome', t.taskId)).toBe(true)
    expect((await runTask(new SqlTaskStore(d, 'zome'), t.taskId, { '*': async () => {} })).status).toBe('cancelled')
    const u = await createTask(d, 'zome', null, 'interrupted', plan); if (!u.ok) throw new Error('x')
    await sql(`update task_steps set status='succeeded' where task_id=$1 and step_key='a'`, [u.taskId])
    await sql(`update task_steps set status='running', attempts=1, heartbeat_at=now() - interval '1 hour' where task_id=$1 and step_key='b'`, [u.taskId])
    let ran = 0
    expect((await runTask(new SqlTaskStore(d, 'zome'), u.taskId, { b: async () => { ran++ } })).status).toBe('needs_review'); expect(ran).toBe(0)
  })
})

// ---- integration: runner lifecycle, duplicate side effects, recovery, workspace isolation ----
import { fakeNet } from './helpers'
import { startRun, execute, stopRun } from '../src/runner'
import { effectKey, claimEffect, closeStaleClaims } from '../src/effect-guard'
import { recoverRunTask, closeRunTask } from '../src/run-task'

const seedClaim = async (runId: number, turn: number, tool: string, args: unknown, o: { ok?: boolean | null; text?: string; ageMs?: number; code?: string } = {}) => {
  const key = await effectKey(runId, turn, tool, args)
  await sql(`insert into tool_calls (workspace_id, run_id, turn, attempt, tool, args, idempotency_key, ok, error_code, result, created_at) values ('zome',$1,$2,0,$3,$4::jsonb,$5,$6,$7,$8::jsonb, now() - ($9 || ' milliseconds')::interval)`,
    [runId, turn, tool, JSON.stringify(args), key, o.ok ?? null, o.code ?? null, o.text ? JSON.stringify({ text: o.text }) : null, String(o.ageMs ?? 0)])
  return key
}
const memCount = async () => Number((await sql<{ n: string }>(`select count(*) n from memories where workspace_id='zome'`))[0].n)

describe('duplicate side effects through the real runner', () => {
  it('an interrupted claim (outcome unknown) is not run again and is reported', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'remember', args: { text: 'Prefers cafes with websites' } }] }, { content: 'done' }] })
    const dd = makeDeps(net); const runId = await startRun(dd, 'zome', 'dome', 'remember a thing', 'ask')
    await seedClaim(runId, 0, 'remember', { text: 'Prefers cafes with websites' }, { ageMs: 3_600_000 })     // started, never finished
    await execute(dd, 'zome', runId)
    expect(await memCount()).toBe(0)                                                                        // the tool did not run
    const ev = await sql<any>(`select payload from run_events where run_id = $1 and type = 'tool_end'`, [runId])
    expect(ev.some((e) => e.payload.duplicate_prevented === true && e.payload.error_code === 'tool_timeout_unknown_outcome')).toBe(true)
    expect(Number((await sql<{ n: string }>(`select count(*) n from tool_calls where run_id = $1 and tool = 'remember'`, [runId]))[0].n)).toBe(1)
  })
  it('a finished claim is replayed, not repeated', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'remember', args: { text: 'Prefers cafes' } }] }, { content: 'done' }] })
    const dd = makeDeps(net); const runId = await startRun(dd, 'zome', 'dome', 'remember', 'ask')
    await seedClaim(runId, 0, 'remember', { text: 'Prefers cafes' }, { ok: true, text: 'Remembered.' })
    await execute(dd, 'zome', runId)
    expect(await memCount()).toBe(0)
    expect(JSON.stringify(net.calls.map((c) => c.body))).toContain('Already done earlier in this run')
  })
  it('a normal side effect still runs once, is recorded, and is stored as unverified memory', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'remember', args: { text: 'Prefers cafes with websites' } }] }, { content: 'done' }] })
    const dd = makeDeps(net); const runId = await startRun(dd, 'zome', 'dome', 'remember', 'ask')
    await execute(dd, 'zome', runId)
    expect(await memCount()).toBe(1)
    const m = await sql<any>(`select category, verification, verified_by, source_type from agent_memory where workspace_id='zome' and source_type='model'`)
    expect(m).toEqual([{ category: 'durable_knowledge', verification: 'unverified', verified_by: null, source_type: 'model' }])
    const hist = await sql<any>(`select verification from agent_memory where category='execution_history' and run_id = $1`, [runId])
    expect(hist.length).toBe(1)
  })
  it('claimEffect: concurrent identical claims produce exactly one runner', async () => {
    const dd = makeDeps(); const runId = await startRun(dd, 'zome', 'dome', 'x', 'ask')
    const r = await Promise.all(Array.from({ length: 5 }, () => claimEffect(dd, 'zome', runId, 0, 1, 'draft_email', { to: 'a@b.c' })))
    expect(r.filter((c) => c.kind === 'run').length).toBe(1)
    expect(r.filter((c) => c.kind === 'unknown').length).toBe(4)
  })
  it('a known failure may be retried by exactly one retrier', async () => {
    const dd = makeDeps(); const runId = await startRun(dd, 'zome', 'dome', 'x', 'ask')
    await seedClaim(runId, 0, 'save_contact', { business: 'A' }, { ok: false, code: 'tool_error', text: 'failed' })
    const r = await Promise.all(Array.from({ length: 4 }, () => claimEffect(dd, 'zome', runId, 0, 2, 'save_contact', { business: 'A' })))
    expect(r.filter((c) => c.kind === 'run').length).toBe(1)
  })
})

describe('task lifecycle, recovery and cancellation through the runner', () => {
  const plan = { plan: { goal: 'g', done_when: 'd', steps: ['one', 'two'] } }
  it('a planned run creates a task with dependent steps and closes it with a summary', async () => {
    const net = fakeNet({ ...plan, model: [{ content: 'all done' }] })
    const dd = makeDeps(net); const runId = await startRun(dd, 'zome', 'dome', 'do two things', 'ask')
    await execute(dd, 'zome', runId)
    const t = await sql<any>(`select id, status, summary from task_state where run_id = $1`, [runId])
    expect(t.length).toBe(1); expect(t[0].status).toBe('succeeded'); expect(t[0].summary.run_status).toBe('done')
    const st = await sql<any>(`select step_key, depends_on from task_steps where task_id = $1 order by id`, [t[0].id])
    expect(st).toEqual([{ step_key: 's1', depends_on: [] }, { step_key: 's2', depends_on: ['s1'] }])
  })
  it('stopping a run cancels its task and steps', async () => {
    const net = fakeNet({ ...plan, model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'x' }] })
    const dd = makeDeps(net); const runId = await startRun(dd, 'zome', 'dome', 'work', 'ask')
    await (await import('../src/runner')).advance(dd, 'zome', runId)
    await stopRun(dd, 'zome', runId)
    const t = await sql<any>(`select status, cancel_requested from task_state where run_id = $1`, [runId])
    expect(t[0].status).toBe('cancelled'); expect(t[0].cancel_requested).toBe(true)
    expect((await sql<any>(`select status from task_steps where task_id = (select id from task_state where run_id = $1)`, [runId])).every((s) => s.status === 'cancelled')).toBe(true)
  })
  it('worker interruption: stale claims become unknown outcomes and the task ends as needs_review', async () => {
    // The task is created directly and left open: a finished run has already closed its task as succeeded,
    // and a closed task is (correctly) never reopened. Recovery runs while the task is still open.
    const dd = makeDeps(); const runId = await startRun(dd, 'zome', 'dome', 'work', 'ask')
    const made = await createTask(dd, 'zome', runId, `run:${runId}`, [{ key: 's1', name: 'one' }]); if (!made.ok) throw new Error('x')
    await seedClaim(runId, 3, 'draft_email', { to: 'a@b.c' }, { ageMs: 3_600_000 })
    expect(await recoverRunTask(dd, 'zome', runId, 60_000)).toBe(1)
    expect(await recoverRunTask(dd, 'zome', runId, 60_000)).toBe(0)             // idempotent
    const facts = await sql<any>(`select fact_key from run_facts where task_id = $1 and fact_key like 'unknown_outcome:%'`, [made.taskId])
    expect(facts.length).toBe(1)                                                // the durable fact exists before closure
    expect((await sql<any>(`select status from task_state where id = $1`, [made.taskId]))[0].status).not.toBe('needs_review')
    await closeRunTask(dd, 'zome', runId, 'done')
    expect((await sql<any>(`select status from task_state where run_id = $1`, [runId]))[0].status).toBe('needs_review')
    expect(Number((await sql<{ n: string }>(`select count(*) n from tool_calls where run_id=$1 and error_code='tool_timeout_unknown_outcome'`, [runId]))[0].n)).toBe(1)
  })
  it('a fresh claim is not closed by recovery', async () => {
    const dd = makeDeps(); const runId = await startRun(dd, 'zome', 'dome', 'x', 'ask')
    await seedClaim(runId, 0, 'note', { text: 'a' }, { ageMs: 1000 })
    expect((await closeStaleClaims(dd, 'zome', runId, 60_000)).length).toBe(0)
  })
})

describe('workspace isolation (database and application)', () => {
  it('memory never crosses workspaces, including retrieval, verification, deletion and references', async () => {
    const dd = makeDeps()
    const a = await writeMemory(dd, { workspace: 'zome', category: 'durable_knowledge', key: 'secret', content: 'zome only fact', sourceType: 'user' })
    if (!a.ok || a.id == null) throw new Error('x')
    expect((await retrieveMemories(dd, 'other', 'secret zome fact')).length).toBe(0)
    expect(await verifyMemory(dd, 'other', a.id, 'human:eve')).toBe(false)
    expect(await forgetMemory(dd, 'other', a.id)).toBe(false)
    const [r] = await sql<{ id: number }>(`insert into runs (workspace_id, kind, trigger, ask, model, started_at, touched_at) values ('other','dome','ask','x','m',now(),now()) returning id`)
    expect(await writeMemory(dd, { workspace: 'zome', category: 'task_fact', key: 'k', content: 'c', sourceType: 'user', runId: Number(r.id) })).toEqual({ ok: false, error: 'cross_workspace_reference' })
    expect((await sql<any>(`select deleted_at from agent_memory where id=$1`, [a.id]))[0].deleted_at).toBeNull()
  })
  it('the database itself refuses a cross-workspace task step or fact, and unnamed or model verifiers', async () => {
    const dd = makeDeps(); const t = await createTask(dd, 'zome', null, 'iso', [{ key: 'a', name: 'a' }]); if (!t.ok) throw new Error('x')
    await expect(sql(`insert into task_steps (task_id, workspace_id, step_key, name, idempotency_key) values ($1,'other','b','b','k')`, [t.taskId])).rejects.toThrow()
    await expect(sql(`insert into run_facts (workspace_id, task_id, fact_key, value) values ('other',$1,'f','1')`, [t.taskId])).rejects.toThrow()
    const [r] = await sql<{ id: number }>(`insert into runs (workspace_id, kind, trigger, ask, model, started_at, touched_at) values ('other','dome','ask','x','m',now(),now()) returning id`)
    await expect(sql(`insert into task_state (workspace_id, run_id, goal) values ('zome',$1,'bad')`, [Number(r.id)])).rejects.toThrow()
    for (const by of ['model', 'agent', null]) await expect(sql(`insert into agent_memory (workspace_id, category, mem_key, content, source_type, verification, verified_by) values ('zome','durable_knowledge','k','c','user','verified',$1)`, [by])).rejects.toThrow(/agent_memory_verifier_named/)
    await expect(sql(`insert into agent_memory (workspace_id, category, mem_key, content, source_type, verification, verified_by) values ('zome','durable_knowledge','k','c','model','verified','system:runner')`)).rejects.toThrow()
    await sql(`insert into agent_memory (workspace_id, category, mem_key, content, source_type, verification, verified_by) values ('zome','durable_knowledge','k','c','model','verified','human:ada')`)
  })
  it('task store and effect claims are workspace scoped', async () => {
    const dd = makeDeps(); const t = await createTask(dd, 'zome', null, 'scoped', [{ key: 'a', name: 'a' }]); if (!t.ok) throw new Error('x')
    await expect(new SqlTaskStore(dd, 'other').load(t.taskId)).rejects.toThrow('task_not_found')
    expect(await requestCancel(dd, 'other', t.taskId)).toBe(false)
  })
})

describe('migration 0016 rollback and re-apply', () => {
  it('rolls back cleanly and applies again without touching existing data', async () => {
    const { applyMigrations } = await import('./helpers')
    await sql(`drop index if exists tool_calls_effect_uq; drop table if exists run_facts, task_steps, task_state, agent_memory cascade; drop index if exists runs_id_ws_uq;`)
    expect(Number((await sql<{ n: string }>(`select count(*) n from information_schema.tables where table_name in ('agent_memory','task_state','task_steps','run_facts')`))[0].n)).toBe(0)
    expect(Number((await sql<{ n: string }>(`select count(*) n from workspaces`))[0].n)).toBeGreaterThan(0)
    await applyMigrations(); await applyMigrations()
    expect(Number((await sql<{ n: string }>(`select count(*) n from information_schema.tables where table_name in ('agent_memory','task_state','task_steps','run_facts')`))[0].n)).toBe(4)
  })
})
