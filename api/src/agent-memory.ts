// Stage 3B: structured, provenance-aware, workspace-scoped memory.
// Pure rules first (testable without a database), then SQL storage.
import type { Deps } from './env'

export type Category = 'durable_knowledge' | 'task_fact' | 'execution_history' | 'working_context' | 'verified_research' | 'hypothesis'
export type SourceType = 'user' | 'system' | 'tool' | 'external' | 'model'
export type Verification = 'unverified' | 'verified' | 'contradicted' | 'stale'

export type Memory = {
  id: number; workspace_id: string; scope: 'workspace' | 'task' | 'run'; category: Category; mem_key: string; content: string
  source_type: SourceType; source_ref: string | null; confidence: number; verification: Verification; verified_by: string | null
  created_at: number; last_accessed_at: number | null; expires_at: number | null; superseded_by: number | null; deleted_at: number | null
}

// who may verify: a named human, the runtime itself, or a deterministic tool check. Never the model.
export const VERIFIER_RE = /^(human|system|tool):\S+$/
const DAY = 24 * 3600_000
// Default lifetime per category; null = does not expire on its own.
export const DEFAULT_TTL_MS: Record<Category, number | null> = {
  durable_knowledge: null, verified_research: 180 * DAY, task_fact: 30 * DAY, execution_history: 30 * DAY, working_context: 1 * DAY, hypothesis: 14 * DAY,
}

export type WriteInput = {
  workspace: string; category: Category; key: string; content: string; sourceType: SourceType; sourceRef?: string | null
  confidence?: number; verification?: Verification; verifiedBy?: string | null; runId?: number | null; taskId?: number | null; ttlMs?: number | null; now?: number
}

export type Validated = { ok: true; verification: Verification; confidence: number; category: Category; expiresAt: number | null } | { ok: false; error: string }

// Rules: model output can never arrive as verified; verified_research needs a source; hypotheses are always unverified.
export function validateWrite(w: WriteInput): Validated {
  const now = w.now ?? Date.now()
  if (!w.workspace) return { ok: false, error: 'workspace_required' }
  if (!w.key.trim() || !w.content.trim()) return { ok: false, error: 'empty_memory' }
  let verification: Verification = w.verification ?? 'unverified'
  let category = w.category
  if (verification === 'verified' && !(w.verifiedBy && VERIFIER_RE.test(w.verifiedBy))) return { ok: false, error: 'verified_requires_independent_verifier' }
  if (w.sourceType === 'model' && verification === 'verified') return { ok: false, error: 'model_claim_cannot_be_verified' }
  if (category === 'verified_research') {
    if (!w.sourceRef) return { ok: false, error: 'verified_research_requires_source' }
    if (verification !== 'verified') category = 'hypothesis' // downgrade: never label unverified research as verified
  }
  if (category === 'hypothesis') verification = verification === 'contradicted' ? 'contradicted' : 'unverified'
  const conf = Math.min(1, Math.max(0, w.confidence ?? (verification === 'verified' ? 0.9 : 0.4)))
  const ttl = w.ttlMs === undefined ? DEFAULT_TTL_MS[category] : w.ttlMs
  return { ok: true, verification, confidence: conf, category, expiresAt: ttl == null ? null : now + ttl }
}

const RANK: Record<Verification, number> = { verified: 3, unverified: 2, stale: 1, contradicted: 0 }

export type Resolution = 'insert' | 'supersede_existing' | 'keep_existing_flag_incoming' | 'duplicate'
// Same key, existing live record: decide who wins. Unverified never overrides verified; it is kept as a flagged hypothesis.
export function resolveConflict(existing: Pick<Memory, 'content' | 'verification' | 'confidence' | 'created_at' | 'expires_at'> | null,
  incoming: { content: string; verification: Verification; confidence: number }, now: number): Resolution {
  if (!existing) return 'insert'
  if (existing.expires_at != null && existing.expires_at <= now) return 'supersede_existing'
  if (existing.content.trim().toLowerCase() === incoming.content.trim().toLowerCase()) return 'duplicate'
  const dv = RANK[incoming.verification] - RANK[existing.verification]
  if (dv > 0) return 'supersede_existing'
  if (dv < 0) return 'keep_existing_flag_incoming'
  if (incoming.confidence > existing.confidence + 0.1) return 'supersede_existing'
  return 'keep_existing_flag_incoming'
}

