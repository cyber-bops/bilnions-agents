// Stage 3D: a side-effect tool call is claimed before it runs. The claim is a tool_calls row with an
// idempotency key, protected by a unique index, so a retried turn or a duplicate job cannot run it twice.
import type { Deps } from './env'

export type Claim =
  | { kind: 'run'; callId: number }
  | { kind: 'replay'; ok: boolean; text: string }
  | { kind: 'unknown'; text: string }

// Same run + turn + tool + arguments = the same effect. Key order in the arguments does not matter.
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
export async function effectKey(runId: number, turn: number, tool: string, args: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(`${runId}|${turn}|${tool}|${canonical(args)}`)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return 'fx:' + [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const UNKNOWN_CODE = 'tool_timeout_unknown_outcome'
const unknownText = (tool: string) => `${tool} may already have run (an earlier attempt of this step did not finish, so its outcome is UNKNOWN). It was not run again. Do not repeat it: check the current state with a read tool first, and tell the person it needs checking.`

// Tools whose effect is only on in-memory run state are not guarded: replaying them would lose that state.
export const UNGUARDED = new Set(['update_plan'])

export async function claimEffect(d: Deps, ws: string, runId: number, turn: number, attempt: number, tool: string, args: unknown): Promise<Claim> {
  const key = await effectKey(runId, turn, tool, args)
  const ins = await d.sql<{ id: number }>(
    `insert into tool_calls (workspace_id, run_id, turn, attempt, tool, args, idempotency_key)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     on conflict (run_id, idempotency_key) where idempotency_key is not null do nothing
     returning id`, [ws, runId, turn, attempt, tool, JSON.stringify(args ?? {}), key])
  if (ins[0]) return { kind: 'run', callId: Number(ins[0].id) }
  const [prev] = await d.sql<{ id: number; ok: boolean | null; error_code: string | null; result: { text?: string } | null }>(
    `select id, ok, error_code, result from tool_calls where workspace_id = $1 and run_id = $2 and idempotency_key = $3`, [ws, runId, key])
  if (!prev) return { kind: 'unknown', text: unknownText(tool) }
  if (prev.ok === true) {
    const then = (prev.result?.text ?? '').slice(0, 1500)
    // draft_email keeps its established wording (the model reads it as "already drafted", not as a failure)
    if (tool === 'draft_email') return { kind: 'replay', ok: true, text: `There is already an email drafted for this in this run, so it was not drafted again. Result then: ${then}` }
    return { kind: 'replay', ok: true, text: `Already done earlier in this run, so it was not repeated. Result then: ${then}` }
  }
  if (prev.ok === false && prev.error_code !== UNKNOWN_CODE) {
    // it ran and failed with a known outcome: take the claim over atomically, so only one retrier wins
    const won = await d.sql<{ id: number }>(
      `update tool_calls set attempt = $4, result = null, ok = null, error_code = null, created_at = now()
        where workspace_id = $1 and id = $2 and ok = false and error_code is distinct from $3 returning id`, [ws, prev.id, UNKNOWN_CODE, attempt])
    if (won[0]) return { kind: 'run', callId: Number(won[0].id) }
  }
  // unfinished (crashed or still in flight) or already unknown: never run it again
  return { kind: 'unknown', text: unknownText(tool) }
}

// A claim whose worker vanished is closed as UNKNOWN, and recorded so the task can be escalated.
// Age is judged on the database clock (created_at is written by now()), never the worker's clock.
export async function closeStaleClaims(d: Deps, ws: string, runId: number, olderThanMs: number): Promise<{ id: number; tool: string }[]> {
  return d.sql<{ id: number; tool: string }>(
    `update tool_calls set ok = false, error_code = $4, result = $5::jsonb
      where workspace_id = $1 and run_id = $2 and idempotency_key is not null and ok is null
        and created_at < now() - ($3::double precision * interval '1 millisecond')
      returning id, tool`, [ws, runId, olderThanMs, UNKNOWN_CODE, JSON.stringify({ text: 'worker interrupted; outcome unknown' })])
}
