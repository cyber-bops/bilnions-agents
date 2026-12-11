import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, makeDeps, fakeNet } from './helpers'
import {
  createJob, advanceJob, extendBudget, resumeDiscoveryJobs, jobDetail, buildQueryMatrix, normalisePlan, planSummary, tiles,
  dedupeFound, sameBusiness, matchKey, OVERPASS_LIMIT, MAX_ATTEMPTS, HEALTH_CATEGORIES, type HealthCategory, type PlanEntry, type Found,
} from '../src/discovery'
import { SEARCH_PLACES_LIMIT } from '../src/tools'

// Unit tests (plan building, matching) and simulated-provider tests (a fake
// Overpass that reads the real query). No live provider is contacted here.

beforeEach(fresh)
afterAll(() => pool.end())

const BOX: [number, number, number, number] = [6.42, 6.47, 3.43, 3.6]
const bbox = ['6.42', '6.47', '3.43', '3.60']
const ALL: HealthCategory[] = ['clinic', 'hospital', 'pharmacy', 'dentist', 'laboratory', 'doctors']
// what a request can name: 'doctors' is an alias of 'clinic' when parsed from text, so a job has at most five
const ALL5 = ALL.slice(0, 5)

type El = { type: string; id: number; lat: number; lon: number; tags: Record<string, string> }
type Fake = {
  elements: (q: { box: [number, number, number, number]; kinds: string[]; limit: number; n: number }) => El[]
  fail?: (q: { kinds: string[]; n: number }) => boolean
  delayMs?: number
}

// Wrap a Deps so Overpass requests are answered from `fake` after parsing the
// real request (bounding box, kinds, limit). Everything else goes to fakeNet.
function withOverpass(d: ReturnType<typeof makeDeps>, fake: Fake) {
  const base = d.fetch
  const log: { at: number; kinds: string[]; box: number[]; limit: number }[] = []
  let n = 0, inflight = 0, maxInflight = 0
  d.fetch = (async (url: any, init: any = {}) => {
    if (!String(url).includes('/api/interpreter')) return base(url, init)
    const q = decodeURIComponent(String(init.body).slice(5))
    const kinds = (q.match(/\["amenity"~"\^\(([^)]*)\)\$"\]/)?.[1] ?? '').split('|')
    const [s, w, no, e] = (q.match(/\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/) ?? []).slice(1).map(Number)
    const limit = Number(q.match(/out center tags (\d+);/)?.[1] ?? 0)
    const box: [number, number, number, number] = [s, no, w, e]
    n++
    log.push({ at: Date.now(), kinds, box, limit })
    inflight++; maxInflight = Math.max(maxInflight, inflight)
    try {
      if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs))
      if (fake.fail?.({ kinds, n })) return new Response('<html>busy</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      const elements = fake.elements({ box, kinds, limit, n }).slice(0, limit)
      return new Response(JSON.stringify({ elements }), { status: 200, headers: { 'content-type': 'application/json' } })
    } finally { inflight-- }
  }) as typeof fetch
  return { log, get calls() { return n }, get maxInflight() { return maxInflight } }
}

const inBox = (b: [number, number, number, number], lat: number, lon: number) => lat >= b[0] && lat < b[1] && lon >= b[2] && lon < b[3]
const kindOf = (c: string) => (c === 'clinic' ? 'clinic' : c)

// One distinct business per (category, index), spread over the box.
function population(perCategory: number, cats: HealthCategory[] = ALL.slice(0, 5)): El[] {
  const out: El[] = []
  let id = 1
  for (const c of cats) {
    for (let i = 0; i < perCategory; i++) {
      out.push({
        type: 'node', id: id++,
        lat: 6.4205 + (i % 25) * 0.0019 + cats.indexOf(c) * 0.00007,
        lon: 3.4305 + Math.floor(i / 25) * 0.0169 + cats.indexOf(c) * 0.00007,
        tags: { name: `${c} ${i} House`, amenity: kindOf(c), 'addr:suburb': 'Lekki' },
      })
    }
  }
  return out
}
const serve = (pop: El[]): Fake['elements'] => ({ box, kinds }) => pop.filter((e) => kinds.includes(e.tags.amenity) && inBox(box, e.lat, e.lon))

