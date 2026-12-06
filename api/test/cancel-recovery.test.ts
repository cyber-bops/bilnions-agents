import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, chats as agentCalls } from './helpers'
import type { Deps } from '../src/env'
import { startRun, advance, stopRun } from '../src/runner'
import { resumeRuns } from '../src/schedule'
import { TOOLS, type Ctx } from '../src/tools'
import { Cancelled, abortable, renewLease, isActive, watchCancel, cancelRunWork } from '../src/cancel'
import { recoveryConfig } from '../src/recovery'
import { resolveBudget } from '../src/budget'
import * as discovery from '../src/discovery'

beforeEach(fresh)
afterAll(() => pool.end())

const T0 = new Date('2026-12-07T09:00:00Z')
const chats = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url.endsWith('/chat/completions'))
const addContact = async (business: string, email: string) =>
  Number((await sql<{ id: number }>(`insert into contacts (workspace_id, business, email) values ('zome', $1, $2) returning id`, [business, email]))[0].id)
const run = async (id: number) => (await sql<any>('select * from runs where id = $1', [id]))[0]

// Runs `once` just before the first statement that matches, then lets it through:
// this puts a Stop (or a timeout) exactly between a check and a write.
function intercept(d: Deps, when: (text: string, params: unknown[]) => boolean, once: () => Promise<unknown>): Deps {
  let fired = false
  return { ...d, sql: async (t, p = []) => { if (!fired && when(t, p as unknown[])) { fired = true; await once() } return d.sql(t, p) } }
}

