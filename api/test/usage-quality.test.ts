import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, signIn } from './helpers'

// The Usage page's speed (time to first step) and draft quality (what the person
// did with each draft), computed from the run log only.

beforeEach(fresh)
afterAll(() => pool.end())

async function run(kind: string, startedAt: string, firstStepAfterSec: number | null, trigger = 'ask') {
  const [{ id }] = await sql<{ id: number }>(
    `insert into runs (workspace_id, kind, trigger, ask, model, status, started_at, touched_at, finished_at)
     values ('zome', $1, $2, 'x', 'm', 'done', $3, $3, $3::timestamptz + interval '60 seconds') returning id`, [kind, trigger, startedAt])
  if (firstStepAfterSec !== null) {
    await sql(`insert into steps (run_id, icon, text, state, created_at) values ($1, 'search', 'first', 'done', $2::timestamptz + make_interval(secs => $3))`, [id, startedAt, firstStepAfterSec])
    await sql(`insert into steps (run_id, icon, text, state, created_at) values ($1, 'search', 'second', 'done', $2::timestamptz + make_interval(secs => $3))`, [id, startedAt, firstStepAfterSec + 20])
  }
  return id
}

describe('usage: speed and draft quality', () => {
  it('reports time to first step per agent and overall, from asked runs only', async () => {
    const net = fakeNet()
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const t = '2026-12-06T10:00:00Z'
    for (const s of [1, 2, 3, 4, 10]) await run('dome', t, s)
    await run('bean', t, 2)
    await run('bean', t, null) // no steps: the answer at 60s counts
    await run('dome', t, 500, 'schedule') // scheduled runs nobody waited for are left out
    const u = (await c.req('GET', '/api/usage?days=30')).body
    expect(u.speed.all.n).toBe(7)
    const dome = u.speed.byAgent.find((x: any) => x.kind === 'dome')
    expect(dome).toMatchObject({ n: 5, p50: 3 })
    expect(dome.p90).toBeCloseTo(7.6, 1)
    expect(u.speed.byAgent.find((x: any) => x.kind === 'bean')).toMatchObject({ n: 2, p50: 31 })
  })

  it('grades drafts: sent as written, sent after editing, declined, still waiting', async () => {
    const net = fakeNet()
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const add = (status: string, payload: object) => sql(
      `insert into approvals (workspace_id, kind, type, title, detail, payload, status, created_at) values ('zome', 'dome', 'email', 't', 'd', $1, $2, '2026-12-06T10:00:00Z')`, [JSON.stringify(payload), status])
    await add('sent', { subject: 'a' })
    await add('sent', { subject: 'a' })
    await add('sent', { subject: 'b', original: { subject: 'a' } })
    await add('declined', { subject: 'c' })
    await add('pending', { subject: 'd' })
    const u = (await c.req('GET', '/api/usage?days=30')).body
    expect(u.drafts.find((x: any) => x.kind === 'dome')).toMatchObject({ as_written: 2, edited: 1, declined: 1, waiting: 1 })
  })

  it('says nothing about speed when nothing ran', async () => {
    const net = fakeNet()
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const u = (await c.req('GET', '/api/usage?days=30')).body
    expect(u.speed.all).toBeNull()
    expect(u.drafts).toEqual([])
  })
})

describe('settings', () => {
  it('changes the name and time zone, and refuses a time zone that does not exist', async () => {
    const net = fakeNet()
    const d = makeDeps(net)
    const c = await signIn(d, net)
    expect((await c.req('PATCH', '/api/settings', { name: 'Zome HQ', time_zone: 'Europe/London' })).body).toMatchObject({ name: 'Zome HQ', time_zone: 'Europe/London' })
    expect((await c.req('PATCH', '/api/settings', { time_zone: 'Mars/Olympus' })).status).toBe(400)
    expect((await c.req('PATCH', '/api/settings', { name: '  ' })).status).toBe(400)
    expect((await c.req('GET', '/api/settings')).body.time_zone).toBe('Europe/London')
  })
})