const dep = (osm: { elements: unknown[] } = { elements: [] }, env = {}) => makeDeps(fakeNet({ osm: { bbox, ...osm } }), undefined, env)
async function runToEnd(d: ReturnType<typeof makeDeps>, id: number, opts: Parameters<typeof advanceJob>[3] = {}, max = 30) {
  let last = await advanceJob(d, 'zome', id, { maxVerify: 0, maxPromote: 500, minIntervalMs: 0, ...opts })
  for (let i = 0; i < max && last.job.status === 'paused'; i++) last = await advanceJob(d, 'zome', id, { maxVerify: 0, maxPromote: 500, minIntervalMs: 0, ...opts })
  return last
}
const planOf = async (id: number) => normalisePlan((await sql<any>(`select query_matrix, cursor from discovery_jobs where id = $1`, [id]))[0].query_matrix)

// ---------------------------------------------------------------------------
describe('the query plan is complete', () => {
  const pairs = (plan: PlanEntry[]) => plan.map((e) => `${e.area}|${e.category}`)

  it('one category: one query', () => {
    expect(buildQueryMatrix('Lekki', BOX, ['clinic'])).toHaveLength(1)
  })

  it('three categories: three queries, in the requested order', () => {
    const m = buildQueryMatrix('Lekki', BOX, ['clinic', 'pharmacy', 'dentist'])
    expect(m.map((q) => q.category)).toEqual(['clinic', 'pharmacy', 'dentist'])
  })

  it('four or more categories on a grid: every category in every tile, nothing dropped (was capped at 12)', () => {
    for (const k of [4, 5, 6]) {
      const cats = ALL.slice(0, k)
      const m = buildQueryMatrix('Lekki', BOX, cats, true)
      expect(m).toHaveLength(k * 4)                       // 16, 20, 24: all above the old cap of 12
      expect(new Set(pairs(m)).size).toBe(k * 4)          // no pair repeated
      for (const t of ['nw', 'ne', 'sw', 'se']) for (const c of cats) expect(pairs(m)).toContain(`Lekki (${t})|${c}`)
    }
  })

  it('every category is asked for every tile, whatever the order', () => {
    const m = buildQueryMatrix('Lekki', BOX, ['hospital', 'clinic', 'laboratory', 'dentist'], true)
    for (const t of tiles(BOX)) expect(m.filter((q) => q.area.endsWith(`(${t.label})`)).map((q) => q.category).sort()).toEqual(['clinic', 'dentist', 'hospital', 'laboratory'])
  })

  it('is ordered fairly: any prefix covers every tile and as many categories as possible', () => {
    const cats = ALL.slice(0, 4)
    const m = buildQueryMatrix('Lekki', BOX, cats, true)
    for (let round = 0; round < 4; round++) {
      const slice = m.slice(round * 4, round * 4 + 4)
      expect(new Set(slice.map((q) => q.area)).size).toBe(4)       // all four tiles each round
      expect(new Set(slice.map((q) => q.category)).size).toBe(4)   // and four different categories
    }
    // an early stop after 8 queries: every category asked twice, no tile missing
    const first8 = m.slice(0, 8)
    for (const c of cats) expect(first8.filter((q) => q.category === c)).toHaveLength(2)
    expect(new Set(first8.map((q) => q.area)).size).toBe(4)
  })

  it('is deterministic, so a resumed job asks the same questions', () => {
    expect(buildQueryMatrix('Lekki', BOX, ALL.slice(0, 4), true)).toEqual(buildQueryMatrix('Lekki', BOX, ALL.slice(0, 4), true))
  })

  it('persists the plan before asking the provider, with a status on every entry', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: () => [] })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital,pharmacy,dentist', grid: true })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, minIntervalMs: 0 })
    expect(fake.calls).toBe(1)
    const plan = await planOf(job.id)
    expect(plan).toHaveLength(16)
    expect(plan.filter((e) => e.status === 'done')).toHaveLength(1)
    expect(plan.filter((e) => e.status === 'pending')).toHaveLength(15)
    expect(new Set(plan.map((e) => e.id)).size).toBe(16)
  })
})

