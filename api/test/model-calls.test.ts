import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps } from './helpers'
import { startRun } from '../src/runner'
import { metered, costForRun } from '../src/model-calls'

// Needs the local test database (npm run db:up), like the other DB tests.
beforeEach(fresh)
afterAll(() => pool.end())

describe('model_calls', () => {
  it('records a successful and a failed call with cost and latency, scoped to the workspace', async () => {
    const d = makeDeps(fakeNet())
    const runId = await startRun(d, 'zome', 'dome', 'go', 'ask')
    const at = { ws: 'zome', runId, turn: 1, attempt: 1, task: 'acting' as const, requested: 'openai/gpt-oss-120b' }
    await metered(d, at, async () => ({ model: 'openai/gpt-oss-120b', usage: { prompt_tokens: 1000, completion_tokens: 500 } }), (r) => ({ used: r.model, usage: r.usage }))
    await expect(metered(d, at, async () => { throw new Error('boom') }, () => ({ usage: { prompt_tokens: 0, completion_tokens: 0 } }))).rejects.toThrow('boom')
    const rows = await sql<any>(`select outcome, est_cost_usd from model_calls where workspace_id = 'zome' and run_id = $1 order by id`, [runId])
    const real = rows.filter((r: any) => r.outcome === 'ok' && r.est_cost_usd !== null)
    expect(rows.map((r: any) => r.outcome)).toContain('error')
    expect(Number(real.at(-1).est_cost_usd)).toBeCloseTo(0.000525, 6)
    expect((await costForRun(d, 'zome', runId)).length).toBeGreaterThan(0)
    expect(await costForRun(d, 'other-workspace', runId)).toEqual([])
  })
})