export function isStale(m: Pick<Memory, 'expires_at' | 'verification' | 'superseded_by' | 'deleted_at'>, now: number): boolean {
  return m.deleted_at != null || m.superseded_by != null || m.verification === 'stale' || (m.expires_at != null && m.expires_at <= now)
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
// Retrieval relevance: keyword overlap (dominant) + confidence + verification + recency. Deterministic.
export function relevance(m: Pick<Memory, 'mem_key' | 'content' | 'confidence' | 'verification' | 'created_at'>, query: string, now: number): number {
  const q = words(query); if (q.size === 0) return 0
  const t = words(m.mem_key + ' ' + m.content)
  let hit = 0; for (const w of q) if (t.has(w)) hit++
  const overlap = hit / q.size
  if (overlap === 0) return 0
  const rec = 1 / (1 + Math.max(0, now - m.created_at) / (30 * DAY))
  const ver = m.verification === 'verified' ? 1 : m.verification === 'unverified' ? 0.6 : 0.2
  return Number((0.6 * overlap + 0.15 * m.confidence + 0.15 * ver + 0.1 * rec).toFixed(6))
}

// ---- SQL storage (every statement is workspace-scoped) ----
const toMs = (v: unknown) => (v == null ? null : new Date(v as string).getTime())
const row = (r: any): Memory => ({ ...r, id: Number(r.id), confidence: Number(r.confidence), created_at: toMs(r.created_at)!, last_accessed_at: toMs(r.last_accessed_at), expires_at: toMs(r.expires_at), deleted_at: toMs(r.deleted_at), superseded_by: r.superseded_by == null ? null : Number(r.superseded_by) })

export async function writeMemory(d: Deps, w: WriteInput): Promise<{ ok: true; id: number | null; resolution: Resolution } | { ok: false; error: string }> {
  const now = w.now ?? Date.now()
  const v = validateWrite(w); if (!v.ok) return v
  const cur = (await d.sql(`select * from agent_memory where workspace_id=$1 and mem_key=$2 and deleted_at is null and superseded_by is null and category <> 'hypothesis' order by created_at desc limit 1`, [w.workspace, w.key])).map(row)[0] ?? null
  const res = resolveConflict(cur, { content: w.content, verification: v.verification, confidence: v.confidence }, now)
  if (res === 'duplicate') return { ok: true, id: cur!.id, resolution: res }
  // a losing claim is kept, but only as an unverified hypothesis, so it can never read as established knowledge
  const category = res === 'keep_existing_flag_incoming' ? 'hypothesis' : v.category
  const verification = res === 'keep_existing_flag_incoming' ? 'unverified' : v.verification
  // the run and task a memory points at must belong to the same workspace (checked in the statement itself)
  const ins = await d.sql<{ id: number }>(
    `insert into agent_memory (workspace_id, scope, category, mem_key, content, source_type, source_ref, run_id, task_id, confidence, verification, verified_by, verified_at, expires_at)
     select $1::text,$2,$3,$4,$5,$6,$7,$8::bigint,$9::bigint,$10,$11,$12,$13::timestamptz,$14::timestamptz
      where ($8::bigint is null or exists (select 1 from runs where id = $8::bigint and workspace_id = $1::text))
        and ($9::bigint is null or exists (select 1 from task_state where id = $9::bigint and workspace_id = $1::text))
     returning id`,
    [w.workspace, w.taskId ? 'task' : w.runId ? 'run' : 'workspace', category, w.key, w.content, w.sourceType, w.sourceRef ?? null, w.runId ?? null, w.taskId ?? null, v.confidence, verification, verification === 'verified' ? w.verifiedBy : null, verification === 'verified' ? new Date(now).toISOString() : null, v.expiresAt == null ? null : new Date(v.expiresAt).toISOString()])
  if (!ins[0]) return { ok: false, error: 'cross_workspace_reference' }
  const id = Number(ins[0].id)
  if (res === 'supersede_existing' && cur) await d.sql(`update agent_memory set superseded_by=$3 where workspace_id=$1 and id=$2 and exists (select 1 from agent_memory n where n.id=$3 and n.workspace_id=$1)`, [w.workspace, cur.id, id])
  return { ok: true, id, resolution: res }
}

export async function retrieveMemories(d: Deps, ws: string, query: string, opts: { limit?: number; now?: number; categories?: Category[] } = {}): Promise<(Memory & { score: number })[]> {
  const now = opts.now ?? Date.now()
  const rows = (await d.sql(`select * from agent_memory where workspace_id=$1 and deleted_at is null and superseded_by is null and (expires_at is null or expires_at > now()) and ($2::text[] is null or category = any($2)) order by created_at desc limit 500`, [ws, opts.categories ?? null])).map(row)
  const top = rows.filter((m) => !isStale(m, now)).map((m) => ({ ...m, score: relevance(m, query, now) })).filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.id - b.id).slice(0, opts.limit ?? 10)
  if (top.length) await d.sql(`update agent_memory set last_accessed_at=now(), access_count=access_count+1 where workspace_id=$1 and id = any($2)`, [ws, top.map((m) => m.id)])
  return top
}

// Promotion needs a verifier other than the model; the DB constraint backs this up.
export async function verifyMemory(d: Deps, ws: string, id: number, by: string): Promise<boolean> {
  if (!VERIFIER_RE.test(by ?? '')) return false
  // a model-generated claim can be promoted only by a named human
  const r = await d.sql(`update agent_memory set verification='verified', verified_by=$3, verified_at=now(), category = case when category='hypothesis' and source_ref is not null then 'verified_research' else category end where workspace_id=$1 and id=$2 and deleted_at is null and (source_type <> 'model' or $3 like 'human:%') returning id`, [ws, id, by])
  return r.length > 0
}

export const markStale = async (d: Deps, ws: string, olderThanMs: number): Promise<number> =>
  (await d.sql(`update agent_memory set verification='stale' where workspace_id=$1 and deleted_at is null and verification='unverified' and category in ('task_fact','working_context') and created_at < now() - ($2 || ' milliseconds')::interval returning id`, [ws, String(olderThanMs)])).length
export const forgetMemory = async (d: Deps, ws: string, id: number): Promise<boolean> =>
  (await d.sql(`update agent_memory set deleted_at=now() where workspace_id=$1 and id=$2 and deleted_at is null returning id`, [ws, id])).length > 0
export const pruneExpiredMemory = async (d: Deps, ws: string, batch = 500): Promise<number> =>
  (await d.sql(`delete from agent_memory where id in (select id from agent_memory where workspace_id=$1 and ((expires_at < now() - interval '7 days') or (deleted_at < now() - interval '7 days')) limit $2) returning id`, [ws, batch])).length