// ---------------------------------------------------------------------------
describe('large plans and the query budget', () => {
  it('runs a full 20-query plan (5 categories x 4 tiles) to completion across calls', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: serve(population(8, ALL.slice(0, 5))) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: ALL5.join(','), grid: true, max_total: 300, max_queries: 60 })
    const r = await runToEnd(d, job.id, { maxQueries: 6 })
    expect(r.job.status).toBe('done')
    expect(fake.calls).toBe(20)
    const s = planSummary(await planOf(job.id))
    expect(s).toMatchObject({ total: 20, done: 20, pending: 0, failed: 0, deferred: 0, complete: true })
    expect((r.job.stats as any).coverage).toBe('complete')
  })

  it('exhausting the budget defers the rest explicitly, reports it, and can be extended', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: serve(population(8, ALL.slice(0, 5))) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: ALL5.join(','), grid: true, max_total: 300, max_queries: 10 })
    const r = await runToEnd(d, job.id, { maxQueries: 12 })
    expect(fake.calls).toBe(10)                                     // never more than the budget
    expect(r.job.status).toBe('done')
    const s = planSummary(await planOf(job.id))
    expect(s).toMatchObject({ total: 20, done: 10, deferred: 10, pending: 0, complete: false })
    const deferred = (await planOf(job.id)).filter((e) => e.status === 'deferred')
    expect(deferred.every((e) => e.reason === 'query_budget')).toBe(true)
    expect((r.job.stats as any).coverage).toBe('partial')
    expect(r.job.error).toMatch(/10 deferred at the query budget \(10\)/)
    // the first ten covered all four tiles and every category (fair order), not just the first few categories
    const ran = (await planOf(job.id)).filter((e) => e.status === 'done')
    expect(new Set(ran.map((e) => e.area)).size).toBe(4)
    expect(new Set(ran.map((e) => e.category)).size).toBe(5)

    // a person buys more coverage; the deferred queries come back as pending and finish
    const ext = await extendBudget(d, 'zome', job.id, 60)
    expect(ext?.status).toBe('paused')
    const after = await runToEnd(d, job.id, { maxQueries: 12 })
    expect(after.job.status).toBe('done')
    expect(planSummary(await planOf(job.id))).toMatchObject({ done: 20, deferred: 0, complete: true })
    expect(fake.calls).toBe(20)
    expect(await sql(`select 1 from contacts where workspace_id = 'zome'`)).not.toHaveLength(0)
  })

  it('stops at max_total and marks the remaining queries deferred, not silently skipped', async () => {
    const d = dep()
    withOverpass(d, { elements: serve(population(40, ALL.slice(0, 4))) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital,pharmacy,dentist', grid: true, max_total: 10, max_queries: 60 })
    const r = await runToEnd(d, job.id, { maxQueries: 2 })
    expect(r.job.status).toBe('done')
    expect((r.job.stats as any).saved).toBe(10)
    const plan = await planOf(job.id)
    const deferred = plan.filter((e) => e.status === 'deferred')
    expect(deferred.length).toBeGreaterThan(0)
    expect(deferred.every((e) => e.reason === 'max_total')).toBe(true)
    expect(plan.some((e) => e.status === 'pending')).toBe(false)
    expect(r.job.error).toMatch(/deferred at the 10-business limit/)
  })

  it('never exceeds the per-call limit, whatever the caller asks', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: () => [] })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: ALL5.join(','), grid: true, max_queries: 120 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 9999, minIntervalMs: 0 })
    expect(fake.calls).toBe(12)
  })
})

