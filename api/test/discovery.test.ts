import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, makeDeps, fakeNet, signIn } from './helpers'
import {
  createJob, advanceJob, rankJob, jobDetail, cancelJob, listJobs, resolveAreaBox, buildQueryMatrix, parseCategories,
} from '../src/discovery'
import { assembleContext, listWorkflows, readFile, catalogue, ContextBudgetExceeded, selectWorkflow } from '../src/icm'
import { ICM_MANIFESTS } from '../src/icm-registry'

beforeEach(fresh)
afterAll(() => pool.end())

const bbox = ['6.42', '6.47', '3.43', '3.60']
const elements = [
  { type: 'node', id: 1, tags: { name: 'Admiralty Clinic', amenity: 'clinic', phone: '+234 803 123 4567', website: 'https://admiralty.example', email: 'care@admiralty.example', 'addr:suburb': 'Lekki' } },
  { type: 'node', id: 2, tags: { name: 'Admiralty Clinic', amenity: 'clinic', 'addr:suburb': 'Lekki' } },
  { type: 'node', id: 3, tags: { name: 'Quiet Lane Laboratory', amenity: 'laboratory', 'addr:suburb': 'Lekki' } },
]

const net = (extra: Parameters<typeof fakeNet>[0] = {}) => fakeNet({ osm: { bbox, elements }, ...extra })

