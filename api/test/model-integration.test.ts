import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, applyMigrations, pool, sql, fakeNet, makeDeps } from './helpers'
import { startRun, execute } from '../src/runner'
import { selectModel } from '../src/model-select'
import { groqProvider } from '../src/groq'
import { runBenchmark } from '../src/benchmark'
import { MODEL_REGISTRY, DEFAULT_MODEL } from '../src/model-registry'
import { PROFILES } from '../src/model-profiles'
import { cleanupExpired } from '../src/retention'

// Needs the local test database (npm run db:up), like the other DB tests.
beforeEach(fresh)
afterAll(() => pool.end())

describe('routing selection (runner path)', () => {
  it('defaults to the most preferred strong model and keeps the whole decision', async () => {
    const d = makeDeps(fakeNet())
    const s = await selectModel(d, 'planning', 'agent/own-model')
    expect(s.chosen).toBe(DEFAULT_MODEL)
    expect(s.policy).toBe('quality')
    expect(s.candidates).toHaveLength(MODEL_REGISTRY.length)
  })
  it('skips models the account does not offer', async () => {
    const d = makeDeps(fakeNet({ available: ['qwen/qwen3.8-27b', 'llama-3.1-8b-instant'] } as any))
    expect((await selectModel(d, 'reviewing', 'x')).chosen).toBe('qwen/qwen3.8-27b')
  })
  it('cost policy picks a light model for light work, never for planning or review', async () => {
    const d = makeDeps(fakeNet({ available: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'] } as any), undefined, { MODEL_ROUTING_POLICY: 'cost' })
    expect((await selectModel(d, 'extraction', 'x')).chosen).toBe('openai/gpt-oss-20b')
    expect((await selectModel(d, 'planning', 'x')).chosen).toBe('openai/gpt-oss-120b')
  })
  it('falls back to the best model the account has, then the agent model, and records that', async () => {
    const d = makeDeps(fakeNet({ available: ['some/unknown-model'] } as any))
    const s = await selectModel(d, 'planning', 'agent/own-model')
    expect(s.chosen).toBe('some/unknown-model'); expect(s.policy).toBe('pinned'); expect(s.reason).toMatch(/fell back/)
  })
  it('assumes the registry when the account cannot be listed', async () => {
    const d = makeDeps(fakeNet(), undefined, { GROQ_API_KEY: '' })
    expect((await selectModel(d, 'planning', 'agent/own-model')).chosen).toBe(DEFAULT_MODEL) // no list: registry assumed
  })
  it('an approved benchmark profile wins only when ICM_MODEL_ROUTING is on', async () => {
    // The fixture approves qwen for 'plan' in the test only, and restores it. An approved
    // profile is honoured only if the account actually offers that model, so the fake account must list it.
    const p = PROFILES.find((x) => x.model === 'qwen/qwen3.8-27b')!
    const was = { status: p.status, roles: p.approved_roles }
    p.status = 'approved'; p.approved_roles = ['plan']
    const offers = { available: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'] }
    try {
      const on = await selectModel(makeDeps(fakeNet(offers), undefined, { ICM_MODEL_ROUTING: '1' }), 'planning', 'x')
      expect(on.chosen).toBe('qwen/qwen3.8-27b'); expect(on.policy).toBe('approved_profile')
      // flag off: the approval is ignored
      expect((await selectModel(makeDeps(fakeNet(offers)), 'planning', 'x')).chosen).toBe(DEFAULT_MODEL)
      // flag on but the account does not offer the approved model: the gate does not hand it out
      const missing = await selectModel(makeDeps(fakeNet(), undefined, { ICM_MODEL_ROUTING: '1' }), 'planning', 'x')
      expect(missing.chosen).toBe(DEFAULT_MODEL); expect(missing.policy).toBe('quality')
      // approved for plan only: other roles do not inherit it
      expect((await selectModel(makeDeps(fakeNet(offers), undefined, { ICM_MODEL_ROUTING: '1' }), 'reviewing', 'x')).policy).toBe('quality')
    } finally { p.status = was.status; p.approved_roles = was.roles }
  })
})

describe('Groq adapter as a shared Provider', () => {
  it('returns a ModelResult and works with the benchmark scorer unchanged', async () => {
    // fakeNet is scripted: every Groq call consumes one turn, and an empty script answers 400.
    const d = makeDeps(fakeNet({ model: [{ content: 'hello' }] }))
    const r = await groqProvider(d).complete('openai/gpt-oss-120b', { task: 'summarization', system: 'Say hi', user: 'hi' })
    expect(r.ok).toBe(true); expect(r.text).toBe('hello'); expect(r.model).toBe('openai/gpt-oss-120b')
    expect(r.usage).toEqual({ tokensIn: 100, tokensOut: 20 }); expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    // the benchmark scorer runs unchanged against the real adapter: one scripted turn per task, in task order
    const d2 = makeDeps(fakeNet({ model: [
      { content: '{"name":"Admiralty Clinic","phone":"+234 803 123 4567"}' },
      { content: '{"label":"unsubscribe"}' },
      { content: '{"goal":"g","done_when":"d","steps":["a","b"]}' },
    ] }))
    const rows = await runBenchmark(groqProvider(d2), ['openai/gpt-oss-120b'])
    expect(rows[0].tasks).toBe(3); expect(rows[0].successRate).toBe(1); expect(rows[0].jsonValidity).toBe(1); expect(rows[0].failureRate).toBe(0)
  })
  it('maps a rejected key to unavailable and a malformed or rejected reply to invalid_response', async () => {
    const reply = (status: number) => { const net = fakeNet(); const d = makeDeps(net)
      d.fetch = async (u: any, i: any) => String(u).endsWith('/chat/completions') ? new Response(JSON.stringify({ error: { message: 'no' } }), { status }) : net.fetch(u, i)
      return groqProvider(d).complete('openai/gpt-oss-120b', { task: 'writing', system: 's', user: 'u' }) }
    expect((await reply(401)).errorCode).toBe('unavailable')
    expect((await reply(403)).errorCode).toBe('unavailable')
    expect((await reply(400)).errorCode).toBe('invalid_response')
    expect((await groqProvider(makeDeps(fakeNet())).complete('openai/gpt-oss-120b', { task: 'writing', system: 's', user: 'u' })).errorCode).toBe('invalid_response') // empty script
  })
  it('reports provider failures as explicit codes instead of throwing', async () => {
    expect((await groqProvider(makeDeps(fakeNet(), undefined, { GROQ_API_KEY: '' })).complete('m', { task: 'writing', system: 's', user: 'u' })).errorCode).toBe('unavailable')
    const net = fakeNet(); const d = makeDeps(net)
    d.fetch = async (u: any, i: any) => String(u).endsWith('/chat/completions')
      ? new Response(JSON.stringify({ error: { message: 'too big', code: 'request_too_large' } }), { status: 413 }) : net.fetch(u, i)
    const r = await groqProvider(d).complete('openai/gpt-oss-120b', { task: 'writing', system: 's', user: 'u' })
    expect(r.ok).toBe(false); expect(r.errorCode).toBe('too_big')
  })
})

describe('decision persistence', () => {
  it('stores the complete routing decision for planning and acting, scoped to the workspace', async () => {
    const d = makeDeps(fakeNet({ plan: { goal: 'g', done_when: 'd', steps: ['Search for clinics', 'Save them'] } } as any))
    const id = await startRun(d, 'zome', 'dome', 'Find clinics in Lekki', 'ask')
    await execute(d, 'zome', id)
    const rows = await sql<any>(`select workspace_id, task, requested_model, used_model, decision from model_calls where run_id = $1 order by id`, [id])
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r: any) => r.workspace_id === 'zome' && r.decision)).toBe(true)
    const plan = rows.find((r: any) => r.task === 'planning')
    expect(plan.decision.policy).toBe('quality')
    expect(plan.decision.chosen).toBe(plan.requested_model)
    expect(plan.decision.candidates).toHaveLength(MODEL_REGISTRY.length)
    const act = rows.find((r: any) => r.task === 'acting')
    expect(act.decision.policy).toBe('pinned'); expect(act.decision.chosen).toBe(act.requested_model)
  })
})

describe('model_calls retention', () => {
  it('migrations are safe to run twice and set a 30-day default', async () => {
    await applyMigrations(); await applyMigrations()
    const [s] = await sql<any>(`select model_calls_days from retention_settings where workspace_id = 'zome'`)
    expect(s.model_calls_days).toBe(30)
  })
  it('new rows expire in about 30 days by default', async () => {
    const d = makeDeps(fakeNet()); const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(`insert into model_calls (workspace_id, run_id, task, requested_model, outcome) values ('zome', $1, 'acting', 'm', 'ok')`, [id])
    const [r] = await sql<any>(`select extract(day from expires_at - now())::int as days from model_calls where run_id = $1`, [id])
    expect(r.days).toBeGreaterThanOrEqual(29); expect(r.days).toBeLessThanOrEqual(30)
  })
  it('prunes only expired rows, in bounded batches, and leaves unexpired rows', async () => {
    const d = makeDeps(fakeNet()); const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    for (let i = 0; i < 3; i++) await sql(`insert into model_calls (workspace_id, run_id, task, requested_model, outcome, expires_at) values ('zome', $1, 'acting', 'old', 'ok', timestamptz '2026-12-06T09:00:00Z' /* a day before the test clock */)`, [id])
    await sql(`insert into model_calls (workspace_id, run_id, task, requested_model, outcome) values ('zome', $1, 'acting', 'keep', 'ok')`, [id])
    expect((await cleanupExpired(d, 'zome', 2)).model_calls).toBe(2)
    expect((await cleanupExpired(d, 'zome', 2)).model_calls).toBe(1)
    const left = await sql<any>(`select requested_model from model_calls where run_id = $1`, [id])
    expect(left.map((r: any) => r.requested_model)).toEqual(['keep'])
  })
})