// ---------------------------------------------------------------------------
describe('dense areas are not silently cut off', () => {
  it('a full answer splits the tile; the pieces recover what the limit hid', async () => {
    const pop = population(240, ['clinic'])                         // 240 > the 200-element limit
    const d = dep()
    const fake = withOverpass(d, { elements: serve(pop) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 300, max_queries: 30 })
    const r = await runToEnd(d, job.id, { maxQueries: 12 })
    const plan = await planOf(job.id)
    expect(plan[0].status).toBe('split')
    expect(plan.filter((e) => e.parent === plan[0].id)).toHaveLength(4)
    expect(fake.log[0].limit).toBe(OVERPASS_LIMIT)
    expect(r.job.status).toBe('done')
    const [{ n }] = await sql<{ n: string }>(`select count(*) n from contacts where workspace_id = 'zome'`)
    expect(Number(n)).toBe(240)                                     // every one, including the 40 past the limit
    expect((r.job.stats as any).coverage).toBe('complete')
  })

  it('a tile that is still full after the maximum splits is reported as possibly incomplete', async () => {
    const d = dep()
    const many = (box: [number, number, number, number]) => Array.from({ length: 250 }, (_, i): El => ({
      type: 'node', id: Math.round(box[0] * 1e6) * 1000 + Math.round(box[2] * 1e6) % 1000 * 10 + (i % 10) + i * 7919, lat: box[0] + 0.0001, lon: box[2] + 0.0001 + i * 1e-7, tags: { name: `Crowded ${box.join('_')} ${i}`, amenity: 'clinic' },
    }))
    withOverpass(d, { elements: ({ box }) => many(box) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 300, max_queries: 60 })
    const r = await runToEnd(d, job.id, { maxQueries: 12, maxPromote: 5 }, 60)
    const plan = await planOf(job.id)
    expect(plan.filter((e) => e.depth === 2 && e.truncated)).toHaveLength(16)
    expect(plan).toHaveLength(1 + 4 + 16)                           // bounded: 21, not unbounded recursion
    expect((r.job.stats as any).queries_truncated).toBe(16)
    expect(r.job.status).toBe('done')
    expect(r.job.error).toMatch(/dense area/)
  })

  it('saves a whole batch of listings in one call, in a fixed number of statements', async () => {
    const d = dep()
    withOverpass(d, { elements: serve(population(120, ['clinic'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 300 })
    let statements = 0
    const sql0 = d.sql
    d.sql = (async (t: string, p?: unknown[]) => { statements++; return sql0(t, p as any) }) as typeof d.sql
    const first = await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxPromote: 40, maxVerify: 0, maxEnrich: 0, minIntervalMs: 0 })
    expect(first.job.status).toBe('done')
    expect((first.job.stats as any).saved).toBe(120)
    expect(statements).toBeLessThan(40) // not six or more per listing: a Worker has about a thousand subrequests
  })

})

// ---------------------------------------------------------------------------
describe('resumption, failures and concurrent workers', () => {
  it('resumes after a crash mid-call without duplicating anything', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: serve(population(6, ['clinic', 'hospital', 'pharmacy'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital,pharmacy', max_total: 100 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0, minIntervalMs: 0 })

    // the process dies while persisting the second query's candidates (one insert statement per query)
    const realSql = d.sql
    let inserts = 0
    d.sql = (async (text: string, params?: unknown[]) => {
      if (/insert into discovery_candidates/.test(text) && ++inserts === 1) throw new Error('worker killed')
      return realSql(text, params)
    }) as typeof d.sql
    await expect(advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0, minIntervalMs: 0 })).rejects.toThrow(/worker killed/)
    d.sql = realSql

    const mid = await planOf(job.id)
    expect(mid.filter((e) => e.status === 'done')).toHaveLength(1) // the interrupted query is still pending, not lost
    const done = await runToEnd(d, job.id, { maxQueries: 3 })
    expect(done.job.status).toBe('done')
    expect(planSummary(await planOf(job.id)).complete).toBe(true)
    const [{ n, u }] = await sql<{ n: string; u: string }>(`select count(*) n, count(distinct place_id) u from contacts where workspace_id = 'zome'`)
    expect(Number(n)).toBe(18)
    expect(Number(u)).toBe(18)                                      // no duplicates from the replayed query
    expect(fake.calls).toBe(4)                                      // the interrupted query was asked again, once
  })

  it('a job that was in flight under the old plan format continues from its cursor', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: serve(population(3, ['clinic', 'pharmacy'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,pharmacy', max_total: 50 })
    const legacy = [
      { category: 'clinic', area: 'Lekki, Lagos', box: BOX },
      { category: 'pharmacy', area: 'Lekki, Lagos', box: BOX },
    ]
    await sql(`update discovery_jobs set query_matrix = $2::jsonb, cursor = cursor || '{"next":1}'::jsonb, status = 'paused' where id = $1`, [job.id, JSON.stringify(legacy)])
    const r = await runToEnd(d, job.id)
    expect(r.job.status).toBe('done')
    expect(fake.calls).toBe(1)                                      // only the unanswered query was asked
    expect((await planOf(job.id)).map((e) => e.status)).toEqual(['done', 'done'])
  })

  it('partial provider failure: one category failing does not block the others, and is reported', async () => {
    const d = dep()
    withOverpass(d, { elements: serve(population(5, ['clinic', 'pharmacy', 'dentist'])), fail: ({ kinds }) => kinds.includes('pharmacy') })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'pharmacy,clinic,dentist', max_total: 50 })
    const first = await advanceJob(d, 'zome', job.id, { maxQueries: 12, maxVerify: 0, minIntervalMs: 0 })
    // pharmacy was first in the plan, yet clinic and dentist still ran and saved
    expect((first.job.stats as any).saved).toBe(10)
    expect(first.job.status).toBe('paused')
    expect(first.error).toMatch(/not answering/i)

    const final = await runToEnd(d, job.id)
    const plan = await planOf(job.id)
    const pharmacy = plan.find((e) => e.category === 'pharmacy')!
    expect(pharmacy).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, reason: 'provider_failed' })
    expect(plan.filter((e) => e.status === 'done')).toHaveLength(2)
    expect(final.job.status).toBe('done')
    expect((final.job.stats as any).coverage).toBe('partial')
    expect((final.job.stats as any).queries_failed).toBe(1)
    expect(final.job.error).toMatch(/1 query failed after 3 attempts/)
    expect((final.job.stats as any).failed_queries.length).toBe(MAX_ATTEMPTS)
  })

  it('a full provider outage keeps what was found, backs off after two failures, and resumes when it recovers', async () => {
    const d = dep()
    let down = false
    withOverpass(d, { elements: serve(population(4, ['clinic', 'hospital', 'pharmacy', 'dentist'])), fail: () => down })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital,pharmacy,dentist', max_total: 50 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0, minIntervalMs: 0 })
    down = true
    const out = await advanceJob(d, 'zome', job.id, { maxQueries: 12, maxVerify: 0, minIntervalMs: 0 })
    expect(out.job.status).toBe('paused')
    expect(out.queries).toBe(2)                                     // stopped after two failures in a row, did not hammer
    expect(await sql(`select 1 from contacts where workspace_id = 'zome'`)).toHaveLength(4)
    down = false
    const back = await runToEnd(d, job.id)
    expect(back.job.status).toBe('done')
    expect(await sql(`select 1 from contacts where workspace_id = 'zome'`)).toHaveLength(16)
  })

  it('does not retry a failed query in the same call (no immediate hammering of one failing query)', async () => {
    const d = dep()
    withOverpass(d, { elements: () => [], fail: () => true })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_queries: 60 })
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 12, maxVerify: 0, minIntervalMs: 0 })
    expect(r.queries).toBe(1)                                       // one request (each tries the mirrors in turn)
    expect((r.job.stats as any).requests).toBe(1)
    expect((await planOf(job.id))[0].attempts).toBe(1)
  })

  it('two workers cannot advance one job at the same time', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: serve(population(5, ['clinic', 'hospital'])), delayMs: 25 })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital', max_total: 50 })
    const [a, b] = await Promise.all([
      advanceJob(d, 'zome', job.id, { maxQueries: 2, maxVerify: 0, minIntervalMs: 0 }),
      advanceJob(d, 'zome', job.id, { maxQueries: 2, maxVerify: 0, minIntervalMs: 0 }),
    ])
    const refused = [a, b].filter((r) => /Another worker/.test(r.error ?? ''))
    expect(refused).toHaveLength(1)
    expect(fake.calls).toBe(2)                                      // the plan was asked once, not twice
    expect(await sql(`select 1 from contacts where workspace_id = 'zome'`)).toHaveLength(10)
  })

  it('a crashed worker\'s lease expires and another worker takes over', async () => {
    let t = new Date('2026-12-07T09:00:00Z').getTime()
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] } }), () => new Date(t))
    withOverpass(d, { elements: serve(population(3, ['clinic'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 20 })
    // a worker took the job and died without releasing it
    await sql(`update discovery_jobs set status = 'running', lease_owner = 'dead-worker', lease_until = $2 where id = $1`, [job.id, new Date(t + 90_000)])
    expect((await advanceJob(d, 'zome', job.id, { minIntervalMs: 0 })).error).toMatch(/Another worker/)
    t += 91_000
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 2, maxVerify: 0, minIntervalMs: 0 })
    expect(r.error).toBeUndefined()
    expect(r.job.status).toBe('done')
  })

  it('a stale worker cannot overwrite a job another worker took over', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: serve(population(3, ['clinic'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 20 })
    const inner = d.fetch
    d.fetch = (async (url: any, init: any) => {
      if (String(url).includes('/api/interpreter')) await sql(`update discovery_jobs set lease_owner = 'newer-worker' where id = $1`, [job.id]) // takeover mid-call
      return inner(url, init)
    }) as typeof fetch
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 0, minIntervalMs: 0 })
    expect(r.error).toMatch(/took over/)
    const [row] = await sql<any>(`select lease_owner, stats from discovery_jobs where id = $1`, [job.id])
    expect(row.lease_owner).toBe('newer-worker')
    expect(Number(row.stats.queries_done ?? 0)).toBe(0)             // the stale worker's progress was not written
    expect(fake.calls).toBe(1)
  })

  it('cancelling during a call is respected', async () => {
    const d = dep()
    withOverpass(d, { elements: serve(population(3, ['clinic'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 20 })
    const inner = d.fetch
    d.fetch = (async (url: any, init: any) => {
      if (String(url).includes('/api/interpreter')) await sql(`update discovery_jobs set status = 'cancelled' where id = $1`, [job.id])
      return inner(url, init)
    }) as typeof fetch
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 1, minIntervalMs: 0 })
    expect(r.error).toMatch(/cancelled/)
    expect((await sql<any>(`select status from discovery_jobs where id = $1`, [job.id]))[0].status).toBe('cancelled')
  })

  it('the cron picks up idle paused jobs, oldest first, and leaves busy or recent ones alone', async () => {
    let t = new Date('2026-12-07T09:00:00Z').getTime()
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] } }), () => new Date(t))
    withOverpass(d, { elements: serve(population(3, ['clinic', 'hospital'])) })
    const mk = () => createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital', max_total: 20 })
    const a = await mk(), b = await mk(), c = await mk()
    for (const j of [a, b, c]) await advanceJob(d, 'zome', j.id, { maxQueries: 1, maxVerify: 0, minIntervalMs: 0 })
    t += 60_000
    expect((await resumeDiscoveryJobs(d, 'zome')).resumed).toEqual([])          // touched a minute ago: not idle yet
    t += 5 * 60_000
    await sql(`update discovery_jobs set lease_owner = 'busy', lease_until = $2 where id = $1`, [b.id, new Date(t + 60_000)])
    const r = await resumeDiscoveryJobs(d, 'zome', { jobs: 5 })
    expect(r.resumed.sort()).toEqual([Number(a.id), Number(c.id)].sort())                       // b is leased by a live worker
    for (const id of r.resumed) expect((await jobDetail(d, 'zome', id))?.job.status).toBe('done')
  })

  it('the cron also starts a queued job that was never advanced', async () => {
    let t = new Date('2026-12-07T09:00:00Z').getTime()
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] } }), () => new Date(t))
    withOverpass(d, { elements: serve(population(2, ['clinic'])) })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Yaba, Lagos', categories: 'clinic', max_total: 20 })
    await sql(`update discovery_jobs set updated_at = $2 where id = $1`, [job.id, new Date(t)]) // created on the test's clock
    t += 10 * 60_000
    expect((await resumeDiscoveryJobs(d, 'zome')).resumed).toEqual([Number(job.id)])
    expect((await jobDetail(d, 'zome', job.id))?.job.status).toBe('done')
  })
})

