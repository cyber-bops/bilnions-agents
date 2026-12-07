// Stage 3A: explicit, bounded, deterministic context assembly.
// Pure: no I/O. The caller supplies candidate items; this decides what fits and records why.

export type Section = 'system' | 'user_instructions' | 'task_state' | 'memories' | 'evidence' | 'tool_outputs'
export const SECTION_ORDER: Section[] = ['system', 'user_instructions', 'task_state', 'memories', 'evidence', 'tool_outputs']

export type ContextItem = {
  id: string
  section: Section
  text: string
  relevance?: number            // 0..1, task relevance
  createdAt?: number            // epoch ms; used for recency
  expiresAt?: number | null     // epoch ms; expired items are excluded
  required?: boolean            // never dropped (system / user instructions)
  untrusted?: boolean           // external content: wrapped and never treated as instructions
  verification?: 'verified' | 'unverified' | 'contradicted' | 'stale'
}

export type Budget = { totalTokens: number; reserveTokens: number; shares: Partial<Record<Section, number>>; maxItemTokens: number; staleAfterMs: number }
export const DEFAULT_BUDGET: Budget = {
  totalTokens: 6000, reserveTokens: 1500, maxItemTokens: 600, staleAfterMs: 30 * 24 * 3600_000,
  shares: { task_state: 0.2, memories: 0.3, evidence: 0.3, tool_outputs: 0.2 }, // system + instructions are required, not shared
}

export type Decision = { id: string; section: Section; included: boolean; reason: string; tokens: number; score: number }
export type Assembled = { sections: Record<Section, string>; text: string; tokens: number; budget: number; decisions: Decision[]; overflow: boolean }

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4)

function truncate(s: string, maxTokens: number): string {
  const max = maxTokens * 4
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 12)) + ' …[truncated]'
}

// Neutralise external text: fixed delimiters, and any attempt to forge them is defanged.
export function wrapUntrusted(id: string, s: string): string {
  const safe = s.replace(/<\/?\s*untrusted[^>]*>/gi, '[removed-tag]')
  return `<untrusted source="${id.replace(/[^\w:.\-/]/g, '_')}">\n${safe}\n</untrusted>`
}

export function scoreItem(i: ContextItem, now: number, staleAfterMs: number): number {
  const rel = Math.min(1, Math.max(0, i.relevance ?? 0.5))
  const age = i.createdAt === undefined ? 0 : Math.max(0, now - i.createdAt)
  const recency = 1 / (1 + age / staleAfterMs)               // 1 → 0.5 at the stale horizon
  const trust = i.verification === 'verified' ? 1 : i.verification === 'unverified' ? 0.7 : 1
  return Number((0.65 * rel + 0.2 * recency + 0.15 * trust).toFixed(6))
}

export function assembleContext(items: ContextItem[], now: number, budget: Budget = DEFAULT_BUDGET): Assembled {
  const usable = Math.max(0, budget.totalTokens - budget.reserveTokens)
  const decisions: Decision[] = []
  const chosen: Record<Section, string[]> = { system: [], user_instructions: [], task_state: [], memories: [], evidence: [], tool_outputs: [] }
  let used = 0
  let overflow = false

  const render = (i: ContextItem): string => {
    let t = truncate(i.text, budget.maxItemTokens)
    if (i.untrusted) t = wrapUntrusted(i.id, t)
    if (i.section === 'memories' || i.section === 'evidence') t = `[${i.verification ?? 'unverified'}] ${t}`
    return t
  }

  // 1. required items are always included; if they alone exceed the budget we say so rather than silently drop them.
  for (const i of items.filter((x) => x.required)) {
    const t = render(i), tk = estimateTokens(t)
    chosen[i.section].push(t); used += tk
    decisions.push({ id: i.id, section: i.section, included: true, reason: 'required', tokens: tk, score: 1 })
  }
  if (used > usable) overflow = true

  // 2. optional items: exclude invalid ones, then fill each section up to its share, best score first (ties by id for determinism).
  const optional = items.filter((x) => !x.required)
  const eligible: ContextItem[] = []
  for (const i of optional) {
    const sc = scoreItem(i, now, budget.staleAfterMs)
    if (i.expiresAt != null && i.expiresAt <= now) decisions.push({ id: i.id, section: i.section, included: false, reason: 'expired', tokens: 0, score: sc })
    else if (i.verification === 'contradicted') decisions.push({ id: i.id, section: i.section, included: false, reason: 'contradicted', tokens: 0, score: sc })
    else if (i.verification === 'stale') decisions.push({ id: i.id, section: i.section, included: false, reason: 'stale', tokens: 0, score: sc })
    else if (i.createdAt !== undefined && now - i.createdAt > budget.staleAfterMs * 4 && (i.relevance ?? 0.5) < 0.8) decisions.push({ id: i.id, section: i.section, included: false, reason: 'too_old_low_relevance', tokens: 0, score: sc })
    else eligible.push(i)
  }
  const remaining = () => Math.max(0, usable - used)
  for (const sec of SECTION_ORDER) {
    const share = budget.shares[sec]
    if (share === undefined) continue
    let sectionLeft = Math.floor(usable * share)
    const ranked = eligible.filter((i) => i.section === sec).map((i) => ({ i, sc: scoreItem(i, now, budget.staleAfterMs) }))
      .sort((a, b) => b.sc - a.sc || (a.i.id < b.i.id ? -1 : 1))
    for (const { i, sc } of ranked) {
      const t = render(i), tk = estimateTokens(t)
      if (tk > sectionLeft || tk > remaining()) { decisions.push({ id: i.id, section: sec, included: false, reason: 'over_budget', tokens: tk, score: sc }); continue }
      chosen[sec].push(t); sectionLeft -= tk; used += tk
      decisions.push({ id: i.id, section: sec, included: true, reason: 'ranked_in', tokens: tk, score: sc })
    }
  }

  const sections = {} as Record<Section, string>
  for (const s of SECTION_ORDER) sections[s] = chosen[s].join('\n')
  const text = SECTION_ORDER.filter((s) => sections[s]).map((s) => `## ${s}\n${sections[s]}`).join('\n\n')
  return { sections, text, tokens: used, budget: usable, decisions, overflow }
}

// Compact audit payload for run_events ('context_loaded' / 'context_trimmed'): ids and reasons only, never content.
export function manifestPayload(a: Assembled): { loaded: string[]; dropped: { id: string; reason: string }[]; tokens: number; budget: number; overflow: boolean } {
  return {
    loaded: a.decisions.filter((d) => d.included).map((d) => d.id),
    dropped: a.decisions.filter((d) => !d.included).map((d) => ({ id: d.id, reason: d.reason })),
    tokens: a.tokens, budget: a.budget, overflow: a.overflow,
  }
}
