import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, signIn } from './helpers'
import { addressList } from '../src/util'

// Cc and Bcc: on mail you write yourself and on drafts you approve.

beforeEach(fresh)
afterAll(() => pool.end())

describe('copy lists', () => {
  it('splits on commas, semicolons and spaces, lowercases and drops repeats', () => {
    expect(addressList('A@x.ng, b@x.ng; a@x.ng  c@x.ng')).toEqual({ ok: true, list: ['a@x.ng', 'b@x.ng', 'c@x.ng'] })
    expect(addressList(['A@x.ng'])).toEqual({ ok: true, list: ['a@x.ng'] })
    expect(addressList(undefined)).toEqual({ ok: true, list: [] })
    expect(addressList('a@x.ng, nope')).toEqual({ ok: false, bad: 'nope' })
  })
})

describe('mail you write yourself', () => {
  it('sends Cc and Bcc, and keeps them on the message', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/messages', { to: 'desk@clinic.ng', cc: 'ops@clinic.ng, Desk@clinic.ng', bcc: 'me@usezome.com', subject: 'Hello', body: 'A note.' })
    expect(r.status).toBe(201)
    const mail = net.sent().at(-1)
    expect(mail.to).toEqual(['desk@clinic.ng'])
    expect(mail.cc).toEqual(['ops@clinic.ng']) // the main address is not copied to itself
    expect(mail.bcc).toEqual(['me@usezome.com'])
    const [m] = (await c.req('GET', '/api/messages')).body
    expect(m).toMatchObject({ cc: ['ops@clinic.ng'], bcc: ['me@usezome.com'] })
  })

  it('sends no cc or bcc field when there are none', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    await c.req('POST', '/api/messages', { to: 'desk@clinic.ng', subject: 'Hello', body: 'A note.' })
    const mail = net.sent().at(-1)
    expect(mail.cc).toBeUndefined()
    expect(mail.bcc).toBeUndefined()
  })

  it('refuses a bad copy address and anyone on the do-not-contact list, and sends nothing', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    await sql(`insert into do_not_contact (workspace_id, email, reason) values ('zome', 'no@x.ng', 't')`)
    const bad = await c.req('POST', '/api/messages', { to: 'a@x.ng', cc: 'not-an-address', subject: 's', body: 'b' })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toContain('not-an-address in Cc')
    expect((await c.req('POST', '/api/messages', { to: 'a@x.ng', bcc: 'no@x.ng', subject: 's', body: 'b' })).status).toBe(409)
    expect(net.sent().filter((m) => m.subject === 's')).toHaveLength(0)
  })
})

describe('approving a draft with copies', () => {
  async function draft() {
    const [ct] = await sql<{ id: number }>(`insert into contacts (workspace_id, business, email) values ('zome', 'Cedar Clinic', 'hi@cedar.ng') returning id`)
    const [a] = await sql<{ id: number }>(`insert into approvals (workspace_id, kind, type, title, payload) values ('zome', 'dome', 'email', 't', $1) returning id`,
      [JSON.stringify({ contact_id: ct.id, to: 'hi@cedar.ng', subject: 'cedar claims', body: 'Hello' })])
    return a.id
  }

  it('sends the draft with the Cc and Bcc you add, without counting them as an edit to learn from', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const id = await draft()
    const r = await c.req('POST', `/api/approvals/${id}/approve`, { cc: 'md@cedar.ng', bcc: 'bops@usezome.com' })
    expect(r.status).toBe(200)
    const mail = net.sent().at(-1)
    expect(mail).toMatchObject({ to: ['hi@cedar.ng'], cc: ['md@cedar.ng'], bcc: ['bops@usezome.com'] })
    const [a] = await sql<{ payload: any }>(`select payload from approvals where id = $1`, [id])
    expect(a.payload.original).toBeUndefined()
    const [m] = await sql<{ cc: string[]; bcc: string[] }>(`select cc, bcc from messages where mailbox = 'outreach'`)
    expect(m).toEqual({ cc: ['md@cedar.ng'], bcc: ['bops@usezome.com'] })
  })

  it('refuses a bad copy address and leaves the draft waiting', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const id = await draft()
    expect((await c.req('POST', `/api/approvals/${id}/approve`, { cc: 'oops' })).status).toBe(400)
    const [a] = await sql<{ status: string }>(`select status from approvals where id = $1`, [id])
    expect(a.status).toBe('pending')
    expect(net.sent().filter((m) => m.subject === 'cedar claims')).toHaveLength(0)
  })

  it('will not copy someone on the do-not-contact list', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    await sql(`insert into do_not_contact (workspace_id, email, reason) values ('zome', 'no@cedar.ng', 't')`)
    const id = await draft()
    const r = await c.req('POST', `/api/approvals/${id}/approve`, { bcc: 'no@cedar.ng' })
    expect(r.status).toBe(409)
    expect(net.sent().filter((m) => m.subject === 'cedar claims')).toHaveLength(0)
  })
})