// ---------------------------------------------------------------------------
describe('rate limits and bounded concurrency', () => {
  it('spaces request starts by the minimum interval', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: () => [] })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital,pharmacy', max_queries: 20 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 3, maxVerify: 0, minIntervalMs: 60 })
    expect(fake.log).toHaveLength(3)
    for (let i = 1; i < 3; i++) expect(fake.log[i].at - fake.log[i - 1].at).toBeGreaterThanOrEqual(55)
  })

  it('runs at most the requested number of requests at once, and never more than 3', async () => {
    const d = dep()
    const fake = withOverpass(d, { elements: () => [], delayMs: 40 })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: ALL5.join(','), grid: false, max_queries: 20 })
    await advanceJob(d, 'zome', job.id, { maxQueries: 6, concurrency: 99, maxVerify: 0, minIntervalMs: 0 })
    expect(fake.calls).toBe(5)
    expect(fake.maxInflight).toBeLessThanOrEqual(3)
    expect(fake.maxInflight).toBeGreaterThan(1)

    const d2 = dep()
    const serial = withOverpass(d2, { elements: () => [], delayMs: 10 })
    const j2 = await createJob(d2, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic,hospital,pharmacy' })
    await advanceJob(d2, 'zome', j2.id, { maxQueries: 3, maxVerify: 0, minIntervalMs: 0 })
    expect(serial.maxInflight).toBe(1)                              // the default is one at a time
  })
})

