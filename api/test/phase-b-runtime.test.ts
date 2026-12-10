import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, signIn } from './helpers'
import { startRun, execute, advance, stopRun } from '../src/runner'
import { decide } from '../src/approvals'
import { cleanupExpired } from '../src/retention'

beforeEach(fresh)
afterAll(() => pool.end())

const addContact = async (business: string, email: string | null, extra: { phone?: string; website?: string } = {}) =>
  Number((await sql<{ id: number }>(
    `insert into contacts (workspace_id, business, email, phone, website) values ('zome', $1, $2, $3, $4) returning id`,
    [business, email, extra.phone ?? null, extra.website ?? null]))[0].id)

async function waitingEmail(net: ReturnType<typeof fakeNet>) {
  const ct = await addContact('Runtime Clinic', 'desk@runtime.example')
  const d = makeDeps(net)
  const [u] = await sql<{ id: number }>(`insert into users (workspace_id, email) values ('zome', 'runtime@usezome.com') returning id`)
  const runId = await startRun(d, 'zome', 'dome', 'write', 'ask')
  const [a] = await sql<{ id: number }>(
    `insert into approvals (workspace_id, run_id, kind, type, title, payload)
     values ('zome', $1, 'dome', 'email', 'Email to Runtime Clinic', $2) returning id`,
    [runId, JSON.stringify({ contact_id: ct, to: 'desk@runtime.example', subject: 'Hello', body: 'Short note.\n\nBops, Zome' })])
  await sql(`update runs set status = 'waiting' where id = $1`, [runId])
  return { d, ct, runId, userId: Number(u.id), approvalId: Number(a.id) }
}

