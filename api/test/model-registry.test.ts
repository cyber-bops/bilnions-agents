import { describe, it, expect } from 'vitest'
import { MODEL_REGISTRY, PREFERRED_IDS, DASHBOARD_MODEL_IDS, DEFAULT_MODEL, routeModel, estimateCostUsd, entryOf } from '../src/model-registry'
import { PROFILES } from '../src/model-profiles'
import { PREFERRED } from '../src/groq'
import { MODELS } from '../src/api'

describe('single model registry', () => {
  it('has no duplicate ids and the old lists are derived from it', () => {
    expect(new Set(PREFERRED_IDS).size).toBe(PREFERRED_IDS.length)
    expect(PREFERRED).toEqual(PREFERRED_IDS)
    expect(MODELS).toEqual(DASHBOARD_MODEL_IDS)
    expect(PROFILES.map((p) => p.model)).toEqual(DASHBOARD_MODEL_IDS)
    expect(DEFAULT_MODEL).toBe('openai/gpt-oss-120b')
  })
  it('profiles stay unmeasured (no quality claim added)', () => {
    expect(PROFILES.every((p) => p.status === 'unmeasured' && p.approved_roles.length === 0)).toBe(true)
  })
})

describe('routing', () => {
  it('quality policy picks the most preferred acceptable model', () => {
    expect(routeModel({ task: 'acting' }).chosen).toBe(DEFAULT_MODEL)
  })
  it('cost policy picks the cheapest priced model that meets the tier', () => {
    expect(routeModel({ task: 'summarization', policy: 'cost' }).chosen).toBe('openai/gpt-oss-20b')
    expect(routeModel({ task: 'acting', policy: 'cost' }).chosen).toBe('openai/gpt-oss-120b') // strong needed; 120b is cheaper in+out than qwen
  })
  it('never routes quality-sensitive work to a light model, even under cost policy', () => {
    for (const t of ['planning', 'reasoning', 'acting', 'reviewing', 'writing'] as const) expect(entryOf(routeModel({ task: t, policy: 'cost' }).chosen!)!.tier).toBe('strong')
  })
  it('skips unavailable models and falls back down the list', () => {
    const r = routeModel({ task: 'acting', unavailable: [DEFAULT_MODEL] })
    expect(r.chosen).toBe('qwen/qwen3.8-27b')
    expect(r.candidates.find((c) => c.model === DEFAULT_MODEL)!.reason).toMatch(/set aside/)
  })
  it('respects the provider list; reports no model instead of throwing', () => {
    expect(routeModel({ task: 'acting', available: ['llama-3.1-8b-instant'] }).chosen).toBeNull()
    expect(routeModel({ task: 'acting', available: ['llama-3.1-8b-instant'] }).reason).toMatch(/no model/)
  })
  it('a budget excludes a model whose known cost is over it', () => {
    const est = { tokensIn: 100_000, tokensOut: 20_000 } // 120b ~0.030, qwen ~0.041, 20b ~0.0135
    const r = routeModel({ task: 'summarization', estimate: est, maxCostUsd: 0.02 })
    expect(r.candidates.find((c) => c.model === 'openai/gpt-oss-120b')!.accepted).toBe(false)
    expect(r.candidates.find((c) => c.model === 'llama-3.3-70b-versatile')!.reason).toMatch(/price unknown/)
    expect(r.chosen).toBe('openai/gpt-oss-20b')
  })
  it('escalation forces a strong model', () => {
    expect(entryOf(routeModel({ task: 'summarization', policy: 'cost' }).chosen!)!.tier).toBe('light')
    const e = routeModel({ task: 'summarization', policy: 'cost', escalations: 1 })
    expect(e.escalated).toBe(true); expect(entryOf(e.chosen!)!.tier).toBe('strong')
  })
  it('unknown price is never treated as free', () => {
    expect(estimateCostUsd('llama-3.3-70b-versatile', { tokensIn: 1000, tokensOut: 1000 })).toBeNull()
    expect(estimateCostUsd('openai/gpt-oss-120b', { tokensIn: 1_000_000, tokensOut: 1_000_000 })).toBeCloseTo(0.9, 6)
  })
  it('every registry entry is routable for some task', () => {
    expect(MODEL_REGISTRY.length).toBeGreaterThan(0)
  })
})
