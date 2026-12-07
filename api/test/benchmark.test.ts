import { describe, it, expect } from 'vitest'
import { runBenchmark, BENCH_TASKS } from '../src/benchmark'
import type { Provider } from '../src/model-registry'

const GOOD: Record<string, string> = {
  'extract-listing': '{"name":"Admiralty Clinic","phone":"+234 803 123 4567"}',
  'classify-reply': '{"label":"unsubscribe"}',
  'plan-shape': '{"goal":"g","done_when":"d","steps":["a","b","c"]}',
}
const byUser = (u: string) => BENCH_TASKS.find((t) => t.user === u)!.id
// Mock providers: deterministic, no network. These measure the SCORER, not any real model.
const mock = (answer: (id: string, model: string) => string | Error): Provider => ({ name: 'mock', async complete(model, req) {
  const a = answer(byUser(req.user), model)
  if (a instanceof Error) throw a
  return { ok: true, text: a, model, usage: { tokensIn: 100, tokensOut: 50 }, latencyMs: model.includes('20b') ? 100 : 300 }
} })

describe('benchmark scorer (mock provider)', () => {
  it('scores correct, wrong, invalid-JSON and failing answers differently', async () => {
    const p = mock((id, m) => m === 'a' ? GOOD[id] : m === 'b' ? (id === 'classify-reply' ? '{"label":"interested"}' : GOOD[id]) : m === 'c' ? 'not json' : new Error('down'))
    const [a, b, c, d] = await runBenchmark(p, ['a', 'b', 'c', 'd'])
    expect(a.successRate).toBe(1); expect(a.jsonValidity).toBe(1)
    expect(b.successRate).toBeCloseTo(2 / 3, 6); expect(b.failures[0].id).toBe('classify-reply')
    expect(c.successRate).toBe(0); expect(c.jsonValidity).toBe(0)
    expect(d.failureRate).toBe(1)
  })
  it('records tokens, median latency and cost only where the price is known', async () => {
    const [x, y] = await runBenchmark(mock((id) => GOOD[id]), ['openai/gpt-oss-20b', 'llama-3.3-70b-versatile'])
    expect(x.tokensIn).toBe(300); expect(x.latencyMsMedian).toBe(100)
    expect(x.costUsd).toBeCloseTo((300 / 1e6) * 0.075 + (150 / 1e6) * 0.30, 9)
    expect(y.costUsd).toBeNull()
  })
})
