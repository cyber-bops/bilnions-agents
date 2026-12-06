import type { Deps } from './env'
import { estimateCostUsd, entryOf, type TaskCategory, type ModelRoutingDecision } from './model-registry'

export type ModelCallRecord = {
  ws: string; runId: number; turn: number | null; attempt: number; task: TaskCategory
  requested: string; used?: string | null; tokensIn: number; tokensOut: number; latencyMs: number
  ok: boolean; errorCode?: string | null; stoodInFrom?: string | null; decision?: ModelRoutingDecision | null
}

/** Records one model call. A failure to record is logged (no content, no secrets) and never fails the run. */
export async function recordModelCall(d: Deps, r: ModelCallRecord): Promise<void> {
  const used = r.used ?? r.requested
  try {
    await d.sql(
      `insert into model_calls (workspace_id, run_id, turn, attempt, task, provider, requested_model, used_model, tokens_in, tokens_out, est_cost_usd, latency_ms, outcome, error_code, stood_in_from, decision, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [r.ws, r.runId, r.turn, r.attempt, r.task, entryOf(used)?.provider ?? 'groq', r.requested, used, r.tokensIn, r.tokensOut,
        estimateCostUsd(used, { tokensIn: r.tokensIn, tokensOut: r.tokensOut }), Math.round(r.latencyMs), r.ok ? 'ok' : 'error', r.errorCode ?? null, r.stoodInFrom ?? null,
        r.decision ? JSON.stringify(r.decision) : null, d.now()])
  } catch (e) {
    console.error(`model_calls insert failed: ${(e as Error).name}`)
  }
}

export type CostRow = { used_model: string | null; calls: number; tokens_in: number; tokens_out: number; est_cost_usd: number | null; p50_ms: number | null }
/** Cost and latency for one run, by model. Workspace-scoped. */
export async function costForRun(d: Deps, ws: string, runId: number): Promise<CostRow[]> {
  return d.sql<CostRow>(
    `select used_model, count(*)::int as calls, sum(tokens_in)::int as tokens_in, sum(tokens_out)::int as tokens_out,
            sum(est_cost_usd)::float as est_cost_usd, (percentile_cont(0.5) within group (order by latency_ms))::float as p50_ms
       from model_calls where workspace_id = $1 and run_id = $2 group by used_model order by used_model`, [ws, runId])
}

type Meta = { used?: string | null; usage: { prompt_tokens: number; completion_tokens: number }; stoodInFrom?: string | null }
/** Runs a model call, times it, and records it whether it succeeds or fails. The call's own result or error is passed through unchanged. */
export async function metered<T>(
  d: Deps, at: { ws: string; runId: number; turn: number | null; attempt: number; task: TaskCategory; requested: string; decision?: ModelRoutingDecision | null },
  fn: () => Promise<T>, pick: (r: T) => Meta,
): Promise<T> {
  const t0 = Date.now()
  try {
    const r = await fn(); const m = pick(r)
    await recordModelCall(d, { ...at, turn: at.turn, used: m.used, tokensIn: m.usage.prompt_tokens, tokensOut: m.usage.completion_tokens, latencyMs: Date.now() - t0, ok: true, stoodInFrom: m.stoodInFrom })
    return r
  } catch (e) {
    await recordModelCall(d, { ...at, turn: at.turn, tokensIn: 0, tokensOut: 0, latencyMs: Date.now() - t0, ok: false, errorCode: (e as Error).constructor?.name ?? 'Error' })
    throw e
  }
}