describe('Phase C item 4: true cancellation', () => {
  it('a stop that lands just before the approval insert creates no approval', async () => {
    const ct = await addContact('Race Clinic', 'desk@race.example')
    const base = makeDeps(fakeNet({ model: [{ calls: [{ name: 'draft_email', args: { contact_id: ct, subject: 'Hi', body: 'Hello' } }] }, { content: 'done' }] }), () => T0)
    const id = await startRun(base, 'zome', 'dome', 'write', 'ask')
    const d = intercept(base, (t) => t.includes('insert into approvals'), () => stopRun(base, 'zome', id))
    expect(await advance(d, 'zome', id)).toBe('stopped')
    expect(await sql('select 1 from approvals where run_id = $1', [id])).toHaveLength(0)
    const [call] = await sql<any>(`select ok, error_code from tool_calls where run_id = $1 and tool = 'draft_email'`, [id])
    expect(call).toMatchObject({ ok: false, error_code: 'cancelled' })
    expect((await run(id)).status).toBe('stopped')
  })

  it('a stop that lands just before the contact insert saves no contact', async () => {
    const base = makeDeps(fakeNet({ model: [{ calls: [{ name: 'save_contact', args: { business: 'Race Clinic', place_id: 'p-race' } }] }, { content: 'done' }] }), () => T0)
    const id = await startRun(base, 'zome', 'dome', 'save', 'ask')
    const d = intercept(base, (t) => t.includes('insert into contacts'), () => stopRun(base, 'zome', id))
    expect(await advance(d, 'zome', id)).toBe('stopped')
    expect(await sql(`select 1 from contacts where source = 'agent:dome'`)).toHaveLength(0)
  })

  it('a stop that lands just before the memory insert saves no memory', async () => {
    const base = makeDeps(fakeNet({ model: [{ calls: [{ name: 'remember', args: { text: 'Prefers short emails' } }] }, { content: 'done' }] }), () => T0)
    const id = await startRun(base, 'zome', 'dome', 'learn', 'ask')
    const d = intercept(base, (t) => t.includes('insert into memories'), () => stopRun(base, 'zome', id))
    expect(await advance(d, 'zome', id)).toBe('stopped')
    expect(await sql('select 1 from memories where run_id = $1', [id])).toHaveLength(0)
  })

  it('a stop between two tools in one turn skips the second tool entirely', async () => {
    const ct = await addContact('Second Clinic', 'desk@second.example')
    const base = makeDeps(fakeNet({ model: [{ calls: [
      { name: 'note', args: { text: 'first' } },
      { name: 'draft_email', args: { contact_id: ct, subject: 'Hi', body: 'Hello' } },
    ] }, { content: 'done' }] }), () => T0)
    const id = await startRun(base, 'zome', 'dome', 'two', 'ask')
    const d = intercept(base, (_t, p) => p.includes('tool_end'), () => stopRun(base, 'zome', id))
    expect(await advance(d, 'zome', id)).toBe('stopped')
    const calls = await sql<any>('select tool from tool_calls where run_id = $1', [id])
    expect(calls.map((c: any) => c.tool)).toEqual(['note']) // the draft never started
    expect(await sql('select 1 from approvals where run_id = $1', [id])).toHaveLength(0)
  })

  it('a stopped run is not finished or reopened by the turn that was in flight', async () => {
    const base = makeDeps(fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'done' }] }), () => T0)
    const id = await startRun(base, 'zome', 'dome', 'go', 'ask')
    const d = intercept(base, (_t, p) => p.includes('tool_end'), () => stopRun(base, 'zome', id))
    await advance(d, 'zome', id)
    const r = await run(id)
    expect(r.status).toBe('stopped')
    expect(r.answer).toBeNull()
    expect(await advance(base, 'zome', id)).toBe('stopped') // nothing more can advance it
  })

  it('stopping cancels the discovery job the run started, and the cron sweep catches a late one', async () => {
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'dome', 'find', 'ask')
    const job = await discovery.createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', run_id: id })
    await stopRun(d, 'zome', id)
    expect((await sql<any>('select status from discovery_jobs where id = $1', [job.id]))[0].status).toBe('cancelled')

    // a job created by a tool call that was already in flight when Stop landed
    const late = await discovery.createJob(d, 'zome', { kind: 'dome', area: 'Ikeja, Lagos', run_id: id })
    expect(await cancelRunWork(d, 'zome')).toBe(1)
    expect((await sql<any>('select status from discovery_jobs where id = $1', [late.id]))[0].status).toBe('cancelled')
  })

  it('a stale Worker (superseded attempt) cannot draft or remember', async () => {
    const ct = await addContact('Stale Clinic', 'desk@stale.example')
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(`update runs set attempt = attempt + 1 where id = $1`, [id]) // a newer Worker took the run
    const ctx: Ctx = { d, ws: 'zome', kind: 'dome', runId: id, dailyLimit: 5, approvalsMade: 0, seen: '', attempt: 0, turn: 0, toolCallsUsed: () => 0 }
    const tool = (name: string) => TOOLS.dome.find((t) => t.spec.function.name === name)!
    await expect(tool('draft_email').run(ctx, { contact_id: ct, subject: 'Hi', body: 'Hello' })).rejects.toBeInstanceOf(Cancelled)
    await expect(tool('remember').run(ctx, { text: 'A fact' })).rejects.toBeInstanceOf(Cancelled)
    expect(await sql('select 1 from approvals where run_id = $1', [id])).toHaveLength(0)
    expect(await isActive(d, 'zome', id, 0)).toBe(false)
  })

  it('renewLease renews the lock and heartbeat for the current attempt only', async () => {
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    const attempt = Number((await run(id)).attempt)
    expect(await renewLease(d, 'zome', id, attempt, 90)).toBe(true)
    const r = await run(id)
    expect(new Date(r.lock_until).getTime()).toBe(T0.getTime() + 90_000)
    expect(new Date(r.heartbeat_at).getTime()).toBe(T0.getTime())
    expect(await renewLease(d, 'zome', id, attempt + 1, 90)).toBe(false)
    await stopRun(d, 'zome', id)
    expect(await renewLease(d, 'zome', id, attempt + 1, 90)).toBe(false)
  })

  it('abortable stops waiting at once and absorbs the late result', async () => {
    const ctl = new AbortController()
    let finish!: (v: string) => void
    const slow = new Promise<string>((r) => { finish = r })
    const p = abortable(slow, ctl.signal)
    ctl.abort()
    await expect(p).rejects.toBeInstanceOf(Cancelled)
    finish('late') // must not throw or leak
    await expect(abortable(Promise.resolve('x'), ctl.signal)).rejects.toBeInstanceOf(Cancelled)
    expect(await abortable(Promise.resolve('ok'), new AbortController().signal)).toBe('ok')
    const failing = abortable(Promise.reject(new Error('boom')), new AbortController().signal)
    await expect(failing).rejects.toThrow('boom')
  })

  it('watchCancel aborts the signal soon after the run is stopped, and can be ended', async () => {
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    const attempt = Number((await run(id)).attempt)
    const ctl = new AbortController()
    const stop = watchCancel(d, 'zome', id, attempt, ctl, 20)
    await new Promise((r) => setTimeout(r, 70))
    expect(ctl.signal.aborted).toBe(false) // still active
    await stopRun(d, 'zome', id)
    await new Promise((r) => setTimeout(r, 120))
    expect(ctl.signal.aborted).toBe(true)
    stop()
  })
})