// ---------------------------------------------------------------------------
describe('deduplication merges the same business and nothing else', () => {
  const f = (o: Partial<Found> & { name: string }): Found => ({ source_ref: `osm:node/${Math.random()}`, raw: {}, ...o })

  it('keeps same-name businesses that are in different places', () => {
    const r = dedupeFound([
      f({ name: 'City Care Clinic', area: 'Lekki', lat: 6.45, lng: 3.5 }),
      f({ name: 'City Care Clinic', area: 'Ikeja', lat: 6.6, lng: 3.35 }),
    ])
    expect(r.unique).toHaveLength(2)
  })

  it('merges the same clinic mapped twice (node and building) at the same spot', () => {
    const r = dedupeFound([
      f({ name: 'Admiralty Clinic', lat: 6.45, lng: 3.5 }),
      f({ name: 'Admiralty  Clinic', lat: 6.4501, lng: 3.5001 }),
    ])
    expect(r.unique).toHaveLength(1)
    expect(r.duplicates).toBe(1)
  })

  it('keeps two same-name records when nothing says they are the same place (no area, no coordinates)', () => {
    expect(dedupeFound([f({ name: 'Grace Pharmacy' }), f({ name: 'Grace Pharmacy' })]).unique).toHaveLength(2)
  })

  it('does not merge businesses that only share a social page or a free mailbox', () => {
    const r = dedupeFound([
      f({ name: 'Alpha Clinic', website: 'https://facebook.com/alphaclinic', email: 'alpha@gmail.com' }),
      f({ name: 'Beta Dental', website: 'https://facebook.com/betadental', email: 'beta@gmail.com' }),
      f({ name: 'Gamma Lab', website: 'https://instagram.com/gammalab' }),
      f({ name: 'Delta Lab', website: 'https://instagram.com/deltalab' }),
    ])
    expect(r.unique).toHaveLength(4)
  })

  it('merges on a shared website when the names agree, but not across unrelated names', () => {
    expect(sameBusiness(matchKey({ name: 'Lagoon Hospital', website: 'https://lagoonhospitals.com' }), matchKey({ name: 'Lagoon Hospital Ikoyi', website: 'https://www.lagoonhospitals.com/ikoyi' }))).toBe('domain')
    expect(sameBusiness(matchKey({ name: 'Lagoon Hospital', website: 'https://lagoonhospitals.com' }), matchKey({ name: 'Sunrise Dental', website: 'https://lagoonhospitals.com' }))).toBeNull()
  })

  it('keeps branches that share a switchboard number but are different places', () => {
    expect(sameBusiness(matchKey({ name: 'Reddington Hospital', phone: '0800 000 1111' }), matchKey({ name: 'Zenith Diagnostics', phone: '+234 800 000 1111' }))).toBeNull()
  })

  it('end to end: a discovery job does not collapse social-page clinics or unplaced same-name clinics', async () => {
    const d = dep({ elements: [
      { type: 'node', id: 1, lat: 6.43, lon: 3.45, tags: { name: 'Alpha Clinic', amenity: 'clinic', website: 'https://facebook.com/alpha' } },
      { type: 'node', id: 2, lat: 6.44, lon: 3.46, tags: { name: 'Beta Clinic', amenity: 'clinic', website: 'https://facebook.com/beta' } },
      { type: 'node', id: 3, lat: 6.45, lon: 3.47, tags: { name: 'Twin Pharmacy', amenity: 'clinic' } },
      { type: 'node', id: 4, lat: 6.46, lon: 3.58, tags: { name: 'Twin Pharmacy', amenity: 'clinic' } },
      { type: 'way', id: 5, center: { lat: 6.43, lon: 3.45 }, tags: { name: 'Alpha Clinic', amenity: 'clinic', website: 'https://facebook.com/alpha' } },
    ] as any })
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 20 })
    await runToEnd(d, job.id)
    const names = (await sql<{ business: string }>(`select business from contacts where workspace_id = 'zome' order by id`)).map((r) => r.business)
    expect(names.sort()).toEqual(['Alpha Clinic', 'Beta Clinic', 'Twin Pharmacy', 'Twin Pharmacy'])
  })
})

