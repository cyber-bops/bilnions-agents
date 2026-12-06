import type { Deps } from './env'
import { think, listModels, bestOf } from './groq'
import { DEFAULT_MODEL } from './model-registry'

// Learning from the person's edits. When a draft is approved after the person
// changed it, the draft and what they actually sent are compared, and up to
// three lasting writing lessons are kept as the agent's memories ("Writing:
// ..."). The most recent edited emails are also shown to the agent as examples
// (see editedExamples). A fix of a fact (a wrong name or number) teaches nothing
// about style, and the model is told to return no lesson for it.

const LEARN_SYS = `[[learn]] You compare a draft an assistant wrote with the version the person actually sent, and work out what the person wants done differently in future writing.
Reply as JSON: {"lessons": ["...", "..."]}
- 0 to 3 lessons. Each is one short instruction the assistant can follow next time, under 25 words, e.g. "Keep first emails under 80 words", "Open with the clinic's name, not a greeting like I hope you are well", "Sign off as Bops from Zome, no title".
- Only lasting preferences about tone, length, structure, wording, greetings, sign-off or subject lines.
- If the person only corrected a fact, a name or a typo, return {"lessons": []}.
- Never copy personal details, email addresses or figures into a lesson.`

type Payload = { subject?: string; body?: string; text?: string; original?: { subject?: string; body?: string; text?: string } }

const MAX_WRITING_MEMORIES = 15

export async function learnFromEdit(d: Deps, ws: string, approvalId: number): Promise<string[]> {
  const [a] = await d.sql<{ kind: string; type: string; payload: Payload; run_id: number | null }>(
    `select kind, type, payload, run_id from approvals where workspace_id = $1 and id = $2 and status = 'approved'`, [ws, approvalId])
  const o = a?.payload.original
  if (!a || !o) return []
  const before = a.type === 'email' ? `Subject: ${o.subject ?? a.payload.subject}\n\n${o.body ?? a.payload.body}` : String(o.text ?? '')
  const after = a.type === 'email' ? `Subject: ${a.payload.subject}\n\n${a.payload.body}` : String(a.payload.text ?? '')
  if (before.trim() === after.trim()) return []

  const model = bestOf(await listModels(d).catch(() => [])) ?? DEFAULT_MODEL
  const r = await think<{ lessons?: unknown[] }>(d, model, LEARN_SYS, `The ${a.type === 'email' ? 'email' : 'post'} the assistant drafted:\n${before.slice(0, 3000)}\n\nWhat the person sent instead:\n${after.slice(0, 3000)}`, 400)
  const lessons = (r.data?.lessons ?? []).map((x) => String(x).trim().replace(/\s+/g, ' ')).filter((x) => x.length > 8).slice(0, 3).map((x) => `Writing: ${x.slice(0, 200)}`)
  const kept: string[] = []
  for (const text of lessons) {
    const [dup] = await d.sql(`select 1 from memories where workspace_id = $1 and kind = $2 and lower(text) = lower($3)`, [ws, a.kind, text])
    if (dup) continue
    await d.sql(`insert into memories (workspace_id, kind, text, run_id) values ($1, $2, $3, $4)`, [ws, a.kind, text, a.run_id])
    kept.push(text)
  }
  // keep the newest writing lessons; older ones give way
  await d.sql(
    `delete from memories where workspace_id = $1 and kind = $2 and text like 'Writing: %' and id not in (
       select id from memories where workspace_id = $1 and kind = $2 and text like 'Writing: %' order by created_at desc, id desc limit ${MAX_WRITING_MEMORIES})`, [ws, a.kind])
  return kept
}

// The person's own edited versions, newest first: the agent writes like these.
export async function editedExamples(d: Deps, ws: string, kind: string): Promise<string> {
  const rows = await d.sql<{ type: string; payload: Payload }>(
    `select type, payload from approvals where workspace_id = $1 and kind = $2 and status = 'approved' and payload ? 'original'
      order by decided_at desc nulls last, id desc limit 2`, [ws, kind])
  if (!rows.length) return ''
  const ex = rows.map((r) => r.type === 'email' ? `Subject: ${r.payload.subject}\n${String(r.payload.body ?? '').slice(0, 700)}` : String(r.payload.text ?? '').slice(0, 700))
  return `How the person likes things written: these are drafts they approved after editing them. Match their tone, length and structure (not their facts):\n---\n${ex.join('\n---\n')}\n---`
}
