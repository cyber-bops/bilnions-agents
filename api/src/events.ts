import type { Deps } from './env'

// Phase B: the machine record behind a run.
//
// `steps` stays the human-readable activity line the dashboard already shows.
// `run_events` is append-only and ordered: every event gets the next sequence
// number for its run, allocated by a single atomic update of `runs.event_seq`.
// Two Workers writing at once therefore cannot produce a duplicate or gap.
//
// Events are small metadata records. Full tool output lives in `tool_calls`,
// and raw provider payloads live in the discovery tables. Nothing here is a
// second source of runtime state: PostgreSQL remains authoritative.

export type RunEventType =
  | 'status'
  | 'activity'
  | 'plan'
  | 'tool_start'
  | 'tool_end'
  | 'approval'
  | 'discovery'
  | 'candidate'
  | 'error'
  | 'budget'
  | 'context_loaded'
  | 'context_trimmed'

export async function recordEvent(
  d: Deps,
  ws: string,
  runId: number,
  type: RunEventType,
  payload: Record<string, unknown> = {},
  opts: { turn?: number | null; attempt?: number | null } = {},
): Promise<number | null> {
  const rows = await d.sql<{ seq: number }>(
    `with bumped as (
       update runs set event_seq = event_seq + 1
        where workspace_id = $1 and id = $2
        returning event_seq
     )
     insert into run_events (workspace_id, run_id, seq, turn, type, payload)
     select $1, $2, bumped.event_seq, $3, $4, $5::jsonb from bumped
     returning seq`,
    [ws, runId, opts.turn ?? null, type, JSON.stringify(payload)])
  return rows[0] ? Number(rows[0].seq) : null
}

// One row per tool execution. The start row is written before the tool runs,
// so a crash mid-call still leaves a record. `attempt` binds the row to the
// turn that made it: a stale Worker cannot append activity to a newer attempt.
export async function startToolCall(
  d: Deps,
  ws: string,
  runId: number,
  turn: number,
  attempt: number,
  tool: string,
  args: unknown,
  idempotencyKey?: string | null,
): Promise<number | null> {
  const rows = await d.sql<{ id: number }>(
    `insert into tool_calls (workspace_id, run_id, turn, attempt, tool, args, idempotency_key)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     returning id`,
    [ws, runId, turn, attempt, tool, JSON.stringify(args ?? {}), idempotencyKey ?? null])
  return rows[0] ? Number(rows[0].id) : null
}

export async function finishToolCall(
  d: Deps,
  ws: string,
  id: number,
  result: { text: string; ok: boolean; errorCode?: string | null; durationMs: number; idempotencyKey?: string | null },
): Promise<void> {
  await d.sql(
    `update tool_calls
        set result = $3::jsonb, ok = $4, error_code = $5, duration_ms = $6,
            idempotency_key = coalesce($7, idempotency_key)
      where workspace_id = $1 and id = $2`,
    [ws, id, JSON.stringify({ text: result.text.slice(0, 4000) }), result.ok, result.errorCode ?? null, Math.max(0, Math.round(result.durationMs)), result.idempotencyKey ?? null])
}

// A heartbeat is a liveness mark, not a lock. The lock still decides who may
// take the next turn; the heartbeat lets recovery distinguish a Worker that
// is still working from one that has gone away.
export async function heartbeat(d: Deps, ws: string, runId: number, attempt: number): Promise<void> {
  const now = d.now()
  await d.sql(
    `update runs set heartbeat_at = $4, touched_at = $4
      where workspace_id = $1 and id = $2 and attempt = $3 and status = 'running'`,
    [ws, runId, attempt, now])
}

export async function currentStatus(d: Deps, ws: string, runId: number): Promise<string> {
  const [r] = await d.sql<{ status: string }>(`select status from runs where workspace_id = $1 and id = $2`, [ws, runId])
  return r?.status ?? 'missing'
}