// ---------------------------------------------------------------------------
describe('search_places shares the discovery engine', () => {
  // call the tool directly: the runner shortens older tool results before the model sees them
  async function ask(osm: { elements: unknown[] }, args: Record<string, unknown> = { what: 'clinic', area: 'Lekki, Lagos' }, setup?: (d: ReturnType<typeof makeDeps>) => Promise<void>) {
    const net = fakeNet({ osm: { bbox, ...osm } })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })   // the OpenStreetMap path
    if (setup) await setup(d)
    const { TOOLS } = await import('../src/tools')
    const tool = TOOLS.dome.find((t) => t.spec.function.name === 'search_places')!
    const result = await tool.run({ d, ws: 'zome', kind: 'dome', runId: 0, dailyLimit: 5, approvalsMade: 0, seen: '', attempt: 1, turn: 1, toolCallsUsed: () => 0 }, args)
    const block = result.match(/<untrusted[^>]*>\n([\s\S]*)\n<\/untrusted>/)?.[1] ?? '[]'
    return { result, json: JSON.parse(block), net }
  }

  it('keeps same-name businesses in different places (the old name-only dedupe merged them)', async () => {
    const { json } = await ask({ elements: [
      { type: 'node', id: 1, lat: 6.43, lon: 3.45, tags: { name: 'City Care Clinic', amenity: 'clinic', 'addr:suburb': 'Lekki' } },
      { type: 'node', id: 2, lat: 6.46, lon: 3.58, tags: { name: 'City Care Clinic', amenity: 'clinic', 'addr:suburb': 'Ajah' } },
    ] })
    expect(json.map((x: any) => x.name)).toEqual(['City Care Clinic', 'City Care Clinic'])
    expect(json.map((x: any) => x.place_id)).toEqual(['osm:node/1', 'osm:node/2'])
  })

  it('merges a clinic mapped twice and says so', async () => {
    const { json, result } = await ask({ elements: [
      { type: 'node', id: 1, lat: 6.43, lon: 3.45, tags: { name: 'Admiralty Clinic', amenity: 'clinic' } },
      { type: 'way', id: 2, center: { lat: 6.4301, lon: 3.4501 }, tags: { name: 'Admiralty Clinic', amenity: 'clinic' } },
    ] })
    expect(json).toHaveLength(1)
    expect(result).toMatch(/1 duplicate listing of the same business were merged/)
  })

  it('reports the 50-result cap instead of hiding it', async () => {
    const { json, result } = await ask({ elements: population(80, ['clinic']) })
    expect(SEARCH_PLACES_LIMIT).toBe(50)
    expect(json).toHaveLength(50)
    expect(result).toMatch(/Showing 50 of 80 distinct businesses/)
  })

  it('reports a provider-limit truncation', async () => {
    const { result } = await ask({ elements: population(OVERPASS_LIMIT, ['clinic']) })
    expect(result).toMatch(/maximum of 200 places/)
  })

  it('marks a business discovery already saved, through the same matcher', async () => {
    const els = [{ type: 'node', id: 7, lat: 6.43, lon: 3.45, tags: { name: 'Admiralty Clinic', amenity: 'clinic', website: 'https://admiralty.example' } }]
    const { json } = await ask({ elements: els }, undefined, async (d) => {
      const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki, Lagos', categories: 'clinic', max_total: 5 })
      await runToEnd(d, job.id)
    })
    expect(json[0]).toMatchObject({ name: 'Admiralty Clinic', already_a_contact: true })
  })

  it('keeps its tool name and schema', async () => {
    const { TOOLS } = await import('../src/tools')
    const spec = TOOLS.dome.find((t) => t.spec.function.name === 'search_places')!.spec.function
    expect(Object.keys((spec.parameters as any).properties).sort()).toEqual(['area', 'what'])
    expect((spec.parameters as any).required).toEqual(['what', 'area'])
    expect(HEALTH_CATEGORIES).toContain('clinic')
  })
})