describe('merchant discovery', () => {
  it('resolves the area once and builds a stable query matrix', async () => {
    const d = makeDeps(net())
    const box = await resolveAreaBox(d, 'Lekki, Lagos')
    expect('box' in box && box.box).toEqual([6.42, 6.47, 3.43, 3.6])
    const m = buildQueryMatrix('Lekki, Lagos', [6.42, 6.47, 3.43, 3.6], parseCategories('clinic, laboratory'))
    expect(m.map((q) => q.category)).toEqual(['clinic', 'laboratory'])
    const grid = buildQueryMatrix('Lekki', [6.42, 6.47, 3.43, 3.6], ['clinic'], true)
    expect(grid.map((q) => q.area)).toEqual(['Lekki (nw)', 'Lekki (ne)', 'Lekki (sw)', 'Lekki (se)'])
  })

  it('persists every result once, saves contacts and attaches evidence', async () => {
    const d = makeDeps(net())
    const job = await createJob(d, 'zome', { kind: 'dome', objective: 'Find clinics', area: 'Lekki, Lagos', categories: 'clinic,laboratory', max_total: 50 })
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 12, maxVerify: 0 })
    expect(r.job.status).toBe('done')

    const contacts = await sql<{ id: number; business: string; email: string | null; phone: string | null; website: string | null }>(
      `select id, business, email, phone, website from contacts where workspace_id = $1 order by id`, ['zome'])
    expect(contacts.map((c) => c.business).sort()).toEqual(['Admiralty Clinic', 'Quiet Lane Laboratory'])
    const admiralty = contacts.find((c) => c.business === 'Admiralty Clinic')!
    expect(admiralty.email).toBe('care@admiralty.example')
    expect(admiralty.phone).toBe('+234 803 123 4567') // raw kept; normalised key is separate

    const ev = await sql<{ field: string }>(`select field from contact_evidence where workspace_id = $1 and contact_id = $2 order by field`, ['zome', admiralty.id])
    expect(ev.map((e) => e.field)).toEqual(['address', 'business', 'email', 'phone', 'website'])

    // the same elements returned for the second query are recorded, not re-saved
    const dup = await sql<{ n: string }>(`select count(*) n from discovery_candidates where job_id = $1 and status = 'duplicate'`, [job.id])
    expect(Number(dup[0].n)).toBeGreaterThan(0)
    expect(await sql(`select id from contacts where workspace_id = $1 and business = 'Admiralty Clinic'`, ['zome'])).toHaveLength(1)
  })

  it('resumes from the cursor without duplicating a contact', async () => {
    const d = makeDeps(net())
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,laboratory', max_total: 50 })
    const first = await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0 })
    expect(first.job.status).toBe('paused')
    expect((first.job.cursor as any).next).toBe(1)
    const before = await sql(`select id from contacts where workspace_id = $1`, ['zome'])

    const second = await advanceJob(d, 'zome', job.id, { maxQueries: 12, maxVerify: 0 })
    expect(second.job.status).toBe('done')
    expect((second.job.cursor as any).next).toBe(2)
    const after = await sql(`select id from contacts where workspace_id = $1`, ['zome'])
    expect(after).toHaveLength(before.length)
  })

  it('leaves an invalid email out and normalises the phone', async () => {
    const d = makeDeps(net({ osm: { bbox, elements: [
      { type: 'node', id: 10, tags: { name: 'Dirty Listing Clinic', amenity: 'clinic', email: 'not-an-email', phone: '0803 123 4567', website: 'https://dirty.example/contact', 'addr:suburb': 'Lekki' } },
    ] } }))
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 10 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 4, maxVerify: 0 })
    const [ct] = await sql<{ email: string | null; phone: string | null; website: string | null; normalised_phone: string | null; email_status: string }>(
      `select email, phone, website, normalised_phone, email_status from contacts where workspace_id = $1`, ['zome'])
    expect(ct.email).toBeNull()
    expect(ct.phone).toBe('0803 123 4567')
    expect(ct.normalised_phone).toBe('08031234567')
    expect(ct.website).toBe('https://dirty.example/contact')
    expect(ct.email_status).toBe('unknown')
  })

  it('keeps same-name businesses in different areas and flags the ambiguity', async () => {
    const d = makeDeps(net({ osm: { bbox, elements: [
      { type: 'node', id: 20, tags: { name: 'City Care Clinic', amenity: 'clinic', 'addr:suburb': 'Lekki' } },
      { type: 'node', id: 21, tags: { name: 'City Care Clinic', amenity: 'clinic', 'addr:suburb': 'Ikeja' } },
    ] } }))
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lagos', categories: 'clinic', max_total: 10 })
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 2, maxVerify: 0 })
    const rows = await sql(`select id from contacts where workspace_id = $1 and business = 'City Care Clinic'`, ['zome'])
    expect(rows).toHaveLength(2)
    expect(Number((r.job.stats as any).ambiguous)).toBeGreaterThan(0)
  })

  it('keeps prior candidates and pauses when the provider is down', async () => {
    const n = net()
    const d = makeDeps(n)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,laboratory', max_total: 50 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0 })
    const before = await sql(`select id from contacts where workspace_id = $1`, ['zome'])
    expect(before.length).toBeGreaterThan(0)

    const down = (async () => new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    d.fetch = down
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0 })
    expect(r.job.status).toBe('paused')
    expect(r.error).toMatch(/not answering/i)
    expect(await sql(`select id from contacts where workspace_id = $1`, ['zome'])).toHaveLength(before.length)
    const failed = await sql<{ stats: any }>(`select stats from discovery_jobs where id = $1`, [job.id])
    expect(failed[0].stats.failed_queries.length).toBeGreaterThan(0)
  })

  it('uses an operator-supplied Overpass mirror first', async () => {
    const n = net()
    const d = makeDeps(n, undefined, { OVERPASS_URL: 'https://mirror.example/api/interpreter' })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 5 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0 })
    expect(n.calls.some((x: any) => x.url === 'https://mirror.example/api/interpreter')).toBe(true)
  })

  it('ranks deterministically with reasons and excludes public facilities', async () => {
    const d = makeDeps(net({ osm: { bbox, elements: [
      { type: 'node', id: 30, tags: { name: 'Reach Clinic', amenity: 'clinic', email: 'desk@reach.example', website: 'https://reach.example', phone: '08030000000', 'addr:suburb': 'Lekki' } },
      { type: 'node', id: 31, tags: { name: 'General Hospital Lagos', amenity: 'hospital', 'addr:suburb': 'Lekki' } },
    ] } }))
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital', max_total: 20 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 4, maxVerify: 0 })
    const a = await rankJob(d, 'zome', job.id)
    const b = await rankJob(d, 'zome', job.id)
    expect(a).toEqual(b)
    expect(a.excluded.map((x) => x.business)).toContain('General Hospital Lagos')
    expect(a.ranked[0].reasons.length).toBeGreaterThan(0)
    expect(a.ranked[0].reasons.join(' ')).not.toMatch(/verified/i)
  })

  it('lists a job detail and cancels a paused job', async () => {
    const d = makeDeps(net())
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,laboratory', max_total: 50 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0 })
    const detail = await jobDetail(d, 'zome', job.id)
    expect(detail?.candidates.length).toBeGreaterThan(0)
    expect(await cancelJob(d, 'zome', job.id)).toBe(true)
    expect((await jobDetail(d, 'zome', job.id))?.job.status).toBe('cancelled')
  })

  it('is idempotent on the same key', async () => {
    const d = makeDeps(net())
    const a = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', idempotency_key: 'k1' })
    const b = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', idempotency_key: 'k1' })
    expect(a.id).toBe(b.id)
  })

  it('keeps every read and write inside one workspace', async () => {
    const d = makeDeps(net())
    await sql(`insert into workspaces (id, name) values ('other', 'Other') on conflict do nothing`)
    const mine = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic' })
    const theirs = await createJob(d, 'other', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic' })

    expect((await listJobs(d, 'zome')).map((j) => j.id)).toEqual([mine.id])
    expect((await listJobs(d, 'other')).map((j) => j.id)).toEqual([theirs.id])
    expect(await jobDetail(d, 'zome', theirs.id)).toBeNull()
    await expect(advanceJob(d, 'zome', theirs.id, { maxQueries: 1 })).rejects.toThrow(/No such discovery job/)
    expect(await cancelJob(d, 'zome', theirs.id)).toBe(false)
  })
})

