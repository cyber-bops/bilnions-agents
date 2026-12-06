import type { Deps } from './env'

// Retention. The per-row `expires_at` column is authoritative: a row with a
// NULL expiry is deliberately held (a legal hold, or a setting changed to keep
// it), and this job never deletes it. The job only removes rows whose expiry
// has passed, and only for the workspace being processed.
//
// Contacts, messages, approvals and runs are not deleted here. They are the
// canonical business record; their retention is a separate policy decision.

const TABLES = ['run_events', 'tool_calls', 'discovery_candidates', 'discovery_jobs', 'contact_evidence'] as const
export type RetentionTable = (typeof TABLES)[number]

export async function ensureRetentionSettings(d: Deps, ws: string): Promise<void> {
  await d.sql(
    `insert into retention_settings (workspace_id) values ($1)
     on conflict (workspace_id) do nothing`, [ws])
}

export async function cleanupExpired(d: Deps, ws: string): Promise<Record<string, number>> {
  await ensureRetentionSettings(d, ws)
  const deleted: Record<string, number> = {}
  for (const table of TABLES) {
    const rows = await d.sql<{ id: number }>(
      `delete from ${table}
        where workspace_id = $1 and expires_at is not null and expires_at < $2
        returning id`, [ws, d.now()])
    deleted[table] = rows.length
  }
  return deleted
}
