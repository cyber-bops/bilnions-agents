// Live end-to-end evaluation of the discovery engine.
//
// This is deliberately not part of the normal suite: it calls Nominatim and
// Overpass for real and needs the local test database. Run it by hand when you
// want to record an evaluation:
//
//   cd api
//   npm run db:up
//   LIVE_DISCOVERY=1 npx vitest run test/live-discovery.test.ts
//
// It writes only to the throwaway test database. It never drafts, approves or
// sends anything.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { fresh, pool, sql, ENV } from './helpers'
import type { Deps } from '../src/env'
import { createJob, advanceJob, rankJob, jobDetail, resolveAreaBox } from '../src/discovery'

const live = process.env.LIVE_DISCOVERY === '1'
const d: Deps = {
  env: ENV,
  sql,
  fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)) as typeof fetch,
  now: () => new Date(),
}

describe.skipIf(!live)('live discovery evaluation', () => {
  beforeAll(async () => { await fresh() })
  afterAll(() => pool.end())

  it('resolves a real Lagos area', async () => {
    const box = await resolveAreaBox(d, 'Lekki Phase 1, Lagos')
    expect('box' in box).toBe(true)
    if ('box' in box) {
      const [s, n, w, e] = box.box
      expect(s).toBeGreaterThan(6)
      expect(n).toBeLessThan(7)
      expect(w).toBeGreaterThan(3)
      expect(e).toBeLessThan(4)
      console.log('area box', box.box, box.provider)
    }
  }, 30_000)

  it('finds real businesses, saves them once and ranks without verification claims', async () => {
    const job = await createJob(d, 'zome', {
      kind: 'dome', objective: 'Live evaluation: private clinics in Lekki Phase 1',
      area: 'Lekki Phase 1, Lagos', categories: 'clinic', max_total: 15,
    })
    const r = await advanceJob(d, 'zome', job.id, { maxQueries: 1, maxVerify: 3 })
    console.log('advance', { status: r.job.status, queries: r.queries, raw: r.raw, saved: r.saved, duplicates: r.duplicates, verified: r.verified, error: r.error })

    const detail = await jobDetail(d, 'zome', job.id)
    expect(detail).not.toBeNull()
    expect(detail!.candidates.length).toBeGreaterThan(0)

    const contacts = await sql<{ id: number; business: string; email_status: string; email_source: string | null }>(
      `select id, business, email_status, email_source from contacts where workspace_id = $1 order by id`, ['zome'])
    console.log('contacts', contacts.length, contacts.slice(0, 5))
    for (const c of contacts) expect(c.email_status).not.toBe('verified')

    const a = await rankJob(d, 'zome', job.id)
    const b = await rankJob(d, 'zome', job.id)
    expect(a).toEqual(b)
    expect(a.ranked.length).toBeGreaterThan(0)
    console.log('ranked', a.ranked.slice(0, 3).map((x) => ({ business: x.business, score: x.score, reasons: x.reasons })))
    console.log('excluded', a.excluded.length)
  }, 90_000)
})
