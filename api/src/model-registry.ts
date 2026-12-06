// The single registry of models Bilnions knows about, and the pure routing
// policy that chooses among them. Capability facts live here once; groq.ts
// (preference order), api.ts (dashboard list), learn.ts (default) and
// model-profiles.ts (measured quality) all read from it.
//
// Prices are USD per 1M tokens as already recorded in scripts/benchmark-models.mjs;
// `null` means unknown and is never guessed. Quality is NOT asserted here: a
// model's measured quality stays in model-profiles.ts.

export type TaskCategory = 'planning' | 'reasoning' | 'acting' | 'reviewing' | 'extraction' | 'classification' | 'writing' | 'summarization'
export type Tier = 'strong' | 'light'
export type ModelCapability = { toolCalling: boolean; jsonOutput: boolean; streaming: boolean; contextWindow: number | null }
export type ModelPrice = { in: number; out: number } | null
export type ModelEntry = { id: string; provider: string; tier: Tier; dashboard: boolean; cap: ModelCapability; price: ModelPrice }
export type ModelUsage = { tokensIn: number; tokensOut: number }

const C = (contextWindow: number | null): ModelCapability => ({ toolCalling: true, jsonOutput: true, streaming: true, contextWindow })

// Order = preference, best first (this is groq.ts's former PREFERRED list).
export const MODEL_REGISTRY: readonly ModelEntry[] = [
  { id: 'openai/gpt-oss-120b', provider: 'groq', tier: 'strong', dashboard: true, cap: C(131072), price: { in: 0.15, out: 0.75 } },
  { id: 'qwen/qwen3.8-27b', provider: 'groq', tier: 'strong', dashboard: true, cap: C(null), price: { in: 0.29, out: 0.59 } },
  { id: 'llama-3.3-70b-versatile', provider: 'groq', tier: 'strong', dashboard: false, cap: C(null), price: null },
  { id: 'moonshotai/kimi-k2-instruct', provider: 'groq', tier: 'strong', dashboard: false, cap: C(null), price: null },
  { id: 'qwen/qwen3-32b', provider: 'groq', tier: 'strong', dashboard: false, cap: C(null), price: null },
  { id: 'openai/gpt-oss-20b', provider: 'groq', tier: 'light', dashboard: true, cap: C(131072), price: { in: 0.075, out: 0.30 } },
  { id: 'meta-llama/llama-4-maverick-17b-128e-instruct', provider: 'groq', tier: 'light', dashboard: false, cap: C(null), price: null },
  { id: 'llama-3.1-8b-instant', provider: 'groq', tier: 'light', dashboard: false, cap: C(null), price: null },
]

export const PREFERRED_IDS: string[] = MODEL_REGISTRY.map((m) => m.id)
export const DASHBOARD_MODEL_IDS: string[] = MODEL_REGISTRY.filter((m) => m.dashboard).map((m) => m.id)
export const DEFAULT_MODEL = MODEL_REGISTRY[0].id
export const entryOf = (id: string): ModelEntry | undefined => MODEL_REGISTRY.find((m) => m.id === id)

// What each task needs. Quality-sensitive work needs a strong model unless a
// person has approved a lighter one through the benchmark profile (not done yet).
export const TASK_NEEDS: Record<TaskCategory, { minTier: Tier; toolCalling?: true; jsonOutput?: true }> = {
  planning: { minTier: 'strong', jsonOutput: true },
  reasoning: { minTier: 'strong' },
  acting: { minTier: 'strong', toolCalling: true },
  reviewing: { minTier: 'strong', jsonOutput: true },
  extraction: { minTier: 'light', jsonOutput: true },
  classification: { minTier: 'light', jsonOutput: true },
  writing: { minTier: 'strong' },
  summarization: { minTier: 'light' },
}

export function estimateCostUsd(model: string, u: ModelUsage): number | null {
  const p = entryOf(model)?.price
  return p ? (u.tokensIn / 1e6) * p.in + (u.tokensOut / 1e6) * p.out : null
}