describe('ICM context', () => {
  it('lists workflows and loads mandatory governance and the contract', () => {
    const ids = listWorkflows().map((w) => w.id)
    expect(ids).toContain('10_merchant_discovery')
    expect(ids).toContain('30_merchant_outreach')
    const ctx = assembleContext('10_merchant_discovery', 'act')
    expect(ctx.text).toContain('Governance reference')
    expect(ctx.text).toContain('10_merchant_discovery')
    expect(ctx.tokens).toBeGreaterThan(0)
    expect(ctx.loaded.some((f) => f.role === 'governance')).toBe(true)
    expect(ctx.trimmed.length).toBe(0)
  })

  it('refuses a file the manifest does not declare', () => {
    expect(readFile('10_merchant_discovery', 'workflows/10_merchant_discovery/references/ranking.md')).toContain('Ranking')
    expect(readFile('10_merchant_discovery', 'api/src/tools.ts')).toBeNull()
    expect(readFile('99_missing', 'anything')).toBeNull()
  })

  it('never truncates mandatory context: overflow is an explicit error', () => {
    const m = ICM_MANIFESTS['10_merchant_discovery']
    const original = m.context_budget.role_budgets.act
    m.context_budget.role_budgets.act = 10
    try {
      expect(() => assembleContext('10_merchant_discovery', 'act')).toThrow(ContextBudgetExceeded)
    } finally {
      m.context_budget.role_budgets.act = original
    }
  })

  it('exposes a catalogue without file bodies', () => {
    const c = catalogue()
    expect(c).toHaveLength(listWorkflows().length)
    expect(JSON.stringify(c)).not.toContain('Governance reference')
  })
})

describe('workflow selection', () => {
  it('maps an obvious ask to one workflow and leaves the rest alone', () => {
    expect(selectWorkflow('dome', 'Find dental clinics in Lekki and save the ones with an email')).toBe('10_merchant_discovery')
    expect(selectWorkflow('dome', 'Research Admiralty Clinic before I email them')).toBeNull() // still a contract, not implemented: not chosen by itself ('20_merchant_research')
    expect(selectWorkflow('dome', 'Draft a first email to Admiralty Clinic')).toBeNull() // still a contract, not implemented: not chosen by itself ('30_merchant_outreach')
    expect(selectWorkflow('dome', 'Follow up with the clinics that have not replied')).toBeNull() // still a contract, not implemented: not chosen by itself ('40_follow_up')
    expect(selectWorkflow('capsule', 'Write a LinkedIn post about our week')).toBeNull() // still a contract, not implemented: not chosen by itself ('50_social_intelligence')
    // no health-and-find match: no workflow, not a guess
    expect(selectWorkflow('dome', 'Summarise this document')).toBeNull()
    expect(selectWorkflow('bean', 'Find clinics in Lekki')).toBeNull()
  })

  it('ignores an explicit workflow that is not declared, and never auto-selects when ICM is off', async () => {
    const n = net()
    const off = makeDeps(n)
    const c1 = await signIn(off, n)
    const plain = await c1.req('POST', '/api/agents/dome/runs', { ask: 'Find clinics in Lekki' })
    expect(plain.status).toBe(201)
    expect((await c1.req('GET', `/api/runs/${plain.body.id}`)).body.runs[0].workflow).toBeNull()
    await c1.req('POST', `/api/runs/${plain.body.id}/stop`)

    const made = await c1.req('POST', '/api/agents/dome/runs', { ask: 'Find clinics in Lekki', workflow: '99_missing' })
    expect((await c1.req('GET', `/api/runs/${made.body.id}`)).body.runs[0].workflow).toBeNull()
  })

  it('auto-selects an obvious workflow when ICM is on and accepts a declared explicit one', async () => {
    const n = net()
    const on = makeDeps(n, undefined, { ICM_ENABLED: '1' })
    const c2 = await signIn(on, n)
    const picked = await c2.req('POST', '/api/agents/dome/runs', { ask: 'Find clinics in Lekki' })
    expect((await c2.req('GET', `/api/runs/${picked.body.id}`)).body.runs[0].workflow).toBe('10_merchant_discovery')
    await c2.req('POST', `/api/runs/${picked.body.id}/stop`)

    const explicit = await c2.req('POST', '/api/agents/dome/runs', { ask: 'Do something', workflow: '30_merchant_outreach' })
    expect((await c2.req('GET', `/api/runs/${explicit.body.id}`)).body.runs[0].workflow).toBe('30_merchant_outreach')
  })
})

describe('discovery API', () => {
  it('creates, advances, reads and cancels through the API', async () => {
    const n = net()
    const d = makeDeps(n)
    const c = await signIn(d, n)
    const made = await c.req('POST', '/api/discovery', { area: 'Lekki, Lagos', categories: 'clinic,laboratory', max_total: 20, advance: false })
    expect(made.status).toBe(200)
    const id = made.body.job.id

    const list = await c.req('GET', '/api/discovery')
    expect(list.body.map((j: any) => j.id)).toContain(id)

    const advanced = await c.req('POST', `/api/discovery/${id}/advance`, { queries: 1 })
    expect(advanced.status).toBe(200)
    expect(advanced.body.job.id).toBe(id)
    expect(advanced.body.candidates.length).toBeGreaterThan(0)

    const workflows = await c.req('GET', '/api/workflows')
    expect(workflows.body.workflows.map((w: any) => w.id)).toContain('10_merchant_discovery')

    const cancelled = await c.req('POST', `/api/discovery/${id}/cancel`)
    expect(cancelled.status).toBe(200)
  })
})
