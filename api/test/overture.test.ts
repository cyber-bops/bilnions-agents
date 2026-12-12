import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, makeDeps, fakeNet } from './helpers'
import { createJob, advanceJob, buildQueryMatrix, placesSearch, placesInBox, fillFromPlaces } from '../src/discovery'
import { looksLikeBusinessName, nameFromTitle } from '../src/web-discovery'
import { TOOLS, areaKey, type Ctx } from '../src/tools'
import { startRun } from '../src/runner'

beforeEach(fresh)
afterAll(() => pool.end())

const BOX: [number, number, number, number] = [6.48, 6.52, 3.33, 3.38]
const bbox = ['6.48', '6.52', '3.33', '3.38']

async function seedPlaces() {
  const rows = [
    ['ov-1', 'Carepoint Hospitals', 'hospital', '9 Ogunlana St', 'Surulere', '07042179624', 'care@carepoint.example', null, 6.501, 3.352, 0.89],
    ['ov-2', 'Boluke Pharmacy', 'pharmacy', '55 Oyebajo St', 'Surulere', '08023249381', null, 'https://boluke.example', 6.505, 3.358, 0.54],
    ['ov-3', 'Med Jev Diagnostic Laboratory', 'laboratory', '13 Akerele St', 'Surulere', '08060000001', null, null, 6.497, 3.351, 0.6],
    ['ov-4', 'Far Away Clinic', 'clinic', 'Ikeja', 'Ikeja', '08060000002', null, null, 6.6, 3.35, 0.9], // outside the box
  ]
  for (const r of rows) {
    await sql(`insert into places (id, release, name, category, address, locality, phone, email, website, lat, lng, confidence)
               values ($1, '2026-11-18.0', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, r)
  }
  await sql(`insert into places_imports (release, rows, finished_at) values ('2026-11-18.0', 4, now())`)
}

const tool = (name: string, kind = 'dome') => TOOLS[kind].find((t) => t.spec.function.name === name)!
async function ctxFor(net = fakeNet({ osm: { bbox, elements: [] } })): Promise<Ctx> {
  const d = makeDeps(net)
  const runId = await startRun(d, 'zome', 'dome', 'find', 'ask')
  return { d, ws: 'zome', kind: 'dome', runId, dailyLimit: 5, approvalsMade: 0, seen: '', attempt: 0, turn: 0, toolCallsUsed: () => 0 }
}

describe('Overture places', () => {
  it('puts Overture first and drops the map questions where it covers the area', () => {
    const plan = buildQueryMatrix('Surulere, Lagos', BOX, ['clinic', 'pharmacy'], false, true, 'only_map')
    expect(plan.slice(0, 2).map((e) => e.source)).toEqual(['overture', 'overture'])
    expect(plan.some((e) => e.source === 'osm')).toBe(false)
    expect(plan.some((e) => e.source === 'web')).toBe(true)
    const first = buildQueryMatrix('Surulere, Lagos', BOX, ['clinic'], false, false, 'first')
    expect(first.map((e) => e.source)).toEqual(['overture', 'osm'])
    expect(new Set(first.map((e) => e.id)).size).toBe(first.length)
  })

  it('searches only inside the box and says when the table is missing', async () => {
    const d = makeDeps(fakeNet())
    expect(await placesInBox(d, BOX)).toBe(0)
    await seedPlaces()
    expect(await placesInBox(d, BOX)).toBe(3)
    const r = await placesSearch(d, ['hospital', 'pharmacy', 'laboratory', 'clinic'], BOX)
    expect('found' in r && r.found.map((f) => f.name)).toEqual(['Carepoint Hospitals', 'Med Jev Diagnostic Laboratory', 'Boluke Pharmacy'])
    expect('found' in r && r.found[0]).toMatchObject({ source_ref: 'overture:ov-1', phone: '07042179624', area: 'Surulere' })
    await sql('drop table places cascade')
    expect(await placesSearch(d, 'clinic', BOX)).toHaveProperty('error')
  })

  it('a discovery job finishes from Overture while OpenStreetMap is down, and saves phones', async () => {
    await seedPlaces()
    const d = makeDeps(fakeNet({ overpassDown: true, osm: { bbox, elements: [] } }))
    const job = await createJob(d, 'zome', { kind: 'dome', objective: 'Find', area: 'Surulere, Lagos', categories: 'hospital,pharmacy,laboratory', max_total: 50 })
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 6, maxVerify: 0, maxEnrich: 0 })
    expect(r.job.status).toBe('done')
    expect(r.job.stats.requests ?? 0).toBe(0) // the local table costs no provider requests
    const cts = await sql<{ business: string; phone: string; place_id: string; source: string; area: string }>(`select business, phone, place_id, source, area from contacts order by business`)
    expect(cts.map((c) => c.business)).toEqual(['Boluke Pharmacy', 'Carepoint Hospitals', 'Med Jev Diagnostic Laboratory'])
    expect(cts.every((c) => c.source === 'overture' && c.place_id.startsWith('overture:') && c.phone)).toBe(true)
    expect(cts[0].area).toBe('Surulere')
    // running the same area again saves nothing twice
    const again = await createJob(d, 'zome', { kind: 'dome', objective: 'Find', area: 'Surulere, Lagos', categories: 'hospital,pharmacy,laboratory', max_total: 50 })
    await advanceJob(d, 'zome', again.id, { maxQueries: 6, maxVerify: 0, maxEnrich: 0 })
    expect(await sql(`select 1 from contacts`)).toHaveLength(3)
  })

  it('search_places answers from Overture without asking the map or Google', async () => {
    await seedPlaces()
    const net = fakeNet({ osm: { bbox, elements: [] } })
    const c = await ctxFor(net)
    await sql(`insert into places (id, release, name, category, lat, lng) select 'x' || g, 'r', 'Clinic ' || g, 'clinic', 6.49, 3.35 from generate_series(1, 5) g`)
    const out = await tool('search_places').run(c, { what: 'any', area: 'Surulere, Lagos' })
    expect(out).toContain('Overture Maps')
    expect(out).toContain('Carepoint Hospitals')
    expect(net.calls.some((x) => /overpass|places.googleapis/.test(x.url))).toBe(false)
  })

  it('fill_missing_details fills a phone from the same listing, never from a same-named place elsewhere', async () => {
    await seedPlaces()
    await sql(`insert into places (id, release, name, category, address, locality, phone, lat, lng) values
      ('ov-9', 'r', 'Royal Clinic', 'clinic', 'Lekki', 'Lekki', '08099999991', 6.44, 3.5),
      ('ov-10', 'r', 'Royal Clinic', 'clinic', 'Ikeja', 'Ikeja', '08099999992', 6.6, 3.34)`)
    await sql(`insert into contacts (workspace_id, business, area) values ('zome', 'Carepoint Hospitals', 'Surulere'), ('zome', 'Royal Clinic', 'Surulere'), ('zome', 'Unknown Lab Place', 'Yaba')`)
    const c = await ctxFor()
    const out = await tool('fill_missing_details').run(c, {})
    expect(out).toContain('filled 1 phone')
    const rows = await sql<{ business: string; phone: string | null; email: string | null }>(`select business, phone, email from contacts order by id`)
    expect(rows[0]).toMatchObject({ phone: '07042179624', email: 'care@carepoint.example' })
    expect(rows[1].phone).toBeNull() // two Royal Clinics, neither in Surulere: left alone
    expect(out).toContain('Still missing')
    const ev = await sql<{ field: string; source: string }>(`select field, source from contact_evidence order by id`)
    expect(ev.map((e) => `${e.field}:${e.source}`)).toEqual(['phone:overture', 'email:overture'])
    // a second call starts with the ones it has not tried
    const r2 = await fillFromPlaces(c.d, 'zome', [])
    expect(r2.matched).toBe(0)
  })

  it('list_contacts reads in the order contacts were added, filtered by what is missing', async () => {
    await sql(`insert into contacts (workspace_id, business, area, email) values ('zome', 'First Clinic', 'Surulere', null), ('zome', 'Second Clinic', 'Yaba', 'a@b.example'), ('zome', 'Third Clinic', 'Surulere', null)`)
    const c = await ctxFor()
    const out = await tool('list_contacts').run(c, { missing: 'email' })
    expect(out.indexOf('First Clinic')).toBeLessThan(out.indexOf('Third Clinic'))
    expect(out).not.toContain('Second Clinic')
    expect(out).toContain('2 contacts match')
    expect(await tool('list_contacts').run(c, { area: 'Yaba' })).toContain('Second Clinic')
  })

  it('start_discovery continues the same area however it is written', async () => {
    await seedPlaces()
    const c = await ctxFor(fakeNet({ overpassDown: true, osm: { bbox, elements: [] } }))
    await tool('start_discovery').run(c, { area: 'Surulere, Lagos', categories: 'hospital' })
    const c2 = await ctxFor(fakeNet({ overpassDown: true, osm: { bbox, elements: [] } }))
    await tool('start_discovery').run(c2, { area: 'surulere', categories: 'hospital' })
    expect(await sql(`select 1 from discovery_jobs`)).toHaveLength(1)
    expect(areaKey('Surulere, Lagos State')).toBe(areaKey('surulere'))
  })
})

describe('what counts as a business name', () => {
  it('drops page titles, headlines, regulators and generic words', () => {
    for (const bad of ['Driving directions to Vatican Bells Pharmacy, 142 Bode Thomas St', "'61,154 patients visited Yaba Neuro-Psychiatric Hospital in 2019'",
      'Health Information', 'Best labs in Nigeria', 'Pharmacy', 'Pharmacy Council of Nigeria', 'Nigeria Physiotherapy Network', 'Healthcare Excellence Nigeria']) {
      expect(looksLikeBusinessName(bad), bad).toBe(false)
    }
    for (const good of ['Pill Box Pharmacy', 'St. Luke Specialist Hospital', 'OANG HEALTHCARE LIMITED', 'Kelina Hospital', 'Yaba Medical Centre', 'Care Circle Clinic, Itire-Surulere']) {
      expect(looksLikeBusinessName(good), good).toBe(true)
    }
    expect(nameFromTitle('Best labs in Nigeria | Medpages')).toBeNull()
  })

  it('save_contact refuses a name that is not one business', async () => {
    const c = await ctxFor()
    expect(await tool('save_contact').run(c, { business: 'Health Information' })).toMatch(/^Not saved/)
    expect(await sql('select 1 from contacts')).toHaveLength(0)
  })
})

describe('jobs planned before Overture', () => {
  it('a resumed old job asks Overture first and stops waiting on the map', async () => {
    const d = makeDeps(fakeNet({ overpassDown: true, osm: { bbox, elements: [] } }))
    // planned while the listings were empty: map questions only
    const job = await createJob(d, 'zome', { kind: 'dome', objective: 'Find', area: 'Surulere, Lagos', categories: 'hospital,pharmacy', max_total: 50 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0, maxEnrich: 0 })
    const [before] = await sql<{ query_matrix: { source: string }[] }>(`select query_matrix from discovery_jobs where id = $1`, [job.id])
    expect(before.query_matrix.every((e) => (e.source ?? 'osm') === 'osm')).toBe(true)
    await seedPlaces()
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 6, maxVerify: 0, maxEnrich: 0 })
    expect(r.job.status).toBe('done')
    const names = (await sql<{ business: string }>(`select business from contacts order by business`)).map((x) => x.business)
    expect(names).toEqual(['Boluke Pharmacy', 'Carepoint Hospitals'])
  })
})

describe('the Worker subrequest limit', () => {
  it('one discovery call stays well under the limit and still records what it saved', async () => {
    await seedPlaces()
    await sql(`insert into places (id, release, name, category, phone, lat, lng) select 'b' || g, 'r', 'Bulk Clinic ' || g, 'clinic', '0803' || lpad(g::text, 7, '0'), 6.49 + g * 0.00001, 3.35 from generate_series(1, 300) g`)
    const net = fakeNet({ overpassDown: true, osm: { bbox, elements: [] }, web: [] })
    const base = await ctxFor(net)
    let n = 0
    const d = { ...base.d, sql: ((t: string, p?: unknown[]) => { n++; return base.d.sql(t, p as any) }) as typeof base.d.sql, fetch: ((i: any, x?: any) => { n++; return base.d.fetch(i, x) }) as typeof base.d.fetch }
    const c = { ...base, d }
    await tool('start_discovery').run(c, { area: 'Surulere and Yaba, Lagos', categories: 'clinic,hospital' })
    expect(n).toBeLessThan(900)
    const jobs = await sql<{ area: string; stats: any }>(`select area, stats from discovery_jobs order by id`)
    expect(jobs).toHaveLength(2)
    const saved = await sql<{ n: number }>(`select count(*)::int n from contacts`)
    expect(Number(jobs[0].stats.saved) + Number(jobs[1].stats.saved)).toBe(saved[0].n) // the counts match the contacts
    expect(saved[0].n).toBeGreaterThan(250)
  })

  it('an area Overture lists well is searched and saved in one call, with no web searches', async () => {
    await seedPlaces()
    await sql(`insert into places (id, release, name, category, phone, lat, lng) select 'c' || g, 'r', 'Quick Clinic ' || g, 'clinic', '0805' || lpad(g::text, 7, '0'), 6.49 + g * 0.0001, 3.35 from generate_series(1, 40) g`)
    const net = fakeNet({ overpassDown: true, osm: { bbox, elements: [] }, web: [{ title: 'Slow Web Clinic', url: 'https://slow.example', content: '' }] })
    const c = await ctxFor(net)
    c.d.env.TAVILY_API_KEY = 'test'
    const out = await tool('start_discovery').run(c, { area: 'Surulere, Lagos', categories: 'clinic,hospital,pharmacy,laboratory' })
    expect(out).toContain('Every job is finished')
    expect(out).toContain('fill_missing_details')
    const [job] = await sql<{ status: string; query_matrix: { source: string }[] }>(`select status, query_matrix from discovery_jobs`)
    expect(job.status).toBe('done')
    expect(job.query_matrix.every((e) => e.source === 'overture')).toBe(true)
    expect(net.calls.some((x) => x.url.includes('tavily.com/search'))).toBe(false)
    expect((await sql<{ n: number }>(`select count(*)::int n from contacts`))[0].n).toBe(43)
  })
})