export type RoutingPolicy = 'quality' | 'cost'
export type RouteInput = {
  task: TaskCategory
  /** models the provider currently offers; empty = unknown, assume the registry */
  available?: readonly string[]
  /** models set aside right now (busy, down, out for the day) */
  unavailable?: readonly string[]
  policy?: RoutingPolicy
  estimate?: ModelUsage
  /** refuse a model whose known estimated cost exceeds this */
  maxCostUsd?: number
  /** how many times this task already failed on a cheaper choice; >0 forces a strong model */
  escalations?: number
}
export type Candidate = { model: string; accepted: boolean; reason: string }
export type DecisionPolicy = RoutingPolicy | 'pinned' | 'approved_profile'
export type ModelRoutingDecision = {
  task: TaskCategory; policy: DecisionPolicy; chosen: string | null; estimatedCostUsd: number | null
  escalated: boolean; candidates: Candidate[]; reason: string
}

/**
 * Choose a model from capabilities, task needs, availability and budget.
 * 'quality' (default) = the most-preferred acceptable model.
 * 'cost' = the cheapest acceptable model by known price; models with unknown price
 * rank after priced ones and are never assumed to be cheap.
 * Never throws: with no acceptable model, `chosen` is null and `reason` says why.
 */
export function routeModel(i: RouteInput): ModelRoutingDecision {
  const policy = i.policy ?? 'quality'
  const need = TASK_NEEDS[i.task]
  const escalated = (i.escalations ?? 0) > 0
  const minTier: Tier = escalated ? 'strong' : need.minTier
  const est = i.estimate ?? { tokensIn: 2000, tokensOut: 800 }
  const candidates: Candidate[] = MODEL_REGISTRY.map((m) => {
    const no = (reason: string): Candidate => ({ model: m.id, accepted: false, reason })
    if (i.available?.length && !i.available.includes(m.id)) return no('not offered by the provider')
    if (i.unavailable?.includes(m.id)) return no('set aside (busy or failing)')
    if (minTier === 'strong' && m.tier !== 'strong') return no(`task needs a strong model${escalated ? ' (escalated)' : ''}`)
    if (need.toolCalling && !m.cap.toolCalling) return no('no tool calling')
    if (need.jsonOutput && !m.cap.jsonOutput) return no('no JSON output')
    if (m.cap.contextWindow !== null && est.tokensIn + est.tokensOut > m.cap.contextWindow) return no('context window too small')
    const cost = estimateCostUsd(m.id, est)
    if (i.maxCostUsd !== undefined) {
      if (cost === null) return no('price unknown, so the budget cannot be verified')
      if (cost > i.maxCostUsd) return no(`estimated cost ${cost.toFixed(5)} over budget`)
    }
    return { model: m.id, accepted: true, reason: 'meets task needs' }
  })
  let ok = candidates.filter((c) => c.accepted).map((c) => c.model)
  if (policy === 'cost') {
    const rank = (id: string) => estimateCostUsd(id, est) ?? Infinity
    ok = [...ok].sort((a, b) => rank(a) - rank(b)) // stable: registry order breaks ties
  }
  const chosen = ok[0] ?? null
  return {
    task: i.task, policy, chosen, escalated, candidates,
    estimatedCostUsd: chosen ? estimateCostUsd(chosen, est) : null,
    reason: chosen ? `${chosen}: ${policy === 'cost' ? 'cheapest' : 'most preferred'} model that meets the needs of ${i.task}` : `no model meets the needs of ${i.task}`,
  }
}

/** A decision for a model a person or a measured profile chose, so every call has an auditable decision. */
export function fixedDecision(task: TaskCategory, model: string, policy: 'pinned' | 'approved_profile', reason: string): ModelRoutingDecision {
  return { task, policy, chosen: model, estimatedCostUsd: null, escalated: false, candidates: [{ model, accepted: true, reason }], reason }
}

// --- provider-independent interfaces ---------------------------------------
export type ModelRequest = { task: TaskCategory; system: string; user: string; maxTokens?: number }
export type ModelResult = { ok: boolean; text: string; model: string; usage: ModelUsage; latencyMs: number; errorCode?: ProviderErrorCode }
export type ProviderErrorCode = 'busy' | 'too_big' | 'down' | 'not_found' | 'invalid_response' | 'unavailable'
export interface Provider { name: string; complete(model: string, req: ModelRequest): Promise<ModelResult> }
