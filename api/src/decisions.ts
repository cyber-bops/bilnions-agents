import type { Deps } from './env'

// Judgment calls. When an agent reaches a choice only the person can make (a
// tone, a target, whether to include something), it asks once with a
// recommendation. The answer is kept and given to that agent on every later run,
// so the same question is never asked twice.

export type Decision = {
  id: number; kind: string | null; question: string; options: string[]; recommendation: string | null; why: string | null
  answer: string | null; run_id: number | null; created_at: string; answered_at: string | null
}

// The question with case, punctuation and filler removed, to find one already asked
export function questionKey(q: string): string {
  return String(q ?? '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(should|i|we|can|could|would|you|do|does|the|a|an|to|for|of|or|and|it|is|be|please|ok|okay)\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
}

export async function ask(d: Deps, ws: string, kind: string, runId: number, input: { question: string; options?: string[]; recommendation?: string; why?: string }):
  Promise<{ already: Decision } | { asked: Decision } | { error: string }> {
  const question = String(input.question ?? '').trim().slice(0, 300)
  if (question.length < 8) return { error: 'Ask a full question.' }
  const key = questionKey(question)
  // answered before: the answer stands, no new question
  const [prev] = await d.sql<Decision>(
    `select * from decisions where workspace_id = $1 and (kind = $2 or kind is null) and question_key = $3 and retired_at is null
      order by answered_at desc nulls last, id desc limit 1`, [ws, kind, key])
  if (prev?.answer) return { already: prev }
  if (prev && !prev.answer) return { asked: prev } // still waiting: the same question is not asked twice
  const [open] = await d.sql<{ n: number }>(`select count(*)::int n from decisions where workspace_id = $1 and run_id = $2`, [ws, runId])
  if (open.n >= 3) return { error: 'You have asked three questions in this run. Carry on with your recommendations and list the open questions in your answer.' }
  const options = (input.options ?? []).map((o) => String(o).trim().slice(0, 120)).filter(Boolean).slice(0, 4)
  const [row] = await d.sql<Decision>(
    `insert into decisions (workspace_id, kind, question, question_key, options, recommendation, why, run_id, created_at)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9) returning *`,
    [ws, kind, question, key, JSON.stringify(options), input.recommendation ? String(input.recommendation).slice(0, 300) : null,
      input.why ? String(input.why).slice(0, 300) : null, runId, d.now()])
  return { asked: row }
}

// The person answers. A running run reads the answer before its next step; a
// finished one is picked up again in the same conversation.
export async function answer(d: Deps, ws: string, id: number, text: string, opts: { everyone?: boolean } = {}):
  Promise<{ decision: Decision; delivered: 'note' | 'new_run' | 'kept' } | { error: string; status: number }> {
  const a = String(text ?? '').trim().slice(0, 500)
  if (!a) return { error: 'Write an answer.', status: 400 }
  const [row] = await d.sql<Decision>(
    `update decisions set answer = $3, answered_at = $4, kind = case when $5 then null else kind end
      where workspace_id = $1 and id = $2 and retired_at is null returning *`, [ws, id, a, d.now(), !!opts.everyone])
  if (!row) return { error: 'No such question.', status: 404 }
  if (!row.run_id) return { decision: row, delivered: 'kept' }
  const msg = `My answer to your question "${row.question}": ${a}`
  const [n] = await d.sql<{ id: number }>(
    `insert into run_notes (workspace_id, run_id, text, created_at)
     select $1, $2, $3, $4 where exists (select 1 from runs where workspace_id = $1 and id = $2 and status = 'running') returning id`,
    [ws, row.run_id, msg, d.now()])
  if (n) return { decision: row, delivered: 'note' }
  // the run has finished: carry on in the same conversation with the answer
  const [r] = await d.sql<{ kind: string; busy: boolean }>(
    `select kind, exists (select 1 from runs x where x.workspace_id = $1 and x.kind = runs.kind and x.status = 'running') busy from runs where workspace_id = $1 and id = $2`, [ws, row.run_id])
  if (!r || r.busy) return { decision: row, delivered: 'kept' }
  const { startRun } = await import('./runner')
  await startRun(d, ws, r.kind, `${msg}\n\nCarry on with that.`, 'ask', row.run_id)
  return { decision: row, delivered: 'new_run' }
}

// What an agent is told at the start of every run
export async function decisionsFor(d: Deps, ws: string, kind: string): Promise<string> {
  const rows = await d.sql<{ question: string; answer: string }>(
    `select question, answer from decisions where workspace_id = $1 and (kind = $2 or kind is null) and answer is not null and retired_at is null
      order by answered_at desc limit 25`, [ws, kind])
  if (!rows.length) return ''
  return `Decisions the person has already made (follow them; never ask these again):\n${rows.map((r) => `- ${r.question.slice(0, 160)} → ${r.answer.slice(0, 200)}`).join('\n')}`
}
