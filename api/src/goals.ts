import type { Deps } from './env'
import { lagos, LAGOS_OFFSET_MIN } from './util'

// Goals: what the company and each agent are working towards. Progress is
// counted from what happened since the goal was set, except manual goals.

export const METRICS: Record<string, string> = {
  signed_up: 'contacts signed up', replies: 'replies received', emails_sent: 'emails sent', contacts_added: 'contacts added', manual: 'progress',
}
export type Goal = { id: number; kind: string | null; title: string; metric: string; target: number; progress: number; due: string | null; done: boolean; created_at: Date }

export async function withProgress(d: Deps, ws: string, goals: Goal[]): Promise<(Goal & { current: number })[]> {
  const out = []
  for (const g of goals) {
    const since = g.created_at
    let current = Number(g.progress)
    if (g.metric === 'signed_up') current = Number((await d.sql<{ n: string }>(`select count(*) n from contacts where workspace_id = $1 and stage = 'Signed up'`, [ws]))[0].n)
    if (g.metric === 'replies') current = Number((await d.sql<{ n: string }>(`select count(*) n from messages where workspace_id = $1 and direction = 'in' and created_at >= $2`, [ws, since]))[0].n)
    if (g.metric === 'emails_sent') current = Number((await d.sql<{ n: string }>(`select count(*) n from messages where workspace_id = $1 and direction = 'out' and created_at >= $2`, [ws, since]))[0].n)
    if (g.metric === 'contacts_added') current = Number((await d.sql<{ n: string }>(`select count(*) n from contacts where workspace_id = $1 and created_at >= $2`, [ws, since]))[0].n)
    out.push({ ...g, id: Number(g.id), target: Number(g.target), progress: Number(g.progress), current })
  }
  return out
}

export async function activeGoals(d: Deps, ws: string, kind?: string) {
  const rows = await d.sql<Goal>(`select id, kind, title, metric, target, progress, to_char(due, 'YYYY-MM-DD') due, done, created_at from goals
    where workspace_id = $1 and not done and ($2::text is null or kind is null or kind = $2) order by kind nulls first, id`, [ws, kind ?? null])
  return withProgress(d, ws, rows)
}

export function goalLine(g: Goal & { current: number }): string {
  return `${g.title}: ${g.current} of ${g.target} ${METRICS[g.metric] ?? ''}${g.due ? `, due ${g.due}` : ''}`.trim()
}

// tokens an agent has used this month, Lagos time
export async function usedThisMonth(d: Deps, ws: string, kind: string): Promise<number> {
  const l = lagos(d.now())
  const start = new Date(Date.parse(`${l.date.slice(0, 7)}-01T00:00:00Z`) - LAGOS_OFFSET_MIN * 60_000)
  const [r] = await d.sql<{ n: string }>(`select coalesce(sum(tokens_in + tokens_out), 0) n from runs where workspace_id = $1 and kind = $2 and started_at >= $3`, [ws, kind, start])
  return Number(r.n)
}
