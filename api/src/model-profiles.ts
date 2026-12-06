// Model capability profiles.
//
// A model is not assigned a workflow role because it is cheap, new or online.
// It is assigned because the benchmark harness measured it on that role and a
// person recorded the result. Until then every profile is `unmeasured` and
// `approved_roles` is empty, so role routing has no effect.
//
// `_shared/model-profiles.md` explains the policy. The benchmark script is
// `api/scripts/benchmark-models.mjs`; it is run manually against live providers
// and its result is reviewed before a profile changes here.

export type Role = 'plan' | 'act' | 'review' | 'extract' | 'write'

export type Profile = {
  model: string
  provider: string
  status: 'unmeasured' | 'measured' | 'approved' | 'deprecated'
  approved_roles: Role[]
  benchmark?: {
    harness_version: string
    ran_at: string
    tasks: number
    success_rate: number
    unsupported_claims?: number
    tool_arg_validity?: number
    json_validity?: number
    latency_ms_median?: number
    latency_ms_p95?: number
    cost_per_task_usd?: number
  }
}

// Current state: no role has been benchmarked, so nothing is approved.
export const PROFILES: Profile[] = [
  { model: 'openai/gpt-oss-120b', provider: 'groq', status: 'unmeasured', approved_roles: [] },
  { model: 'qwen/qwen3.8-27b', provider: 'groq', status: 'unmeasured', approved_roles: [] },
  { model: 'openai/gpt-oss-20b', provider: 'groq', status: 'unmeasured', approved_roles: [] },
]

export function approvedFor(role: Role, available: string[] = []): string | null {
  const hit = PROFILES.find((p) => p.status === 'approved' && p.approved_roles.includes(role) && (!available.length || available.includes(p.model)))
  return hit?.model ?? null
}

// Pick the model for a role. When routing is off, or no model is approved for
// the role, the caller's fallback (the agent's configured model) is used. A
// merely available model never inherits another model's role.
export function pickModel(role: Role, fallback: string, opts: { enabled: boolean; available?: string[] }): { model: string; routed: boolean; reason: string } {
  if (!opts.enabled) return { model: fallback, routed: false, reason: 'routing off' }
  const approved = approvedFor(role, opts.available)
  if (approved) return { model: approved, routed: true, reason: `approved for ${role}` }
  return { model: fallback, routed: false, reason: `no model approved for ${role}` }
}

export function routingEnabled(env: { ICM_MODEL_ROUTING?: string }): boolean {
  return /^(1|true|on|yes)$/i.test(String(env.ICM_MODEL_ROUTING ?? ''))
}
