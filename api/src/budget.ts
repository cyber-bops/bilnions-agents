// Per-run budgets. The monthly token budget and the daily draft limit already
// exist; these are the tighter, per-run caps that stop one run from looping or
// spending without bound. They are deliberately small and explicit.
//
// A budget is stored as JSON on `runs.budget` so it can be set per run without
// a migration. Missing or invalid fields fall back to the defaults; a value of
// 0 means "no cap for this run" for the optional limits.

export type RunBudget = {
  max_turns: number
  max_tool_calls: number
  max_tokens: number
  max_wall_seconds: number
}

export const DEFAULT_BUDGET: RunBudget = {
  max_turns: 20,
  max_tool_calls: 60,
  max_tokens: 0,
  max_wall_seconds: 30 * 60,
}

const positive = (v: unknown, fallback: number): number => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

export function resolveBudget(raw: unknown, wallDefault: number = DEFAULT_BUDGET.max_wall_seconds): RunBudget {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BUDGET, max_wall_seconds: wallDefault }
  const b = raw as Record<string, unknown>
  return {
    max_turns: positive(b.max_turns, DEFAULT_BUDGET.max_turns),
    max_tool_calls: positive(b.max_tool_calls, DEFAULT_BUDGET.max_tool_calls),
    // 0 is allowed: it means the monthly budget is the only token cap.
    max_tokens: b.max_tokens === 0 ? 0 : positive(b.max_tokens, DEFAULT_BUDGET.max_tokens),
    max_wall_seconds: b.max_wall_seconds === 0 ? 0 : positive(b.max_wall_seconds, wallDefault),
  }
}

export function cleanBudgetInput(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== 'object') return null
  const out: Record<string, number> = {}
  for (const key of ['max_turns', 'max_tool_calls', 'max_tokens', 'max_wall_seconds'] as const) {
    const n = Number((raw as Record<string, unknown>)[key])
    if (Number.isFinite(n) && n >= 0) out[key] = Math.floor(n)
  }
  return Object.keys(out).length ? out : null
}
