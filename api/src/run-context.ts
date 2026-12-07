// Stage 3A integration: builds the budgeted, auditable part of a run's context and keeps every model
// input inside a token budget. The agent's system prompt (skills, goals, legacy memories) is unchanged;
// this adds workspace memory and unresolved task state on top, ranked and bounded, and records why.
import type { Deps } from './env'
import { assembleContext, manifestPayload, type Assembled, type Budget, type ContextItem, DEFAULT_BUDGET, estimateTokens } from './context'
import { retrieveMemories } from './agent-memory'
import { recordEvent } from './events'

const num = (raw: string | undefined, fb: number, min: number, max: number) => { const n = Number(raw); return raw && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb }
export const extraBudget = (d: Deps): Budget => ({ ...DEFAULT_BUDGET, totalTokens: num(d.env.CONTEXT_EXTRA_TOKENS, 1200, 200, 20000), reserveTokens: 0, maxItemTokens: 250, shares: { task_state: 0.3, memories: 0.7 } })
export const inputBudget = (d: Deps): number => num(d.env.CONTEXT_INPUT_TOKENS, 5000, 2000, 100000)

export type RunContext = { text: string; assembled: Assembled | null }

// Candidate items for the extra context. Pure given its inputs; exported for tests.
export function candidateItems(mem: { id: number; category: string; mem_key: string; content: string; score: number; created_at: number; expires_at: number | null; verification: 'unverified' | 'verified' | 'contradicted' | 'stale'; source_type: string }[],
  tasks: { id: number; text: string; created_at: number }[]): ContextItem[] {
  return [
    ...mem.map((m): ContextItem => ({ id: `memory:${m.id}`, section: 'memories', text: `${m.mem_key}: ${m.content}`, relevance: Math.min(1, m.score), createdAt: m.created_at, expiresAt: m.expires_at, verification: m.verification, untrusted: m.source_type === 'external' })),
    ...tasks.map((t): ContextItem => ({ id: `task:${t.id}`, section: 'task_state', text: t.text, relevance: 0.9, createdAt: t.created_at, verification: 'verified' })),
  ]
}

export async function buildRunContext(d: Deps, ws: string, o: { kind: string; runId: number; threadId: number; ask: string; turn: number; attempt: number }): Promise<RunContext> {
  try {
    const now = d.now().getTime()
    const mem = await retrieveMemories(d, ws, o.ask, { limit: 15, now })
    // the previous run in this conversation: say so when it left an unconfirmed action or unfinished work
    const prev = await d.sql<{ id: number; summary: any; created_at: Date }>(
      `select t.id, t.summary, t.created_at from task_state t join runs r on r.id = t.run_id and r.workspace_id = t.workspace_id
        where t.workspace_id = $1 and r.thread_id = $2 and t.run_id < $3 and t.status in ('needs_review','failed','cancelled') order by t.id desc limit 1`, [ws, o.threadId, o.runId])
    const tasks = prev.map((t) => {
      const s = t.summary ?? {}
      const parts = [s.unknown_outcome?.length || s.unknown_outcome_calls ? 'an action may have run without being confirmed (check before repeating it)' : '', s.failed?.length ? `${s.failed.length} step(s) failed` : '', s.cancelled?.length ? `${s.cancelled.length} step(s) were cancelled` : ''].filter(Boolean)
      return { id: Number(t.id), text: `The previous run in this conversation ended as ${s.status ?? 'unfinished'}: ${parts.join('; ') || 'unfinished'}.`, created_at: new Date(t.created_at).getTime() }
    })
    const items = candidateItems(mem.map((m) => ({ id: m.id, category: m.category, mem_key: m.mem_key, content: m.content, score: m.score, created_at: m.created_at, expires_at: m.expires_at, verification: m.verification, source_type: m.source_type })), tasks)
    if (!items.length) return { text: '', assembled: null }
    const a = assembleContext(items, now, extraBudget(d))
    const body = [a.sections.task_state, a.sections.memories ? `Workspace memory retrieved for this task. Items marked [unverified] are leads, never facts: confirm them with a tool before relying on them or saying them to the person.\n${a.sections.memories}` : ''].filter(Boolean).join('\n\n')
    const m = manifestPayload(a)
    await recordEvent(d, ws, o.runId, 'context_loaded', { source: 'budgeted', ...m, dropped: undefined }, { turn: o.turn, attempt: o.attempt })
    if (m.dropped.length) await recordEvent(d, ws, o.runId, 'context_trimmed', { source: 'budgeted', dropped: m.dropped.slice(0, 50), budget: m.budget }, { turn: o.turn, attempt: o.attempt })
    return { text: body, assembled: a }
  } catch (e) {
    console.error('run context failed; continuing without it', (e as Error).message)   // fail open: the run is unchanged
    return { text: '', assembled: null }
  }
}

// Every model input is checked against the budget. Over budget: the compact (hard) form is used and the
// reason is recorded (counts only, never content).
export type Trim = { estimate: number; limit: number; trimmed: boolean }
export function fitMessages<M>(msgs: M[], limit: number, compact: (m: M[], hard?: boolean) => M[]): { msgs: M[]; trim: Trim } {
  const soft = compact(msgs), est = estimateTokens(JSON.stringify(soft))
  if (est <= limit) return { msgs: soft, trim: { estimate: est, limit, trimmed: false } }
  const hard = compact(msgs, true)
  return { msgs: hard, trim: { estimate: estimateTokens(JSON.stringify(hard)), limit, trimmed: true } }
}