describe('Phase C item 3: heartbeat recovery and the wall-clock budget', () => {
  const stale = async (id: number, p: { started?: string; alive?: string; lock?: string | null; budget?: object }) =>
    sql(`update runs set started_at = coalesce($2::timestamptz, started_at), heartbeat_at = coalesce($3::timestamptz, heartbeat_at),
                          touched_at = coalesce($3::timestamptz, touched_at), lock_until = $4::timestamptz, budget = coalesce($5::jsonb, budget) where id = $1`,
      [id, p.started ?? null, p.alive ?? null, p.lock ?? null, p.budget ? JSON.stringify(p.budget) : null])

  it('reads its thresholds from the environment, clamped, with the old values as defaults', () => {
    const cfg = (env: Record<string, string>) => recoveryConfig(makeDeps(fakeNet(), () => T0, env))
    expect(cfg({})).toEqual({ staleMs: 60_000, abandonMs: 1_800_000, maxWallSeconds: 1800 })
    expect(cfg({ RUN_STALE_SECONDS: '5' }).staleMs).toBe(15_000) // clamped up
    expect(cfg({ RUN_STALE_SECONDS: 'abc' }).staleMs).toBe(60_000) // bad value: default
    expect(cfg({ RUN_STALE_SECONDS: '900', RUN_ABANDON_SECONDS: '100' }).abandonMs).toBe(1_800_000) // never below 2x stale
    expect(resolveBudget({}, 600).max_wall_seconds).toBe(600)
    expect(resolveBudget({ max_wall_seconds: 0 }, 600).max_wall_seconds).toBe(0)
    expect(resolveBudget({ max_wall_seconds: 90 }, 600).max_wall_seconds).toBe(90)
  })

  it('fails a dead run past its own wall-clock budget, with the reason recorded', async () => {
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    await stale(id, { started: '2026-12-07T08:40:00Z', alive: '2026-12-07T08:50:00Z', budget: { max_wall_seconds: 600 } })
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 0, failed: 1 })
    const r = await run(id)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('The run took too long and was stopped')
    const ev = await sql<any>(`select type, payload from run_events where run_id = $1 and payload->>'by' = 'recovery' order by seq`, [id])
    expect(ev.map((e: any) => e.type)).toEqual(['budget', 'status'])
    expect(ev[0].payload).toMatchObject({ kind: 'wall_clock', limit_seconds: 600 })
    expect(ev[1].payload).toMatchObject({ reason: 'wall_clock' })
  })

  it('resumes, not fails, a dead run that is inside a larger budget', async () => {
    const net = fakeNet({ model: [{ content: 'resumed ok' }] })
    const d = makeDeps(net, () => T0)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    await stale(id, { started: '2026-12-07T08:20:00Z', alive: '2026-12-07T08:50:00Z', budget: { max_wall_seconds: 7200 } })
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 1, failed: 0 })
    expect(await run(id)).toMatchObject({ status: 'done', answer: 'resumed ok' })
  })

  it('a budget of 0 means no wall-clock cap: only abandonment can fail it', async () => {
    const net = fakeNet({ model: [{ content: 'ok' }] })
    const d = makeDeps(net, () => T0, { RUN_ABANDON_SECONDS: '900' })
    const a = await startRun(d, 'zome', 'block', 'recent', 'ask')
    await stale(a, { started: '2026-12-07T01:00:00Z', alive: '2026-12-07T08:55:00Z', budget: { max_wall_seconds: 0 } }) // 5 min silent
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 1, failed: 0 })
    const b = await startRun(d, 'zome', 'block', 'abandoned', 'ask')
    await stale(b, { started: '2026-12-07T01:00:00Z', alive: '2026-12-07T08:30:00Z', budget: { max_wall_seconds: 0 } }) // 30 min silent
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 0, failed: 1 })
    expect((await run(b)).error).toBe('The run stopped responding and was stopped')
  })

  it('RUN_STALE_SECONDS decides when a quiet run is resumed', async () => {
    const quiet = '2026-12-07T08:55:00Z' // 5 minutes without a heartbeat
    const patient = makeDeps(fakeNet(), () => T0, { RUN_STALE_SECONDS: '600' })
    const a = await startRun(patient, 'zome', 'block', 'go', 'ask')
    await stale(a, { alive: quiet })
    expect(await resumeRuns(patient, 'zome')).toEqual({ resumed: 0, failed: 0 })
    expect((await run(a)).status).toBe('running')
    const net = fakeNet({ model: [{ content: 'ok' }] })
    const eager = makeDeps(net, () => T0)
    expect(await resumeRuns(eager, 'zome')).toEqual({ resumed: 1, failed: 0 })
  })

  it('never resumes or fails a live run, even one past its soft limits', async () => {
    const net = fakeNet()
    const d = makeDeps(net, () => T0)
    const held = await startRun(d, 'zome', 'block', 'locked', 'ask')
    await stale(held, { started: '2026-12-07T05:00:00Z', alive: '2026-12-07T08:00:00Z', lock: '2026-12-07T09:01:00Z' }) // lock held
    const beating = await startRun(d, 'zome', 'block', 'beating', 'ask')
    await stale(beating, { started: '2026-12-07T05:00:00Z', alive: '2026-12-07T08:59:30Z' }) // heartbeat 30s ago
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 0, failed: 0 })
    expect(chats(net)).toHaveLength(0)
    expect((await run(held)).status).toBe('running')
    expect((await run(beating)).status).toBe('running')
  })

  // One execution of a fresh run is two chat requests: the planning call, then the
  // agent's own turn. So "once" is asserted precisely: one agent call, one planning
  // call, and one claimed attempt. Any second execution would show up in all three.
  const planCalls = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => String(c.body?.messages?.[0]?.content ?? '').startsWith('[[plan]]'))

  it('two crons at once run a stale run exactly once', async () => {
    const net = fakeNet({ model: [{ content: 'once' }] })
    const d = makeDeps(net, () => T0)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    await stale(id, { alive: '2026-12-07T08:50:00Z' })
    await Promise.all([resumeRuns(d, 'zome'), resumeRuns(d, 'zome')])
    expect(agentCalls(net)).toHaveLength(1)
    expect(planCalls(net)).toHaveLength(1)
    expect(await run(id)).toMatchObject({ status: 'done', answer: 'once', attempt: 1 })
  })

  it('many crons at once run each of several stale runs exactly once', async () => {
    const net = fakeNet({ model: [{ content: 'a' }, { content: 'b' }, { content: 'c' }] })
    const d = makeDeps(net, () => T0)
    const ids: number[] = []
    for (const ask of ['one', 'two', 'three']) {
      const id = await startRun(d, 'zome', 'block', ask, 'ask')
      await stale(id, { alive: '2026-12-07T08:50:00Z' })
      ids.push(id)
    }
    await Promise.all([1, 2, 3, 4, 5].map(() => resumeRuns(d, 'zome')))
    expect(agentCalls(net)).toHaveLength(3)
    expect(planCalls(net)).toHaveLength(3)
    for (const id of ids) expect(await run(id)).toMatchObject({ status: 'done', attempt: 1 })
    // every job ended completed, none left open or dead-lettered
    expect(await sql(`select 1 from job_queue where run_id = any($1) and (completed_at is null or last_error is not null)`, [ids])).toHaveLength(0)
  })

  it('recovery that fails a run fences the Worker that was still going', async () => {
    const base = makeDeps(fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'done' }] }), () => T0)
    const id = await startRun(base, 'zome', 'block', 'go', 'ask')
    // mid-turn the Worker's lease lapses and recovery decides the run is over budget
    const d = intercept(base, (_t, p) => p.includes('tool_end'), async () => {
      await stale(id, { started: '2026-12-07T07:00:00Z', alive: '2026-12-07T08:00:00Z', lock: null })
      await resumeRuns(base, 'zome')
    })
    expect(await advance(d, 'zome', id)).toBe('failed')
    const r = await run(id)
    expect(r.status).toBe('failed')
    expect(r.answer).toBeNull() // the late turn could not finish it as done
  })
})
