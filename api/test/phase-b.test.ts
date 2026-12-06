import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, applyMigrations, pool, sql } from './helpers'

beforeEach(fresh)
afterAll(() => pool.end())

describe('Phase B migrations', () => {
  it('creates the discovery, event, tool-call and retention structures', async () => {
    const tables = await sql<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1) order by table_name`,
      [['contact_evidence', 'discovery_candidates', 'discovery_jobs', 'retention_settings', 'run_events', 'tool_calls']])
    expect(tables.map((t) => t.table_name)).toEqual([
      'contact_evidence', 'discovery_candidates', 'discovery_jobs', 'retention_settings', 'run_events', 'tool_calls',
    ])

    const cols = await sql<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public' and (table_name, column_name) in (
          ('contacts','normalised_name'), ('contacts','email_status'), ('contacts','discovery_job_id'),
          ('runs','attempt'), ('runs','heartbeat_at'), ('runs','budget'),
          ('approvals','idempotency_key'), ('approvals','delivery_state'),
          ('messages','dedupe_key'), ('messages','provider_message_id')
        ) order by table_name, column_name`)
    expect(cols).toHaveLength(10)
  })

  it('re-runs every migration safely and keeps existing rows', async () => {
    const [ct] = await sql<{ id: number }>(
      `insert into contacts (workspace_id, business, email, email_source, source)
       values ('zome', 'Retention Clinic', 'desk@retention.example', 'website', 'test') returning id`)
    const [job] = await sql<{ id: number }>(
      `insert into discovery_jobs (workspace_id, agent_kind, objective, area)
       values ('zome', 'dome', 'Find clinics', 'Lekki, Lagos') returning id`)
    const [cand] = await sql<{ id: number }>(
      `insert into discovery_candidates (workspace_id, job_id, source, source_ref, name)
       values ('zome', $1, 'osm', 'osm:node/1', 'Retention Clinic') returning id`, [job.id])
    await sql(
      `insert into contact_evidence (workspace_id, contact_id, field, value, source, method)
       values ('zome', $1, 'email', 'desk@retention.example', 'website', 'page_extract')`, [ct.id])
    const [run] = await sql<{ id: number }>(
      `insert into runs (workspace_id, kind, trigger, ask, model) values ('zome', 'dome', 'ask', 'Find clinics', 'openai/gpt-oss-120b') returning id`)
    await sql(
      `insert into run_events (workspace_id, run_id, seq, type) values ('zome', $1, 1, 'status')`, [run.id])
    await sql(
      `insert into tool_calls (workspace_id, run_id, turn, tool) values ('zome', $1, 0, 'search_places')`, [run.id])
    await sql(
      `insert into approvals (workspace_id, kind, type, title, payload) values ('zome', 'dome', 'email', 'Draft', '{}')`)

    await applyMigrations()

    const counts = await sql<Record<string, string>>(
      `select
         (select count(*) from contacts where id = $1) contacts,
         (select count(*) from discovery_jobs where id = $2) jobs,
         (select count(*) from discovery_candidates where id = $3) candidates,
         (select count(*) from contact_evidence) evidence,
         (select count(*) from run_events where run_id = $4) events,
         (select count(*) from tool_calls where run_id = $4) tool_calls,
         (select count(*) from approvals) approvals`,
      [ct.id, job.id, cand.id, run.id])
    expect(Object.values(counts[0]).map(Number)).toEqual([1, 1, 1, 1, 1, 1, 1])

    const [ret] = await sql<{ discovery_candidates_days: number; contact_evidence_days: number }>(
      `select discovery_candidates_days, contact_evidence_days from retention_settings where workspace_id = 'zome'`)
    expect(ret.discovery_candidates_days).toBe(30)
    expect(ret.contact_evidence_days).toBe(730)
  })

  it('gives new raw rows a bounded expiry by default', async () => {
    const [job] = await sql<{ id: number }>(
      `insert into discovery_jobs (workspace_id, agent_kind, objective, area)
       values ('zome', 'dome', 'Find clinics', 'Lekki, Lagos') returning id`)
    const [cand] = await sql<{ days: number }>(
      `insert into discovery_candidates (workspace_id, job_id, source)
       values ('zome', $1, 'osm') returning extract(day from expires_at - now())::int days`, [job.id])
    expect(cand.days).toBeGreaterThanOrEqual(29)
    expect(cand.days).toBeLessThanOrEqual(30)
  })
})