describe('Phase B runtime integration', () => {
  it('writes ordered events and one audit row per tool call', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'hello' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await execute(d, 'zome', id)

    const calls = await sql<any>(`select tool, args, ok, attempt, duration_ms from tool_calls where run_id = $1`, [id])
    expect(calls).toHaveLength(1)
    expect(calls[0].tool).toBe('note')
    expect(calls[0].args).toEqual({ text: 'hello' })
    expect(calls[0].ok).toBe(true)
    expect(Number(calls[0].attempt)).toBeGreaterThan(0)
    expect(Number(calls[0].duration_ms)).toBeGreaterThanOrEqual(0)

    const events = await sql<any>(`select seq, type from run_events where run_id = $1 order by seq`, [id])
    expect(events.map((e) => Number(e.seq))).toEqual(events.map((_, i) => i + 1))
    expect(events.some((e) => e.type === 'tool_start')).toBe(true)
    expect(events.some((e) => e.type === 'tool_end')).toBe(true)
    expect(events.some((e) => e.type === 'status')).toBe(true)
  })

  it('fences a stale attempt out of the run', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    expect(await advance(d, 'zome', id)).toBe('running')
    const [first] = await sql<any>(`select attempt from runs where id = $1`, [id])
    expect(Number(first.attempt)).toBe(1)

    expect(await stopRun(d, 'zome', id)).toBe(true)
    const [second] = await sql<any>(`select attempt, status from runs where id = $1`, [id])
    expect(Number(second.attempt)).toBe(2)
    expect(second.status).toBe('stopped')

    // an old Worker trying to finish the first attempt cannot write
    const stale = await sql(
      `update runs set status = 'done' where id = $1 and attempt = $2 returning id`, [id, first.attempt])
    expect(stale).toHaveLength(0)
  })

  it('stops a run that exceeds its wall-clock budget', async () => {
    let t = new Date('2026-12-07T09:00:00Z')
    const net = fakeNet({ model: [{ content: 'should not be called' }] })
    const d = makeDeps(net, () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask', null, { budget: { max_wall_seconds: 1 } })
    t = new Date(t.getTime() + 2_000)
    expect(await advance(d, 'zome', id)).toBe('done')
    const [run] = await sql<any>(`select status, answer from runs where id = $1`, [id])
    expect(run.status).toBe('done')
    expect(run.answer).toContain('time limit')
    expect((await sql(`select 1 from run_events where run_id = $1 and type = 'budget'`, [id])).length).toBe(1)
    expect(net.calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(0)
  })

  it('allocates one idempotency key and records the delivery state', async () => {
    const net = fakeNet()
    const { d, userId, approvalId } = await waitingEmail(net)
    expect(await decide(d, 'zome', approvalId, userId, true)).toEqual({ ok: true, status: 'approved' })

    const [ap] = await sql<any>(`select idempotency_key, delivery_state, provider_message_id, status from approvals where id = $1`, [approvalId])
    expect(ap.idempotency_key).toBe(`approval:${approvalId}`)
    expect(ap.delivery_state).toBe('sent')
    expect(ap.provider_message_id).toMatch(/^re_/)
    expect(ap.status).toBe('approved')

    const [msg] = await sql<any>(`select dedupe_key, delivery_state, provider_id from messages where direction = 'out'`)
    expect(msg.dedupe_key).toBe(`approval:${approvalId}`)
    expect(msg.delivery_state).toBe('sent')
    expect(msg.provider_id).toMatch(/^re_/)

    // a second click does not send again
    expect((await decide(d, 'zome', approvalId, userId, true)).ok).toBe(false)
    expect(net.sent()).toHaveLength(1)
  })

  it('records an ambiguous send instead of pretending it failed cleanly', async () => {
    const net = fakeNet()
    const { d, userId, approvalId } = await waitingEmail(net)
    d.fetch = (async (u: any, i: any) => {
      if (String(u).includes('api.resend.com')) throw new Error('connection reset')
      return net.fetch(u, i)
    }) as typeof fetch
    const r = await decide(d, 'zome', approvalId, userId, true)
    expect(r.ok).toBe(false)
    const [ap] = await sql<any>(`select status, delivery_state from approvals where id = $1`, [approvalId])
    expect(ap.status).toBe('failed')
    expect(ap.delivery_state).toBe('ambiguous')
    const [msg] = await sql<any>(`select delivery_state from messages where direction = 'out'`)
    expect(msg.delivery_state).toBe('ambiguous')
  })

  it('serves ordered events after a cursor', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'one' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await execute(d, 'zome', id)
    const r = await c.req('GET', `/api/runs/${id}/events?after=1`)
    expect(r.status).toBe(200)
    const seqs = r.body.events.map((e: any) => Number(e.seq))
    expect(seqs.every((n: number) => n > 1)).toBe(true)
    expect(seqs).toEqual([...seqs].sort((a: number, b: number) => a - b))
  })

  it('prunes only expired raw records', async () => {
    const net = fakeNet()
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(
      `insert into run_events (workspace_id, run_id, seq, type, expires_at)
       values ('zome', $1, 999, 'status', timestamptz '2026-12-06T09:00:00Z' /* a day before the test clock */)`, [id])
    const deleted = await cleanupExpired(d, 'zome')
    expect(deleted.run_events).toBeGreaterThanOrEqual(1)
    expect((await sql(`select 1 from run_events where run_id = $1 and seq = 999`, [id])).length).toBe(0)
  })

  it('prunes in bounded batches so a backlog never holds one long transaction', async () => {
    const d = makeDeps(fakeNet())
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    for (let i = 0; i < 3; i++) {
      await sql(`insert into run_events (workspace_id, run_id, seq, type, expires_at) values ('zome', $1, $2, 'status', timestamptz '2026-12-06T09:00:00Z' /* a day before the test clock */)`, [id, 1000 + i])
    }
    expect((await cleanupExpired(d, 'zome', 2)).run_events).toBe(2)
    expect((await cleanupExpired(d, 'zome', 2)).run_events).toBe(1)
  })

  it('verifies syntax, domain and reachability without claiming a mailbox', async () => {
    const net = fakeNet({
      dnsMx: true,
      sites: { 'https://runtimeclinic.example/': '<html><title>Runtime Clinic</title></html>' },
      model: [{ calls: [{ name: 'verify_contact', args: { contact_id: 1 } }] }, { content: 'checked' }],
    })
    const d = makeDeps(net)
    const ct = await addContact('Runtime Clinic', 'desk@runtimeclinic.example', { phone: '0803 123 4567', website: 'https://runtimeclinic.example' })
    const id = await startRun(d, 'zome', 'dome', 'verify it', 'ask')
    await execute(d, 'zome', id)
    const [row] = await sql<any>(`select email_status, phone_status, website_status from contacts where id = $1`, [ct])
    expect(row.email_status).toBe('domain_verified')
    expect(row.phone_status).toBe('syntax_valid')
    expect(row.website_status).toBe('reachable')
  })

  it('records provenance and normalised keys when a contact is saved', async () => {
    const net = fakeNet({
      osm: {
        bbox: ['6.42', '6.47', '3.43', '3.60'],
        elements: [{ type: 'node', id: 9, tags: { amenity: 'clinic', name: 'Provenance Clinic', 'addr:street': 'Admiralty Way', phone: '+234 803 123 4567', email: 'desk@provenance.example', website: 'https://provenance.example' } }],
      },
      model: [
        { calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Lekki, Lagos' } }] },
        { calls: [{ name: 'save_contact', args: { business: 'Provenance Clinic', email: 'desk@provenance.example', phone: '+234 803 123 4567', website: 'https://provenance.example', place_id: 'osm:node/9' } }] },
        { content: 'saved' },
      ],
    })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })
    const id = await startRun(d, 'zome', 'dome', 'find', 'ask')
    await execute(d, 'zome', id)
    const [ct] = await sql<any>(`select id, normalised_name, normalised_domain, normalised_phone, email_status, phone_status, website_status from contacts`)
    expect(ct.normalised_name).toBe('provenanceclinic')
    expect(ct.normalised_domain).toBe('provenance.example')
    expect(ct.normalised_phone).toBe('08031234567')
    expect(ct.email_status).toBe('syntax_valid')
    expect(ct.phone_status).toBe('syntax_valid')
    expect(ct.website_status).toBe('found')
    const evidence = await sql<any>(`select field, source from contact_evidence where contact_id = $1 order by field`, [ct.id])
    expect(evidence.length).toBeGreaterThanOrEqual(4)
    expect(evidence.every((e) => e.source === 'osm')).toBe(true)
  })
})
