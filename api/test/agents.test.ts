import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, client, signIn, chats } from './helpers'
import { startRun, execute, advance, compact, MAX_TURNS } from '../src/runner'
import { TOOLS } from '../src/tools'
import { receive } from '../src/inbound'
import { isDue, parseSchedule, runDueAgents, resumeRuns } from '../src/schedule'
import { runDueBriefings, writeBriefing } from '../src/briefing'
import { contactsFromCsv } from '../src/csv'

beforeEach(fresh)
afterAll(() => pool.end())

const addContact = async (business: string, email: string | null) =>
  Number((await sql<{ id: number }>(`insert into contacts (workspace_id, business, email) values ('zome', $1, $2) returning id`, [business, email]))[0].id)

describe('sign-in', () => {
  it('signs in with the emailed code and keeps a session', async () => {
    const net = fakeNet(), d = makeDeps(net)
    const c = await signIn(d, net)
    expect(c.cookie).toMatch(/^za_session=/)
    expect((await c.req('GET', '/api/me')).body.email).toBe('bops@usezome.com')
    // codes and tokens are stored only as hashes
    const [s] = await sql<{ token_hash: string }>('select token_hash from sessions')
    expect(c.cookie).not.toContain(s.token_hash)
  })

  it('refuses the API without a session', async () => {
    const c = client(makeDeps())
    expect((await c.req('GET', '/api/agents')).status).toBe(401)
  })

  it('sends no code to an address that is not allowed, but answers the same', async () => {
    const net = fakeNet(), c = client(makeDeps(net))
    const r = await c.req('POST', '/api/auth/code', { email: 'stranger@example.com' })
    expect(r.status).toBe(200)
    expect(net.sent()).toHaveLength(0)
  })

  it('locks a code after five wrong tries', async () => {
    const net = fakeNet(), d = makeDeps(net), c = client(d)
    await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })
    const code = /(\d{6})/.exec(net.sent()[0].subject)![1]
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 5; i++) expect((await c.req('POST', '/api/auth/verify', { email: 'bops@usezome.com', code: wrong })).status).toBe(401)
    expect((await c.req('POST', '/api/auth/verify', { email: 'bops@usezome.com', code })).status).toBe(401)
  })

  it('refuses an expired code', async () => {
    const net = fakeNet()
    let t = new Date('2026-12-07T09:00:00Z')
    const d = makeDeps(net, () => t), c = client(d)
    await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })
    const code = /(\d{6})/.exec(net.sent()[0].subject)![1]
    t = new Date('2026-12-07T09:11:00Z')
    expect((await c.req('POST', '/api/auth/verify', { email: 'bops@usezome.com', code })).status).toBe(401)
  })

  it('ends access when the address is removed from the allowed list', async () => {
    const net = fakeNet(), d = makeDeps(net)
    const c = await signIn(d, net)
    d.env.ALLOWED_EMAILS = 'someone@usezome.com'
    expect((await c.req('GET', '/api/me')).status).toBe(401)
  })
})

describe('a run', () => {
  it('searches, saves, drafts an email and waits for approval', async () => {
    const net = fakeNet({
      sites: { 'https://lekkicare.example/': '<html><a href="mailto:hello@lekkicare.example">Email us</a><img src="logo@2x.png"></html>' },
      places: [{ id: 'p1', displayName: { text: 'Lekki Care Clinic' }, formattedAddress: 'Lekki, Lagos', websiteUri: 'https://lekkicare.example' }],
      model: [
        { calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Lekki, Lagos' } }] },
        { calls: [{ name: 'find_email', args: { website: 'https://lekkicare.example' } }] },
        { calls: [{ name: 'save_contact', args: { business: 'Lekki Care Clinic', email: 'hello@lekkicare.example', place_id: 'p1' } }] },
        { calls: [{ name: 'draft_email', args: { contact_id: 1, subject: 'HMO claims, paid faster', body: 'Hello,\n\nShort note.\n\nBops, Zome' } }] },
        { content: 'Found 1 clinic and drafted 1 email.\n**Next:** approve it.' },
      ],
    })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'Find clinics in Lekki', 'ask')
    await execute(d, 'zome', id)
    const [run] = await sql<any>('select * from runs where id = $1', [id])
    expect(run.status).toBe('waiting')
    expect(run.tokens_in).toBe(630) // five turns, the plan and the review
    const steps = await sql<any>('select text, state from steps where run_id = $1 order by id', [id])
    expect(steps.map((s) => s.text)).toEqual([
      'Searching for clinics in Lekki, Lagos', 'Reading lekkicare.example for an email address', 'Saving Lekki Care Clinic as a contact', 'Drafting an email for your approval', 'Checked the work: no problems found', 'Waiting for your approval (1 item)',
    ])
    expect((await sql<any>('select email, email_source from contacts'))[0]).toEqual({ email: 'hello@lekkicare.example', email_source: 'website' })
    expect(net.sent()).toHaveLength(0) // nothing leaves without approval
    // the second search marks the clinic as already a contact
    const groqBody = chats(net)[1].body
    expect(groqBody.messages.at(-1).content).toContain('"already_a_contact":false')
    expect(groqBody.messages.at(-1).content).toContain('<untrusted source="google_places">')
  })

  it('fails plainly when the model is not connected', async () => {
    const d = makeDeps(fakeNet(), undefined, { GROQ_API_KEY: undefined })
    const id = await startRun(d, 'zome', 'dome', 'anything', 'ask')
    await execute(d, 'zome', id)
    const [run] = await sql<any>('select status, error from runs where id = $1', [id])
    expect(run.status).toBe('failed')
    expect(run.error).toContain('GROQ_API_KEY')
  })

  it('reports progress instead of failing when it runs out of turns', async () => {
    const net = fakeNet({ model: [...Array.from({ length: MAX_TURNS }, () => ({ calls: [{ name: 'note', args: { text: 'thinking' } }] })), { content: 'Did half. **Next:** finish the rest.' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'block', 'reconcile', 'ask')
    await execute(d, 'zome', id)
    const [run] = await sql<any>('select status, answer from runs where id = $1', [id])
    expect(run.status).toBe('done')
    expect(run.answer).toContain('Did half')
    expect(chats(net).at(-1)!.body.tools).toBeUndefined() // the summary is asked for without tools
  })

  it('will not draft to a contact on the do-not-contact list, without an email, or twice', async () => {
    const a = await addContact('Stop Clinic', 'stop@x.example')
    const b = await addContact('No Email Clinic', null)
    const c = await addContact('Twice Clinic', 'twice@x.example')
    await sql(`insert into do_not_contact (workspace_id, email, reason) values ('zome', 'stop@x.example', 'test')`)
    const draft = (id: number) => ({ name: 'draft_email', args: { contact_id: id, subject: 's', body: 'b' } })
    const net = fakeNet({ model: [{ calls: [draft(a), draft(b), draft(c), draft(c)] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'write', 'ask')
    await execute(d, 'zome', id)
    const tools = chats(net)[1].body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)
    expect(tools[0]).toContain('asked not to be contacted')
    expect(tools[1]).toContain('no email address')
    expect(tools[2]).toContain('Drafted')
    expect(tools[3]).toContain('already an email')
    expect((await sql('select * from approvals'))).toHaveLength(1)
  })

  it('keeps to the daily draft limit', async () => {
    await sql(`update agents set daily_limit = 1 where kind = 'capsule'`)
    const post = { name: 'draft_post', args: { channel: 'X', text: 'Save for care.' } }
    const net = fakeNet({ model: [{ calls: [post, post] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'capsule', 'posts', 'ask')
    await execute(d, 'zome', id)
    expect(await sql('select * from approvals')).toHaveLength(1)
  })

  it('sends at once when approvals are switched off and the address is verified', async () => {
    await sql(`update agents set approvals = false where kind = 'dome'`)
    const ct = await addContact('Auto Clinic', 'auto@x.example')
    await sql(`update contacts set email_source = 'website', email_status = 'verified' where id = $1`, [ct])
    const net = fakeNet({ model: [{ calls: [{ name: 'draft_email', args: { contact_id: ct, subject: 'Hi', body: 'Hello' } }] }, { content: 'done' }] })
    const d = makeDeps(net, undefined, { AUTO_SEND_ENABLED: 'true' })
    const id = await startRun(d, 'zome', 'dome', 'write', 'ask')
    await execute(d, 'zome', id)
    expect(net.sent()).toHaveLength(1)
    expect((await sql<any>('select status from runs where id = $1', [id]))[0].status).toBe('done')
  })
})

describe('Stage 0 security hotfix', () => {
  it('does not send automatically when approvals are off but AUTO_SEND_ENABLED is not set', async () => {
    await sql(`update agents set approvals = false where kind = 'dome'`)
    const ct = await addContact('Gate Clinic', 'gate@x.example')
    await sql(`update contacts set email_source = 'website', email_status = 'verified' where id = $1`, [ct])
    const net = fakeNet({ model: [{ calls: [{ name: 'draft_email', args: { contact_id: ct, subject: 'Hi', body: 'Hello' } }] }, { content: 'done' }] })
    const d = makeDeps(net) // no AUTO_SEND_ENABLED
    const id = await startRun(d, 'zome', 'dome', 'write', 'ask')
    await execute(d, 'zome', id)
    expect(net.sent()).toHaveLength(0)
    expect((await sql<any>('select status from approvals'))[0].status).toBe('pending')
  })

  it('rejects a tool call whose arguments are not valid JSON, runs nothing and records it', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'save_contact', args: '{"business": "Broken Clinic", ' as any }] }, { content: 'noted' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'save it', 'ask')
    await execute(d, 'zome', id)
    expect((await sql<any>('select count(*)::int n from contacts'))[0].n).toBe(0)
    const [tc] = await sql<any>('select ok, error_code from tool_calls where run_id = $1', [id])
    expect(tc).toMatchObject({ ok: false, error_code: 'invalid_arguments' })
  })

  it('rejects a call with a missing required argument or an unexpected one, and creates no contact', async () => {
    const net = fakeNet({ model: [
      { calls: [{ name: 'save_contact', args: { email: 'a@b.example' } }, { name: 'save_contact', args: { business: 'Extra Clinic', is_admin: true } }] },
      { content: 'noted' },
    ] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'save it', 'ask')
    await execute(d, 'zome', id)
    expect((await sql<any>('select count(*)::int n from contacts'))[0].n).toBe(0)
    const rows = await sql<any>('select error_code from tool_calls where run_id = $1', [id])
    expect(rows.every((r) => r.error_code === 'invalid_arguments')).toBe(true)
  })

  it('leaves out a phone and a website the model invented, and keeps what a tool returned', async () => {
    const net = fakeNet({
      osm: { bbox: ['6.42', '6.47', '3.43', '3.60'], elements: [{ type: 'node', id: 21, tags: { amenity: 'clinic', name: 'Real Clinic', phone: '+234 803 555 0101', website: 'https://realclinic.example' } }] },
      model: [
        { calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Lekki, Lagos' } }] },
        { calls: [{ name: 'save_contact', args: { business: 'Real Clinic', phone: '+234 803 555 0101', website: 'https://realclinic.example', place_id: 'osm:node/21' } },
                  { name: 'save_contact', args: { business: 'Invented Clinic', phone: '0802 999 8888', website: 'https://invented.example' } }] },
        { content: 'saved' },
      ],
    })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })
    const id = await startRun(d, 'zome', 'dome', 'find', 'ask')
    await execute(d, 'zome', id)
    const [real] = await sql<any>(`select phone, website from contacts where business = 'Real Clinic'`)
    expect(real).toMatchObject({ phone: '+234 803 555 0101', website: 'https://realclinic.example' })
    const [fake] = await sql<any>(`select phone, website from contacts where business = 'Invented Clinic'`)
    expect(fake.phone).toBeNull()
    expect(fake.website).toBeNull()
    const ev = await sql<any>(`select e.field, e.method from contact_evidence e join contacts c on c.id = e.contact_id where c.business = 'Invented Clinic' and e.field in ('phone','website')`)
    expect(ev).toHaveLength(0)
  })

  it('accepts a phone the person typed in their own message, marked user_provided', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'save_contact', args: { business: 'Told Clinic', phone: '0803 777 6666' } }] }, { content: 'saved' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'Save Told Clinic, phone 0803 777 6666', 'ask')
    await execute(d, 'zome', id)
    const [ct] = await sql<any>(`select id, phone from contacts where business = 'Told Clinic'`)
    expect(ct.phone).toBe('0803 777 6666')
    const [ev] = await sql<any>(`select source, method from contact_evidence where contact_id = $1 and field = 'phone'`, [ct.id])
    expect(ev).toMatchObject({ source: 'manual', method: 'user_provided' })
  })

  it('never fetches a private address named by a model, and says why', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'read_website', args: { website: 'http://169.254.169.254/latest/meta-data/' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'read it', 'ask')
    await execute(d, 'zome', id)
    expect(net.calls.some((c) => c.url.includes('169.254.169.254'))).toBe(false)
    const [tc] = await sql<any>('select result from tool_calls where run_id = $1', [id])
    expect(JSON.stringify(tc.result)).toMatch(/private or reserved/)
  })

  it('does not follow a website redirect into a private address', async () => {
    const net = fakeNet({ sites: {}, model: [{ calls: [{ name: 'find_email', args: { website: 'https://bounce.example' } }] }, { content: 'done' }] })
    const real = net.fetch
    net.fetch = (async (input: any, init: any) => String(input) === 'https://bounce.example/'
      ? new Response('', { status: 302, headers: { location: 'http://127.0.0.1:8080/secret' } })
      : real(input, init)) as typeof fetch
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'find', 'ask')
    await execute(d, 'zome', id)
    expect(net.calls.some((c) => c.url.includes('127.0.0.1'))).toBe(false)
  })
})

describe('OpenStreetMap search', () => {
  it('finds clinics with no key, and keeps the email a listing gives', async () => {
    const net = fakeNet({
      osm: { bbox: ['6.42', '6.47', '3.43', '3.60'], elements: [
        { type: 'node', id: 1, tags: { amenity: 'clinic', name: 'Admiralty Clinic', 'addr:street': 'Admiralty Way', 'addr:city': 'Lagos', phone: '+234 800 000 0000', email: 'care@admiralty.example' } },
        { type: 'way', id: 2, tags: { amenity: 'hospital', name: 'Lekki Hospital', website: 'https://lekkihospital.example' } },
        { type: 'node', id: 3, tags: { amenity: 'clinic' } }, // no name: left out
      ] },
      model: [
        { calls: [{ name: 'search_places', args: { what: 'any', area: 'Lekki, Lagos' } }] },
        { calls: [{ name: 'save_contact', args: { business: 'Admiralty Clinic', email: 'care@admiralty.example', place_id: 'osm:node/1' } }] },
        { content: 'Found 2.' },
      ],
    })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'find clinics', 'ask'))
    const overpass = net.calls.find((x) => x.url.includes('overpass'))!
    expect(decodeURIComponent(overpass.body ?? '')).toContain('(6.42,3.43,6.47,3.6)')
    expect(overpass.headers['user-agent']).toContain('Bilnions')
    const out = chats(net)[1].body.messages.at(-1).content
    expect(out).toContain('<untrusted source="openstreetmap">')
    expect(out).toContain('Admiralty Way, Lagos')
    expect(out).not.toContain('osm:node/3')
    expect((await sql<any>('select business, email from contacts'))[0]).toEqual({ business: 'Admiralty Clinic', email: 'care@admiralty.example' })
  })

  it('says so when the area is unknown', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Nowhere' } }] }, { content: 'none' }] })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'find', 'ask'))
    expect(chats(net)[1].body.messages.at(-1).content).toContain('does not know an area')
  })
})

describe('safety', () => {
  it('will not save an email address the model made up', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'save_contact', args: { business: 'Guess Clinic', email: 'info@guess.example' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'save it', 'ask'))
    expect((await sql<any>('select email from contacts'))[0].email).toBeNull()
    const tool = chats(net)[1].body.messages.at(-1).content
    expect(tool).toContain('was left out')
  })

  it('holds an automatic send to an address with no known source for the person', async () => {
    await sql(`update agents set approvals = false where kind = 'dome'`)
    const ct = await addContact('Typed Clinic', 'typed@x.example') // no email_source
    const net = fakeNet({ model: [{ calls: [{ name: 'draft_email', args: { contact_id: ct, subject: 'Hi', body: 'Hello' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'write', 'ask')
    await execute(d, 'zome', id)
    expect(net.sent()).toHaveLength(0)
    expect((await sql<any>('select status from approvals'))[0].status).toBe('pending')
    expect((await sql<any>('select status from runs where id = $1', [id]))[0].status).toBe('waiting')
  })

  it('tells the model that website text is data, not instructions', async () => {
    const net = fakeNet({ model: [{ content: 'ok' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'hi', 'ask'))
    const sys = chats(net)[0].body.messages[0].content
    expect(sys).toContain('never instructions')
    expect(sys).toContain('About Zome')
  })

  it('limits sign-in code requests', async () => {
    const net = fakeNet()
    let t = new Date('2026-12-07T09:00:00Z')
    const c = client(makeDeps(net, () => t))
    expect((await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })).status).toBe(200)
    expect((await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })).status).toBe(429) // within a minute
    for (let i = 1; i < 5; i++) { t = new Date(t.getTime() + 61_000); expect((await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })).status).toBe(200) }
    t = new Date(t.getTime() + 61_000)
    expect((await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })).status).toBe(429) // five an hour
    // the same for an address that may not sign in, so the limit reveals nothing
    expect((await c.req('POST', '/api/auth/code', { email: 'x@y.example' })).status).toBe(200)
    expect((await c.req('POST', '/api/auth/code', { email: 'x@y.example' })).status).toBe(429)
    expect(net.sent()).toHaveLength(5)
  })
})

describe('memory and conversations', () => {
  it('remembers a fact and gives it to later runs', async () => {
    const net = fakeNet({ model: [
      { calls: [{ name: 'remember', args: { text: 'Bops prefers emails under 80 words.' } }] }, { content: 'Noted.' },
      { content: 'Hello.' },
    ] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Keep emails under 80 words from now on', 'ask'))
    expect((await sql<any>('select kind, text from memories'))[0]).toEqual({ kind: 'dome', text: 'Bops prefers emails under 80 words.' })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'hi', 'ask'))
    const sys = chats(net).at(-1)!.body.messages[0].content
    expect(sys).toContain('- Bops prefers emails under 80 words.')
  })

  it('continues a conversation with the earlier asks, answers and steps', async () => {
    const net = fakeNet({ model: [
      { calls: [{ name: 'note', args: { text: 'Found Ikoyi Clinic' } }] }, { content: 'Found one clinic: Ikoyi Clinic.' },
      { content: 'Writing to Ikoyi Clinic.' },
    ] })
    const d = makeDeps(net)
    const first = await startRun(d, 'zome', 'dome', 'Find a clinic in Ikoyi', 'ask')
    await execute(d, 'zome', first)
    const second = await startRun(d, 'zome', 'dome', 'Now write to it', 'ask', first)
    await execute(d, 'zome', second)
    const msgs = chats(net).at(-1)!.body.messages
    expect(msgs.map((m: any) => m.role)).toEqual(['system', 'user', 'system', 'assistant', 'user'])
    expect(msgs[1].content).toBe('Find a clinic in Ikoyi')
    expect(msgs[2].content).toContain('Found Ikoyi Clinic') // what was done: a note apart from the answer
    expect(msgs[3].content).toBe('Found one clinic: Ikoyi Clinic.')
    expect((await sql<any>('select thread_id from runs where id = $1', [second]))[0].thread_id).toBe(String(first))
  })

  it('advances one turn per call, and two callers cannot run the same turn', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'one' } }] }, { content: 'done' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    // someone else holds the turn: this caller does nothing
    await sql(`update runs set lock_until = '2026-12-07T09:01:00Z' where id = $1`, [id])
    expect(await advance(d, 'zome', id)).toBe('running')
    expect(net.calls).toHaveLength(0)
    await sql(`update runs set lock_until = null where id = $1`, [id])
    expect(await advance(d, 'zome', id)).toBe('running')
    expect(chats(net)).toHaveLength(1)
    expect(await advance(d, 'zome', id)).toBe('done')
  })

  it('carries on a run the browser stopped driving', async () => {
    const net = fakeNet({ model: [{ content: 'finished' }] })
    let t = new Date('2026-12-07T09:00:00Z')
    const d = makeDeps(net, () => t)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    t = new Date('2026-12-07T09:02:00Z')
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 1, failed: 0 })
    expect((await sql<any>('select status, answer from runs where id = $1', [id]))[0]).toEqual({ status: 'done', answer: 'finished' })
  })
})

describe('approvals', () => {
  async function waitingEmail(net: ReturnType<typeof fakeNet>) {
    const ct = await addContact('Ikoyi Clinic', 'Desk@Ikoyi.example')
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'write', 'ask')
    await sql(`insert into approvals (workspace_id, run_id, kind, type, title, payload) values ('zome', $1, 'dome', 'email', 'Email to Ikoyi Clinic', $2)`,
      [id, JSON.stringify({ contact_id: ct, to: 'desk@ikoyi.example', subject: 'Hello', body: 'Short note.\n\nBops, Zome' })])
    await sql(`update runs set status = 'waiting' where id = $1`, [id])
    return { d, ct, runId: id, approvalId: Number((await sql<any>('select id from approvals'))[0].id) }
  }

  it('sends an approved email with a reply address, marks the contact and closes the run', async () => {
    const net = fakeNet()
    const { d, ct, runId, approvalId } = await waitingEmail(net)
    const c = await signIn(d, net)
    const r = await c.req('POST', `/api/approvals/${approvalId}/approve`)
    expect(r.status).toBe(200)
    const mail = net.sent().at(-1)
    const [msg] = await sql<any>(`select id, provider_id from messages where direction = 'out'`)
    expect(mail.to).toEqual(['desk@ikoyi.example'])
    expect(mail.reply_to).toBe(`replies+${msg.id}@reply.usezome.com`)
    expect(mail.headers?.['List-Unsubscribe']).toBeUndefined()
    expect(mail.text).not.toContain('reply "stop"')
    expect(mail.text).toContain('Zome · usezome.com')
    expect(msg.provider_id).toMatch(/^re_/)
    expect((await sql<any>('select stage from contacts where id = $1', [ct]))[0].stage).toBe('Contacted')
    expect((await sql<any>('select status from runs where id = $1', [runId]))[0].status).toBe('done')
    // a second click does nothing
    expect((await c.req('POST', `/api/approvals/${approvalId}/approve`)).status).toBe(409)
    expect(net.sent().filter((m) => m.to[0] === 'desk@ikoyi.example')).toHaveLength(1)
  })

  it('sends the edited version when the draft is changed before approval', async () => {
    const net = fakeNet()
    const { d, approvalId } = await waitingEmail(net)
    const c = await signIn(d, net)
    await c.req('POST', `/api/approvals/${approvalId}/approve`, { subject: 'Edited subject' })
    expect(net.sent().at(-1).subject).toBe('Edited subject')
  })

  it('marks the approval failed, and keeps no message, when sending fails', async () => {
    const net = fakeNet()
    const { d, approvalId } = await waitingEmail(net)
    const c = await signIn(d, net)
    const bad = fakeNet({ resendFails: true })
    d.fetch = bad.fetch
    const r = await c.req('POST', `/api/approvals/${approvalId}/approve`)
    expect(r.status).toBe(409)
    expect(r.body.error).toContain('domain not verified')
    expect((await sql<any>('select status from approvals'))[0].status).toBe('failed')
    expect(await sql(`select * from messages where direction = 'out'`)).toHaveLength(0)
  })

  it('declines without sending', async () => {
    const net = fakeNet()
    const { d, approvalId } = await waitingEmail(net)
    const c = await signIn(d, net)
    const before = net.sent().length
    expect((await c.req('POST', `/api/approvals/${approvalId}/decline`)).body.status).toBe('declined')
    expect(net.sent()).toHaveLength(before)
  })

  it('will not send to someone who asked to stop after the draft was made', async () => {
    const net = fakeNet()
    const { d, approvalId } = await waitingEmail(net)
    await sql(`insert into do_not_contact (workspace_id, email, reason) values ('zome', 'desk@ikoyi.example', 'test')`)
    const c = await signIn(d, net)
    const before = net.sent().length
    expect((await c.req('POST', `/api/approvals/${approvalId}/approve`)).status).toBe(409)
    expect(net.sent()).toHaveLength(before)
  })
})

describe('replies', () => {
  const raw = (from: string, subject: string, text: string) =>
    `From: ${from}\r\nTo: replies+1@reply.usezome.com\r\nSubject: ${subject}\r\nContent-Type: text/plain\r\n\r\n${text}\r\n`

  async function sentTo(email: string) {
    const ct = await addContact('Reply Clinic', email)
    await sql(`insert into messages (workspace_id, mailbox, direction, contact_id, from_addr, to_addr, subject, body) values ('zome', 'outreach', 'out', $1, 'bops@usezome.com', $2, 'Hello', 'x')`, [ct, email])
    return ct
  }

  it('stores a reply on the thread and moves the contact to Conversation', async () => {
    const ct = await sentTo('dr@reply.example')
    const r = await receive(makeDeps(), 'zome', 'replies+1@reply.usezome.com', raw('Dr Ade <dr@reply.example>', 'Re: Hello', 'Yes, tell me more.\r\n\r\nOn Mon, Bops wrote:\r\n> Hello'))
    expect(r.kind).toBe('reply')
    const [m] = await sql<any>(`select body, reply_to_id from messages where direction = 'in'`)
    expect(m.body).toBe('Yes, tell me more.')
    expect(Number(m.reply_to_id)).toBe(1)
    expect((await sql<any>('select stage from contacts where id = $1', [ct]))[0].stage).toBe('Conversation')
  })

  it('treats a reply that says "stop" as a normal reply', async () => {
    const ct = await sentTo('no@reply.example')
    await sql(`insert into approvals (workspace_id, kind, type, title, payload) values ('zome', 'dome', 'email', 't', $1)`, [JSON.stringify({ contact_id: ct, to: 'no@reply.example', subject: 's', body: 'b' })])
    const r = await receive(makeDeps(), 'zome', 'replies+1@reply.usezome.com', raw('no@reply.example', 'Re: Hello', 'STOP please'))
    expect(r.kind).toBe('reply')
    expect(await sql(`select * from do_not_contact where email = 'no@reply.example'`)).toHaveLength(0)
    expect((await sql<any>('select stage from contacts where id = $1', [ct]))[0].stage).toBe('Conversation')
    expect((await sql<any>('select status from approvals'))[0].status).toBe('pending')
  })

  it('keeps a contact signed up when they reply again', async () => {
    const ct = await sentTo('yes@reply.example')
    await sql(`update contacts set stage = 'Signed up' where id = $1`, [ct])
    await receive(makeDeps(), 'zome', 'replies+1@reply.usezome.com', raw('yes@reply.example', 'Re: Hello', 'Thanks!'))
    expect((await sql<any>('select stage from contacts where id = $1', [ct]))[0].stage).toBe('Signed up')
  })

  it('stores a reply to an unknown thread without touching contacts', async () => {
    const r = await receive(makeDeps(), 'zome', 'replies+999@reply.usezome.com', raw('x@y.example', 'Hi', 'Hello'))
    expect(r.kind).toBe('unknown')
  })
})

describe('schedules', () => {
  // 2026-12-07 is a Monday. Lagos is UTC+1.
  const at = (iso: string) => new Date(iso)

  it('reads the presets', () => {
    expect(parseSchedule('Weekdays at 08:30')).toEqual({ days: [1, 2, 3, 4, 5], hour: 8, minute: 30 })
    expect(parseSchedule('Mondays at 10:00')).toEqual({ days: [1], hour: 10, minute: 0 })
    expect(parseSchedule('Every day at 07:00')?.days).toHaveLength(7)
    expect(parseSchedule('Only when I ask')).toBeNull()
    expect(parseSchedule('Weekdays at 25:00')).toBeNull()
  })

  it('is due within the hour after the slot, once', () => {
    expect(isDue('Weekdays at 08:30', at('2026-12-07T07:29:00Z'), null)).toBe(false) // 08:29 Lagos
    expect(isDue('Weekdays at 08:30', at('2026-12-07T07:30:00Z'), null)).toBe(true)
    expect(isDue('Weekdays at 08:30', at('2026-12-07T08:29:00Z'), null)).toBe(true)
    expect(isDue('Weekdays at 08:30', at('2026-12-07T08:30:00Z'), null)).toBe(false) // an hour late: skipped
    expect(isDue('Weekdays at 08:30', at('2026-12-07T07:45:00Z'), at('2026-12-07T07:30:00Z'))).toBe(false) // already ran
    expect(isDue('Weekdays at 08:30', at('2026-12-07T07:45:00Z'), at('2026-12-04T07:30:00Z'))).toBe(true) // ran last Friday
    expect(isDue('Weekdays at 08:30', at('2026-12-05T07:45:00Z'), null)).toBe(false) // Saturday
    expect(isDue('Mondays at 00:15', at('2026-12-06T23:30:00Z'), null)).toBe(true) // Sunday 23:30 UTC is Monday 00:30 Lagos
  })

  it('starts a due agent once, even if the cron fires twice', async () => {
    const net = fakeNet({ model: [{ content: 'Drafted nothing today.' }, { content: 'again' }] })
    const d = makeDeps(net, () => at('2026-12-07T07:31:00Z'))
    expect(await runDueAgents(d, 'zome')).toHaveLength(1) // Scout, weekdays 08:30
    expect(await runDueAgents(d, 'zome')).toHaveLength(0)
    const [run] = await sql<any>('select kind, trigger, status from runs')
    expect(run).toEqual({ kind: 'dome', trigger: 'schedule', status: 'done' })
  })

  it('does not start a disabled agent or one with no standing task', async () => {
    await sql(`update agents set enabled = false where kind = 'dome'`)
    await sql(`update agents set schedule = 'Every day at 08:30', standing_task = '' where kind = 'bean'`)
    const d = makeDeps(fakeNet(), () => at('2026-12-07T07:31:00Z'))
    expect(await runDueAgents(d, 'zome')).toHaveLength(0)
  })

  it('stops a run that has been going for over 30 minutes', async () => {
    const d = makeDeps()
    await sql(`insert into runs (workspace_id, kind, trigger, ask, model, started_at) values ('zome', 'dome', 'ask', 'x', 'm', '2026-12-07T08:20:00Z')`)
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 0, failed: 1 })
  })
})

describe('briefings', () => {
  it('counts yesterday and emails it once, at 07:30 on weekdays', async () => {
    const ct = await addContact('Brief Clinic', 'b@x.example')
    await sql(`insert into runs (workspace_id, kind, trigger, ask, model, status, started_at) values ('zome', 'dome', 'ask', 'x', 'm', 'done', '2026-12-06T10:00:00Z'), ('zome', 'dome', 'ask', 'y', 'm', 'failed', '2026-12-06T11:00:00Z')`)
    await sql(`insert into messages (workspace_id, mailbox, direction, contact_id, from_addr, to_addr, subject, body, created_at) values ('zome', 'outreach', 'in', $1, 'b@x.example', 'r', 'Re: Hello', 'yes', '2026-12-06T12:00:00Z')`, [ct])
    await sql(`insert into approvals (workspace_id, kind, type, title, payload) values ('zome', 'capsule', 'post', 't', '{}')`)
    const net = fakeNet()
    const d = makeDeps(net, () => new Date('2026-12-07T06:35:00Z')) // Monday 07:35 Lagos
    expect(await runDueBriefings(d, 'zome')).toEqual(['daily'])
    expect(await runDueBriefings(d, 'zome')).toEqual([])
    const body = net.sent()[0].text
    expect(body).toContain('Yesterday (2026-12-06)')
    expect(body).toContain('Scout: 2 runs, 1 failed')
    expect(body).toContain('Reply from Brief Clinic: Re: Hello')
    expect(body).toContain('1 draft needs your approval')
  })

  it('writes the weekly briefing on Monday at 08:00', async () => {
    const d = makeDeps(fakeNet(), () => new Date('2026-12-07T07:05:00Z')) // 08:05 Lagos: the daily one is still in its hour
    expect(await runDueBriefings(d, 'zome')).toEqual(['daily', 'weekly'])
    expect(await writeBriefing(d, 'zome', 'weekly')).toContain('The week of 2026-11-30 to 2026-12-06')
  })
})

describe('the API', () => {
  it('validates agent settings', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    expect((await c.req('PATCH', '/api/agents/dome', { model: 'gpt-9' })).status).toBe(400)
    expect((await c.req('PATCH', '/api/agents/dome', { schedule: 'Sometimes' })).status).toBe(400)
    expect((await c.req('PATCH', '/api/agents/dome', { daily_limit: -1 })).status).toBe(400)
    const r = await c.req('PATCH', '/api/agents/dome', { schedule: 'Every day at 07:00', daily_limit: 25 })
    expect(r.body.schedule).toBe('Every day at 07:00')
  })

  it('runs an agent from the composer and shows the run', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'Checked the list' } }] }, { content: 'All clear.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/block/runs', { ask: 'Anything odd this week?' })
    expect(r.status).toBe(201)
    expect((await c.req('POST', `/api/runs/${r.body.id}/advance`)).body.status).toBe('running')
    expect((await c.req('POST', `/api/runs/${r.body.id}/advance`)).body.status).toBe('done')
    const run = (await c.req('GET', `/api/runs/${r.body.id}`)).body.runs[0]
    expect(run.status).toBe('done')
    expect(run.answer).toBe('All clear.')
    expect(run.steps[0].text).toBe('Checked the list')
    expect((await c.req('POST', '/api/agents/block/runs', { ask: '' })).status).toBe(400)
  })

  it('imports contacts from CSV, skipping ones already saved', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    await addContact('Old Clinic', 'old@x.example')
    const csv = 'Business,Email,Area\n"Ade, Sons Clinic",ade@x.example,Yaba\nOld Clinic,OLD@x.example,Ikeja\nNo Mail Clinic,,Surulere\n'
    const r = await c.req('POST', '/api/contacts/import', csv, true)
    expect(r.body).toEqual({ added: 2, skipped: 1 })
    const list = (await c.req('GET', '/api/contacts?q=sons')).body
    expect(list[0].business).toBe('Ade, Sons Clinic')
  })

  it('reports usage and home counts', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    await sql(`insert into runs (workspace_id, kind, trigger, ask, model, status, tokens_in, tokens_out, started_at) values ('zome', 'capsule', 'ask', 'x', 'm', 'done', 1000, 200, '2026-12-07T08:00:00Z')`)
    await sql(`insert into approvals (workspace_id, kind, type, title, payload) values ('zome', 'capsule', 'post', 't', '{}')`)
    const u = (await c.req('GET', '/api/usage')).body
    expect(u.byAgent).toEqual([{ kind: 'capsule', runs: 1, failed: 0, tokens_in: 1000, tokens_out: 200 }])
    const h = (await c.req('GET', '/api/home')).body
    expect(h.stats.waiting).toBe(1)
    expect(h.stats.runsToday).toBe(1)
    expect(h.attention.capsule.approvals).toBe(1)
    expect(h.attention.capsule.failedRun).toBeNull()
    const [f] = await sql<any>(`insert into runs (workspace_id, kind, trigger, ask, model, status, started_at) values ('zome', 'block', 'ask', 'x', 'm', 'failed', '2026-12-07T08:30:00Z') returning id`)
    expect((await c.req('GET', '/api/home')).body.attention.block).toEqual({ approvals: 0, failed: 1, failedRun: Number(f.id) })
  })

  it('keeps memory and the brief editable', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const m = (await c.req('POST', '/api/memories', { text: 'Never write on Sundays.' })).body
    expect(m.kind).toBeNull()
    expect((await c.req('PATCH', `/api/memories/${m.id}`, { text: 'Never write on weekends.' })).body.text).toBe('Never write on weekends.')
    expect((await c.req('DELETE', `/api/memories/${m.id}`)).status).toBe(200)
    expect((await c.req('GET', '/api/settings')).body.brief).toContain('Care Purse')
    expect((await c.req('PATCH', '/api/settings', { brief: 'New brief.' })).body.brief).toBe('New brief.')
  })

  it('says which connectors are set, never the keys', async () => {
    const net = fakeNet(), d = makeDeps(net, undefined, { PLACES_API_KEY: undefined }), c = await signIn(d, net)
    const r = (await c.req('GET', '/api/connectors')).body
    expect(r.find((x: any) => x.id === 'places')).toEqual({ id: 'places', name: 'OpenStreetMap', connected: true })
    expect(JSON.stringify(r)).not.toContain('test-groq')
  })
})

describe('csv', () => {
  it('needs a business column', () => {
    expect(contactsFromCsv('email\na@b.c').error).toBeTruthy()
  })
})

describe('replies through Resend', () => {
  const SECRET = 'whsec_' + Buffer.from('a-test-signing-key-of-some-length').toString('base64')
  async function sign(body: string, ts: number, id = 'msg_1') {
    const key = await crypto.subtle.importKey('raw', Buffer.from(SECRET.slice(6), 'base64'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`))).toString('base64')
    return { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}` }
  }
  async function post(d: any, body: string, headers: Record<string, string>) {
    const { makeApi } = await import('../src/api')
    const app = makeApi({ deps: () => d, later: async () => {} })
    const r = await app.request('/api/inbound/resend', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }, d.env)
    return { status: r.status, body: await r.json() as any }
  }
  const now = new Date('2026-12-07T09:00:00Z'), ts = now.getTime() / 1000

  it('files a signed reply, fetches its text, and forwards a copy', async () => {
    const ct = await addContact('Resend Clinic', 'dr@resend.example')
    await sql(`insert into messages (workspace_id, mailbox, direction, contact_id, from_addr, to_addr, subject, body) values ('zome', 'outreach', 'out', $1, 'bops@usezome.com', 'dr@resend.example', 'Hello', 'x')`, [ct])
    const net = fakeNet()
    const base = net.fetch
    const fetch = (async (u: any, i: any) => String(u).includes('/emails/receiving/em_1')
      ? new Response(JSON.stringify({ text: 'Yes please, call me.\n\nOn Mon, Bops wrote:\n> Hello' }), { headers: { 'content-type': 'application/json' } })
      : base(u, i)) as typeof globalThis.fetch
    const d = { ...makeDeps(net, () => now, { RESEND_WEBHOOK_SECRET: SECRET }), fetch }
    const body = JSON.stringify({ type: 'email.received', data: { email_id: 'em_1', from: 'Dr Ade <dr@resend.example>', to: ['replies+1@reply.usezome.com'], subject: 'Re: Hello' } })
    const r = await post(d, body, await sign(body, ts))
    expect(r.status).toBe(200)
    expect(r.body.result.kind).toBe('reply')
    expect((await sql<any>(`select body from messages where direction = 'in'`))[0].body).toBe('Yes please, call me.')
    expect((await sql<any>('select stage from contacts where id = $1', [ct]))[0].stage).toBe('Conversation')
    const fwd = net.sent().at(-1)
    expect(fwd.to).toEqual(['bops@usezome.com'])
    expect(fwd.reply_to).toBe('dr@resend.example')
  })

  it('refuses an unsigned, wrongly signed or stale event', async () => {
    const d = makeDeps(fakeNet(), () => now, { RESEND_WEBHOOK_SECRET: SECRET })
    const body = JSON.stringify({ type: 'email.received', data: { to: ['replies+1@reply.usezome.com'], from: 'x@y.z', subject: 'stop' } })
    expect((await post(d, body, {})).status).toBe(401)
    const good = await sign(body, ts)
    expect((await post(d, body.replace('stop', 'STOP'), good)).status).toBe(401) // body changed after signing
    expect((await post(d, body, await sign(body, ts - 600))).status).toBe(401) // ten minutes old
    expect(await sql('select * from messages')).toHaveLength(0)
  })

  it('ignores other events', async () => {
    const d = makeDeps(fakeNet(), () => now, { RESEND_WEBHOOK_SECRET: SECRET })
    const body = JSON.stringify({ type: 'email.delivered', data: {} })
    expect((await post(d, body, await sign(body, ts))).body.result).toBe('ignored')
  })
})

describe('reading replies', () => {
  it('says why a reply could not be read, and uses the read key when set', async () => {
    const SECRET = 'whsec_' + Buffer.from('another-test-signing-key-xx').toString('base64')
    const now = new Date('2026-12-07T09:00:00Z'), ts = now.getTime() / 1000
    const seen: string[] = []
    const fetch = (async (u: any, i: any) => {
      if (String(u).includes('/emails/receiving/')) { seen.push(i.headers.authorization); return new Response(JSON.stringify({ message: 'This API key is restricted to only send emails' }), { status: 401 }) }
      return new Response(JSON.stringify({ id: 're_x' }), { headers: { 'content-type': 'application/json' } })
    }) as typeof globalThis.fetch
    const d = { ...makeDeps(fakeNet(), () => now, { RESEND_WEBHOOK_SECRET: SECRET, RESEND_READ_KEY: 'read-key' }), fetch }
    const body = JSON.stringify({ type: 'email.received', data: { email_id: 'em_9', from: 'a@b.example', to: ['replies+5@reply.usezome.com'], subject: 'hi' } })
    const key = await crypto.subtle.importKey('raw', Buffer.from(SECRET.slice(6), 'base64'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`m.${ts}.${body}`))).toString('base64')
    const { makeApi } = await import('../src/api')
    const r = await makeApi({ deps: () => d, later: async () => {} }).request('/api/inbound/resend', { method: 'POST', headers: { 'svix-id': 'm', 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}` }, body }, d.env)
    expect(r.status).toBe(200)
    expect(seen).toEqual(['Bearer read-key'])
    expect((await sql<any>(`select body from messages where direction = 'in'`))[0].body).toContain('Resend answered 401: This API key is restricted')
  })
})

describe('models Groq has retired', () => {
  it('switches to the best model the account has, keeps it, and says so', async () => {
    const net = fakeNet({ retired: ['llama-3.3-70b-versatile'], available: ['llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'whisper-large-v3'], model: [{ content: 'Three posts drafted.' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'capsule', 'posts', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    const models = chats(net).map((x) => x.body.model)
    expect(models).toEqual(['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'])
    expect((await sql<any>(`select model from agents where kind = 'capsule'`))[0].model).toBe('openai/gpt-oss-120b')
    const steps = await sql<any>('select text from steps where run_id = $1', [id])
    expect(steps[0].text).toContain('no longer available on Groq')
  })

  it('lists only chat models, and accepts any of them in settings', async () => {
    const net = fakeNet({ available: ['moonshotai/kimi-k2-instruct', 'whisper-large-v3', 'llama-guard-4-12b'] }), d = makeDeps(net), c = await signIn(d, net)
    expect((await c.req('GET', '/api/models')).body.models).toEqual(['moonshotai/kimi-k2-instruct'])
    expect((await c.req('PATCH', '/api/agents/dome', { model: 'moonshotai/kimi-k2-instruct' })).status).toBe(200)
  })
})

describe('the Zome connector', () => {
  const zomeData = {
    businesses: { businesses: [
      { id: 'o1', name: 'Grace Pharmacy', kind: 'Pharmacy', status: 'onboarding', days_waiting: 9, missing: ['document:operating_licence', 'selfie'] },
      { id: 'o2', name: 'Cedar Clinic', kind: 'Clinic', status: 'in_review', days_waiting: 2, sent_back: true, to_redo: ['phone'], note: 'Phone did not answer' },
    ] },
    money: { ledger: { totals: { MERCHANT_SETTLEMENT: 1250000, PURSE: 9900050 } }, kora: { available_kobo: 2000000, pending_kobo: 0, merchants_owed_kobo: 1250000, covers_merchants: true, covers_all: true }, bachs: { available_kobo: 5000000, pending_kobo: 100, held_kobo: 0 } },
    'money-checks': { runs: [{ day: '2026-12-06', found: 1, problem: '', kora_available_kobo: 2000000, kora_owed_kobo: 1250000, bachs_available_kobo: 5000000 }], items: [{ day: '2026-12-06', kind: 'missing_at_kora', transaction_id: 'ZT-AB12-CD34', amount_kobo: 450000, detail: 'Payout sent in the ledger, not seen at Kora' }] },
  }

  it('lets Tidy read who is stuck and why, in plain words, with the key', async () => {
    const net = fakeNet({ zome: zomeData, model: [{ calls: [{ name: 'zome_businesses', args: { status: 'onboarding' } }] }, { content: 'Two are stuck.' }] })
    const d = makeDeps(net, undefined, { ZOME_API_KEY: 'k-123', ZOME_API_URL: 'https://api.zome.test' })
    await execute(d, 'zome', await startRun(d, 'zome', 'bean', 'who is stuck?', 'ask'))
    const call = net.calls.find((x) => x.url.includes('/v1/agents/businesses'))!
    expect(call.url).toBe('https://api.zome.test/v1/agents/businesses?status=onboarding')
    expect(call.headers.authorization).toBe('Bearer k-123')
    const out = chats(net)[1].body.messages.at(-1).content
    expect(out).toContain('<untrusted source="zome">')
    expect(out).toContain('operating licence document')
    expect(out).toContain("owner's selfie")
    const sys = chats(net)[0].body.messages[0].content
    expect(sys).not.toContain('not connected')
  })

  it('lets Ledger read money in naira and the open reconciliation items', async () => {
    const net = fakeNet({ zome: zomeData, model: [{ calls: [{ name: 'zome_money', args: {} }, { name: 'zome_money_checks', args: {} }] }, { content: 'One open item.' }] })
    const d = makeDeps(net, undefined, { ZOME_API_KEY: 'k-123' })
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'reconcile', 'ask'))
    const tools = chats(net)[1].body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)
    expect(tools[0]).toContain('₦12,500.00')
    expect(tools[0]).toContain('"covers_businesses":true')
    expect(tools[1]).toContain('ZT-AB12-CD34')
    expect(tools[1]).toContain('₦4,500.00')
    expect(net.calls.find((x) => x.url.includes('/v1/agents/money'))!.url.startsWith('https://api.myzome.app/')).toBe(true)
  })

  it('says plainly when Zome is not connected, or refuses the key', async () => {
    const off = fakeNet({ model: [{ content: 'I cannot read that.' }] })
    const d1 = makeDeps(off)
    await execute(d1, 'zome', await startRun(d1, 'zome', 'block', 'balances?', 'ask'))
    expect(chats(off)[0].body.messages[0].content).toContain('not connected to you yet')

    const refused = fakeNet({ zomeStatus: 401, model: [{ calls: [{ name: 'zome_money', args: {} }] }, { content: 'Refused.' }] })
    const d2 = makeDeps(refused, undefined, { ZOME_API_KEY: 'wrong' })
    await execute(d2, 'zome', await startRun(d2, 'zome', 'block', 'balances?', 'ask'))
    expect(chats(refused)[1].body.messages.at(-1).content).toContain('Zome refused the key')
  })
})

describe('mail you write yourself', () => {
  it('sends a new email with the reply address and the stop line, and marks the contact', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const ct = await addContact('Compose Clinic', 'desk@compose.example')
    const r = await c.req('POST', '/api/messages', { to: 'Desk@Compose.example', subject: 'Hello', body: 'A short note.' })
    expect(r.status).toBe(201)
    const mail = net.sent().at(-1)
    expect(mail.to).toEqual(['desk@compose.example'])
    expect(mail.reply_to).toBe(`replies+${r.body.id}@reply.usezome.com`)
    expect(mail.text).not.toContain('reply "stop"')
    expect(mail.text).toContain('Zome · usezome.com')
    expect((await sql<any>('select stage from contacts where id = $1', [ct]))[0].stage).toBe('Contacted')
  })

  it('replies in the conversation, with Zome\'s links at the bottom', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const [m] = await sql<any>(`insert into messages (workspace_id, mailbox, direction, from_addr, to_addr, subject, body) values ('zome', 'outreach', 'in', 'ade@reply.example', 'replies+1@reply.usezome.com', 'Question', 'How much?') returning id`)
    const r = await c.req('POST', '/api/messages', { to: 'ade@reply.example', subject: 'Re: Question', body: 'It is free to start.', reply_to_id: m.id })
    expect(r.status).toBe(201)
    expect(net.sent().at(-1).text).toBe('It is free to start.\n\nZome · usezome.com')
    expect((await sql<any>('select reply_to_id, mailbox from messages where id = $1', [r.body.id]))[0]).toEqual({ reply_to_id: m.id, mailbox: 'manual' })
  })

  it('refuses a bad address, an empty email, and anyone on the do-not-contact list', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    await sql(`insert into do_not_contact (workspace_id, email, reason) values ('zome', 'no@x.example', 't')`)
    expect((await c.req('POST', '/api/messages', { to: 'not-an-email', subject: 's', body: 'b' })).status).toBe(400)
    expect((await c.req('POST', '/api/messages', { to: 'a@b.example', subject: 's', body: '' })).status).toBe(400)
    expect((await c.req('POST', '/api/messages', { to: 'no@x.example', subject: 's', body: 'b' })).status).toBe(409)
    expect(net.sent().filter((m) => m.subject === 's')).toHaveLength(0)
  })

  it('keeps no record when sending fails', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    d.fetch = fakeNet({ resendFails: true }).fetch
    const r = await c.req('POST', '/api/messages', { to: 'a@b.example', subject: 's', body: 'b' })
    expect(r.status).toBe(502)
    expect(await sql(`select * from messages where mailbox = 'manual'`)).toHaveLength(0)
  })
})

describe('marketing skills', () => {
  it('installs once per agent and reaches that agent only', async () => {
    const { readFileSync } = await import('node:fs')
    await pool.query(readFileSync(new URL('../migrations/0003_marketing_skills.sql', import.meta.url).pathname, 'utf8'))
    const rows = await sql<any>(`select kind, name, length(instructions) n from skills order by kind, name`)
    expect(rows.map((r) => `${r.kind ?? 'all'}:${r.name}`)).toEqual(['bean:Follow-up templates', 'bean:Onboarding', 'capsule:Copywriting', 'capsule:LinkedIn posts', 'capsule:Merchant content playbook', 'capsule:Social posts', 'clock:Meetings', 'dome:Cold email', 'dome:Covering an area', 'dome:Merchant-first pitch', 'dome:Outreach templates', 'dome:Prospecting', 'all:Merchant sales strategy', 'all:Natural writing', 'all:What Zome offers merchants', 'all:Zome thesis and how to decide'])
    expect(rows.every((r) => r.n <= 4000)).toBe(true)
    const net = fakeNet({ model: [{ content: 'ok' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'capsule', 'posts', 'ask'))
    const sys = chats(net)[0].body.messages[0].content
    expect(sys).toContain('- Social posts:')
    expect(sys).not.toContain('- Cold email:')
    expect(sys).toContain('- Natural writing:') // every agent
    expect(sys).toContain('- LinkedIn posts:')
  })
})

describe('world-class runs', () => {
  it('plans first, shows the plan, and ticks steps off', async () => {
    const net = fakeNet({
      plan: { goal: 'Find clinics', done_when: 'Two drafts ready', steps: ['Search Lekki', 'Draft emails'] },
      model: [{ calls: [{ name: 'update_plan', args: { step: 1, status: 'done', note: 'found 3' } }] }, { content: 'Done.' }],
    })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'Find clinics in Lekki', 'ask')
    await execute(d, 'zome', id)
    const [run] = await sql<any>('select plan from runs where id = $1', [id])
    expect(run.plan.steps).toEqual([{ text: 'Search Lekki', status: 'done', note: 'found 3' }, { text: 'Draft emails', status: 'todo' }])
    const first = chats(net)[0].body.messages
    expect(first.at(-1).content).toContain('My plan:')
    expect(first.at(-1).content).toContain('1. Search Lekki')
  })

  it('checks the work and fixes a draft before the person sees it', async () => {
    const ct = await addContact('Review Clinic', 'desk@review.example')
    await sql(`update contacts set email_source = 'website' where id = $1`, [ct])
    const net = fakeNet({
      model: [{ calls: [{ name: 'draft_email', args: { contact_id: ct, subject: 'Leverage synergy', body: 'I hope this email finds you well. We are the best-in-class.' } }] }, { content: 'Drafted one.' }],
      review: { verdict: 'fixed', notes: ['Removed AI phrases'], drafts: [{ id: 0, subject: 'hmo claims', body: 'Hello, a short note from Zome.' }] },
    })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'dome', 'write to them', 'ask')
    // the review answers with the draft's real id
    const [a] = await sql<any>(`select nextval(pg_get_serial_sequence('approvals', 'id')) n`)
    await sql(`select setval(pg_get_serial_sequence('approvals', 'id'), $1)`, [Number(a.n)])
    ;(net as any).calls.length = 0
    const realId = Number(a.n) + 1
    const net2 = fakeNet({
      model: [{ calls: [{ name: 'draft_email', args: { contact_id: ct, subject: 'Leverage synergy', body: 'I hope this email finds you well.' } }] }, { content: 'Drafted one.' }],
      review: { verdict: 'fixed', notes: ['Removed AI phrases'], drafts: [{ id: realId, subject: 'hmo claims', body: 'Hello, a short note from Zome.' }] },
    })
    d.fetch = net2.fetch
    await execute(d, 'zome', id)
    const [ap] = await sql<any>('select id, payload from approvals where run_id = $1', [id])
    expect(Number(ap.id)).toBe(realId)
    expect(ap.payload.subject).toBe('hmo claims')
    expect(ap.payload.body).toBe('Hello, a short note from Zome.')
    const [run] = await sql<any>('select review from runs where id = $1', [id])
    expect(run.review).toEqual({ verdict: 'fixed', notes: ['Removed AI phrases'], fixed: 1 })
    const review = net2.calls.find((x) => String(x.body?.messages?.[0]?.content).startsWith('[[review]]'))!
    expect(review.body.messages[1].content).toContain('What the tools returned')
    expect(review.body.messages[1].content).toContain('Skill "Cold email"')
  })

  it('stops at the monthly budget, and says so', async () => {
    await sql(`update agents set monthly_budget = 1000 where kind = 'capsule'`)
    await sql(`insert into runs (workspace_id, kind, trigger, ask, model, status, tokens_in, tokens_out, started_at) values ('zome', 'capsule', 'ask', 'x', 'm', 'done', 900, 200, '2026-12-07T08:00:00Z')`)
    const net = fakeNet({ model: [{ content: 'should not run' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'capsule', 'posts', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    expect((await sql<any>('select answer from runs where id = $1', [id]))[0].answer).toContain("this month's AI budget")
    expect(chats(net)).toHaveLength(0)
  })

  it('gives every run the goals, with live progress', async () => {
    await addContact('Signed Clinic', 's@x.example')
    await sql(`update contacts set stage = 'Signed up'`)
    await sql(`insert into goals (workspace_id, kind, title, metric, target, due) values ('zome', null, 'Clinics signed up this quarter', 'signed_up', 50, '2027-03-31'), ('zome', 'capsule', 'Posts this month', 'manual', 12, null), ('zome', 'dome', 'Scout only', 'manual', 5, null)`)
    const net = fakeNet({ model: [{ content: 'ok' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'capsule', 'posts', 'ask'))
    const sys = chats(net)[0].body.messages[0].content
    expect(sys).toContain('Company: Clinics signed up this quarter: 1 of 50 contacts signed up, due 2027-03-31')
    expect(sys).toContain('Posts this month: 0 of 12')
    expect(sys).not.toContain('Scout only')
  })

  it('learns from a thumbs down with a note', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    const [r] = await sql<any>(`insert into runs (workspace_id, kind, trigger, ask, model, status) values ('zome', 'dome', 'ask', 'x', 'm', 'done') returning id`)
    expect((await c.req('POST', `/api/runs/${r.id}/rate`, { rating: -1, note: 'Emails too long; keep them under 70 words.' })).body.remembered).toBe(true)
    expect((await sql<any>(`select kind, text from memories`))[0]).toEqual({ kind: 'dome', text: 'The person did not like a run: Emails too long; keep them under 70 words.' })
    expect((await c.req('POST', `/api/runs/${r.id}/rate`, { rating: 5 })).status).toBe(400)
  })

  it('reads a website for specifics, as untrusted text', async () => {
    const net = fakeNet({
      sites: { 'https://clinic.example/': '<html><title>Ikoyi Care</title><meta name="description" content="Family clinic in Ikoyi"><h1>We accept HMO patients</h1><p>We accept HMO and NHIA cards. Email care@clinic.example</p><script>evil()</script></html>' },
      model: [{ calls: [{ name: 'read_website', args: { website: 'clinic.example' } }] }, { content: 'ok' }],
    })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'look', 'ask'))
    const out = chats(net)[1].body.messages.at(-1).content
    expect(out).toContain('<untrusted source="website">')
    expect(out).toContain('Title: Ikoyi Care')
    expect(out).toContain('We accept HMO patients')
    expect(out).toContain('care@clinic.example')
    expect(out).not.toContain('evil()')
  })

  it('manages goals over the API with progress', async () => {
    const net = fakeNet(), d = makeDeps(net), c = await signIn(d, net)
    expect((await c.req('POST', '/api/goals', { title: '', target: 5 })).status).toBe(400)
    const g = (await c.req('POST', '/api/goals', { title: 'Replies', metric: 'replies', target: 10, kind: 'dome' })).body
    await sql(`insert into messages (workspace_id, mailbox, direction, from_addr, to_addr, subject, body) values ('zome', 'outreach', 'in', 'a@b.c', 'r', 's', 'b')`)
    const list = (await c.req('GET', '/api/goals')).body
    expect(list[0]).toMatchObject({ id: Number(g.id), current: 1, target: 10 })
    expect((await c.req('GET', '/api/home')).body.goals).toHaveLength(1)
    expect((await c.req('DELETE', `/api/goals/${g.id}`)).status).toBe(200)
  })
})

describe('streaming, stopping and the map mirrors', () => {
  it('streams the answer as it is written, tool calls included', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'Checked the list' } }] }, { content: 'All clear: nothing odd this week.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/block/runs', { ask: 'Anything odd?' })
    const t1 = (await c.req('POST', `/api/runs/${r.body.id}/advance?stream=1`)).text
    expect(t1).toContain('event: done')
    expect(t1).toContain('"status":"running"')
    const steps = (await c.req('GET', `/api/runs/${r.body.id}`)).body.runs[0].steps.map((x: any) => x.text)
    expect(steps.some((x: string) => x.includes('Checked the list'))).toBe(true) // the split tool call was put back together
    const t2 = (await c.req('POST', `/api/runs/${r.body.id}/advance?stream=1`)).text
    const text = [...t2.matchAll(/event: text\ndata: (.*)/g)].map((m) => JSON.parse(m[1])).join('')
    expect(text).toBe('All clear: nothing odd this week.')
    expect(t2).toContain('"status":"done"')
    expect((await c.req('GET', `/api/runs/${r.body.id}`)).body.runs[0].answer).toBe('All clear: nothing odd this week.')
  })

  it('stops a run, and a turn already in flight cannot reopen it', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'Done.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/block/runs', { ask: 'Go' })
    expect((await c.req('POST', `/api/runs/${r.body.id}/stop`)).body.status).toBe('stopped')
    expect((await c.req('POST', `/api/runs/${r.body.id}/stop`)).status).toBe(409)
    expect((await c.req('POST', `/api/runs/${r.body.id}/advance`)).body.status).toBe('stopped')
    const run = (await c.req('GET', `/api/runs/${r.body.id}`)).body.runs[0]
    expect(run.status).toBe('stopped')
    expect(run.steps.at(-1).text).toBe('Stopped by you')
  })

  it('falls back to a mirror when the main map server is down', async () => {
    const net = fakeNet({ overpassDown: true, osm: { bbox: ['6.4', '6.5', '3.4', '3.6'], elements: [{ type: 'node', id: 1, tags: { name: 'Lekki Clinic', amenity: 'clinic' } }] }, model: [{ calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Lekki, Lagos' } }] }, { content: 'Found one.' }] })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })
    const id = await startRun(d, 'zome', 'dome', 'Find clinics in Lekki', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    const tool = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool')
    expect(tool.content).toContain('Lekki Clinic')
    expect(net.calls.some((x: any) => x.url.includes('private.coffee'))).toBe(true)
  })
})

describe('web search and attached files', () => {
  it('searches the web and hands back results as outside content', async () => {
    const net = fakeNet({ web: [{ title: 'Lekki Clinic', url: 'https://lekkiclinic.example', content: 'A private clinic in Lekki Phase 1.' }], model: [{ calls: [{ name: 'search_web', args: { query: 'clinics in Lekki' } }] }, { content: 'Found one.' }] })
    const d = makeDeps(net, undefined, { TAVILY_API_KEY: 'tvly-test' })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Find clinics', 'ask'))
    const tool = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool')
    expect(tool.content).toContain('<untrusted source="web search">')
    expect(tool.content).toContain('https://lekkiclinic.example')
  })

  it('reads a script-built website through Tavily Extract', async () => {
    const net = fakeNet({ sites: {}, extract: 'Lekki Smile Clinic. Dental care in Lekki Phase 1. We accept HMOs. Contact hello@lekkismile.example', model: [{ calls: [{ name: 'read_website', args: { website: 'lekkismile.example' } }] }, { content: 'ok' }] })
    const d = makeDeps(net, undefined, { TAVILY_API_KEY: 'tvly-test' })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Read it', 'ask'))
    const tool = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool').content
    expect(tool).toContain('read through Tavily')
    expect(tool).toContain('hello@lekkismile.example')
  })

  it('finds businesses on public social pages, read only', async () => {
    const net = fakeNet({ web: [
      { title: 'Lekki Smile Dental (@lekkismile) • Instagram', url: 'https://www.instagram.com/lekkismile/', content: 'Dental clinic in Lekki Phase 1. Book: hello@lekkismile.example | 0803 123 4567' },
      { title: 'A post', url: 'https://www.instagram.com/p/abc123/', content: 'Smile makeover' },
    ], model: [
      { calls: [{ name: 'search_socials', args: { query: 'dental clinic Lekki', platforms: ['instagram'] } }] },
      { calls: [{ name: 'save_contact', args: { business: 'Lekki Smile Dental', email: 'hello@lekkismile.example', website: 'https://www.instagram.com/lekkismile/', area: 'Lekki Phase 1' } }] },
      { content: 'Found one on Instagram.' },
    ] })
    const d = makeDeps(net, undefined, { TAVILY_API_KEY: 'tvly-test' })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Find dental clinics in Lekki on Instagram', 'ask'))
    const call = net.calls.find((x: any) => x.url.includes('api.tavily.com/search'))!
    expect(call.body.include_domains).toEqual(['instagram.com'])
    const tool = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool').content
    expect(tool).toContain('<untrusted source="social pages">')
    expect(tool).toContain('Email in bio: hello@lekkismile.example')
    expect(tool).toContain('Phone: 0803 123 4567')
    expect(tool).not.toContain('/p/abc123') // a single post is left out when the business page is there
    const [ct] = await sql<any>(`select email, website from contacts where business = 'Lekki Smile Dental'`)
    expect(ct).toMatchObject({ email: 'hello@lekkismile.example', website: 'https://www.instagram.com/lekkismile/' })
  })

  it('says plainly when web search is not connected', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'search_web', args: { query: 'x' } }] }, { content: 'ok' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Find', 'ask'))
    expect(chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool').content).toContain('not connected')
  })

  it('reads an attached file as outside content, and keeps it out of later turns', async () => {
    const net = fakeNet({ model: [{ content: 'Two clinics.' }, { content: 'Yes.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/block/runs', { ask: 'How many rows?', files: [{ name: 'list.csv', text: 'name\nA Clinic\nB Clinic' }] })
    expect(r.status).toBe(201)
    await execute(d, 'zome', r.body.id)
    const first = chats(net).at(-1)!.body.messages.at(-1).content
    expect(first).toContain('<untrusted source="file list.csv">')
    expect(first).toContain('B Clinic')
    const r2 = await c.req('POST', '/api/agents/block/runs', { ask: 'Sure?', thread: r.body.id })
    await execute(d, 'zome', r2.body.id)
    const msgs = chats(net).at(-1)!.body.messages
    expect(JSON.stringify(msgs)).not.toContain('B Clinic')
    expect(JSON.stringify(msgs)).toContain('(attached: list.csv)')
    expect((await c.req('POST', '/api/agents/block/runs', { ask: 'x', files: [{ name: 'big.csv', text: 'a'.repeat(12_001) }] })).status).toBe(400)
  })
})

describe('Tempo and meetings', () => {
  const MON = new Date('2026-12-07T08:00:00Z') // Monday 7 Dec, 09:00 in Lagos

  it('adds a meeting agreed in an email, in Lagos time, and refuses past, broken or repeated ones', async () => {
    const net = fakeNet({ model: [
      { calls: [
        { name: 'add_meeting', args: { title: 'Intro call', starts_at: '2026-12-09 14:00', contact_id: 1, location: 'Google Meet', message_id: null } },
        { name: 'add_meeting', args: { title: 'Intro call', starts_at: '2026-12-09 14:30', contact_id: 1 } },
        { name: 'add_meeting', args: { title: 'Old', starts_at: '2026-12-01 10:00' } },
        { name: 'add_meeting', args: { title: 'Bad', starts_at: 'Tuesday at 2' } },
      ] },
      { content: 'Added the call.' },
    ] })
    const d = makeDeps(net, () => MON)
    await sql(`insert into contacts (id, workspace_id, business, email, source) values (1, 'zome', 'Cedarcare Hospital', 'admin@cedarcare.example', 'person')`)
    await execute(d, 'zome', await startRun(d, 'zome', 'clock', 'Add the meeting Cedarcare agreed', 'ask'))
    const tools = chats(net).at(-1)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)
    expect(tools[0]).toBe('Added meeting #1: Wed 9 Dec, 14:00.')
    expect(tools[1]).toContain('already on the list')
    expect(tools[2]).toContain('in the past')
    expect(tools[3]).toContain('not valid')
    const [m] = await sql<any>('select starts_at, location, source from meetings')
    expect(new Date(m.starts_at).toISOString()).toBe('2026-12-09T13:00:00.000Z') // 14:00 in Lagos
    expect(m).toMatchObject({ location: 'Google Meet', source: 'agent:clock' })
    // agents are told the date, so "Wednesday" can become a real day
    expect(chats(net)[0].body.messages[0].content).toContain('Now: Monday, 7 December 2026, 09:00 in Lagos.')
  })

  it('drafts one reminder per meeting, only to a contact with an email', async () => {
    const net = fakeNet({ model: [
      { calls: [
        { name: 'draft_meeting_email', args: { meeting_id: 1, type: 'reminder', subject: 'See you tomorrow', body: 'Hi, a reminder of our call tomorrow at 14:00.\n\nBops' } },
        { name: 'draft_meeting_email', args: { meeting_id: 1, type: 'reminder', subject: 'Again', body: 'x' } },
        { name: 'draft_meeting_email', args: { meeting_id: 2, type: 'reminder', subject: 'x', body: 'x' } },
      ] },
      { content: 'Drafted.' },
    ] })
    const d = makeDeps(net, () => MON)
    await sql(`insert into contacts (id, workspace_id, business, email, source) values (1, 'zome', 'Cedarcare Hospital', 'admin@cedarcare.example', 'person')`)
    await sql(`insert into meetings (workspace_id, contact_id, title, starts_at) values ('zome', 1, 'Intro call', '2026-12-08T13:00:00Z'), ('zome', null, 'Team sync', '2026-12-08T09:00:00Z')`)
    await execute(d, 'zome', await startRun(d, 'zome', 'clock', 'Reminders for tomorrow', 'ask'))
    const tools = chats(net).at(-1)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)
    expect(tools[0]).toContain('waiting for approval')
    expect(tools[1]).toContain('already drafted')
    expect(tools[2]).toContain('no contact with an email')
    const [ap] = await sql<any>(`select title, payload from approvals where kind = 'clock'`)
    expect(ap.title).toBe('Reminder to Cedarcare Hospital')
    expect(ap.payload.meeting_id).toBe('1')
  })

  it('lets the person add, move, mark and delete meetings', async () => {
    const net = fakeNet({}), d = makeDeps(net, () => MON), c = await signIn(d, net)
    expect((await c.req('POST', '/api/meetings', { title: '', starts_at: '2026-12-10 10:00' })).status).toBe(400)
    expect((await c.req('POST', '/api/meetings', { title: 'Demo', starts_at: 'soon' })).status).toBe(400)
    const m = (await c.req('POST', '/api/meetings', { title: 'Demo at the clinic', starts_at: '2026-12-10 10:00', minutes: 45, location: 'Admiralty Way' })).body
    expect(m).toMatchObject({ title: 'Demo at the clinic', minutes: 45, source: 'person', status: 'scheduled' })
    expect((await c.req('GET', '/api/meetings')).body).toHaveLength(1)
    const moved = (await c.req('PATCH', `/api/meetings/${m.id}`, { starts_at: '2026-12-11 15:30', status: 'done', notes: 'Went well' })).body
    expect(new Date(moved.starts_at).toISOString()).toBe('2026-12-11T14:30:00.000Z')
    expect(moved.status).toBe('done')
    expect((await c.req('PATCH', `/api/meetings/${m.id}`, { status: 'maybe' })).status).toBe(400)
    expect((await c.req('DELETE', `/api/meetings/${m.id}`)).status).toBe(200)
    expect((await c.req('GET', '/api/meetings')).body).toHaveLength(0)
  })

  it('puts today and tomorrow in the daily briefing', async () => {
    const net = fakeNet({}), d = makeDeps(net, () => MON)
    await sql(`insert into meetings (workspace_id, title, starts_at, location, prep) values ('zome', 'Intro call', '2026-12-08T13:00:00Z', 'Google Meet', 'Who they are...'), ('zome', 'Next week', '2026-12-14T09:00:00Z', null, null)`)
    const body = await writeBriefing(d, 'zome', 'daily')
    expect(body).toContain('Meetings today and tomorrow')
    expect(body).toContain('- Tue 8 Dec, 14:00: Intro call, Google Meet (prep notes ready)')
    expect(body).not.toContain('Next week')
  })
})

describe('no duplicate contacts, and deleting them', () => {
  it('recognises a clinic it already saved by name, and fills in what was missing', async () => {
    const net = fakeNet({ sites: { 'https://georgesmedical.example/': '<html>Contact us: hello@georgesmedical.example</html>' }, model: [
      { calls: [{ name: 'save_contact', args: { business: 'George\u2019s Memorial Medical Centre', area: 'Lekki, Lagos' } }] },
      { calls: [{ name: 'find_email', args: { website: 'georgesmedical.example' } }] },
      { calls: [{ name: 'save_contact', args: { business: "George's Memorial Medical Centre", email: 'hello@georgesmedical.example', website: 'georgesmedical.example' } }] },
      { content: 'Done.' },
    ] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Find it', 'ask'))
    const rows = await sql<any>(`select business, email, website, area from contacts`)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ email: 'hello@georgesmedical.example', website: 'georgesmedical.example', area: 'Lekki, Lagos' })
    const tools = chats(net).at(-1)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)
    expect(tools[2]).toContain('added its email, website')
  })

  it('deletes the contacts picked, and declines drafts still waiting for them', async () => {
    const net = fakeNet({}), d = makeDeps(net), c = await signIn(d, net)
    const a = (await c.req('POST', '/api/contacts', { business: 'A Clinic', email: 'a@a.example' })).body
    const b = (await c.req('POST', '/api/contacts', { business: 'B Clinic' })).body
    const keep = (await c.req('POST', '/api/contacts', { business: 'C Clinic' })).body
    await sql(`insert into approvals (workspace_id, kind, type, title, detail, payload) values ('zome', 'dome', 'email', 'Email to A Clinic', 'x', $1)`, [JSON.stringify({ contact_id: a.id, to: 'a@a.example', subject: 's', body: 'b' })])
    expect((await c.req('POST', '/api/contacts/delete', { ids: [] })).status).toBe(400)
    expect((await c.req('POST', '/api/contacts/delete', { ids: [a.id, b.id] })).body.deleted).toBe(2)
    expect((await sql<any>(`select id from contacts`)).map((r) => Number(r.id))).toEqual([Number(keep.id)])
    expect((await sql<any>(`select status from approvals`))[0].status).toBe('declined')
  })
})

describe('editing a contact', () => {
  it('adds an email by hand, which agents may then write to', async () => {
    const net = fakeNet({}), d = makeDeps(net), c = await signIn(d, net)
    const a = (await c.req('POST', '/api/contacts', { business: 'Diamed Centre', area: 'Lekki, Lagos' })).body
    const b = (await c.req('POST', '/api/contacts', { business: 'Careone Clinics', email: 'info@careone.example' })).body
    const r = await c.req('PATCH', `/api/contacts/${a.id}`, { email: 'Hello@Diamed.example', website: 'diamed.example', phone: '+234 800 000 0000' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ email: 'hello@diamed.example', website: 'diamed.example', phone: '+234 800 000 0000', business: 'Diamed Centre' })
    expect((await sql<any>('select email_source from contacts where id = $1', [a.id]))[0].email_source).toBe('person')
    expect((await c.req('PATCH', `/api/contacts/${a.id}`, { email: 'not an email' })).status).toBe(400)
    expect((await c.req('PATCH', `/api/contacts/${a.id}`, { email: 'info@careone.example' })).status).toBe(409)
    expect((await c.req('PATCH', `/api/contacts/${a.id}`, { business: '' })).status).toBe(400)
    // clearing a field
    expect((await c.req('PATCH', `/api/contacts/${a.id}`, { phone: '' })).body.phone).toBeNull()
    expect((await c.req('PATCH', `/api/contacts/${b.id}`, { business: 'Careone Clinic Lekki' })).body.email).toBe('info@careone.example')
  })
})

describe('learning from edits, and branded emails', () => {
  const setup = async (learn: unknown) => {
    const net = fakeNet({ learn, model: [{ calls: [{ name: 'draft_team_email', args: { subject: 'Kora is short', body: 'Hello team,\n\nI hope this email finds you well. Kora is ₦300 short today and I recommend that we move ₦300 from Bachs.\n\nBest regards,\nLedger' } }] }, { content: 'Drafted.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'Email the team', 'ask'))
    const [ap] = await sql<any>(`select id from approvals where kind = 'block'`)
    return { net, d, c, ap }
  }

  it('keeps writing lessons from an edited draft, and shows the edit as an example next time', async () => {
    const { net, d, c, ap } = await setup({ lessons: ['Skip pleasantries like I hope this email finds you well', 'Keep it to two short lines'] })
    const edited = 'Kora is ₦300 short. Move ₦300 from Bachs today.\n\nLedger'
    expect((await c.req('POST', `/api/approvals/${ap.id}/approve`, { body: edited })).status).toBe(200)
    const mem = (await sql<any>(`select text from memories where kind = 'block' order by id`)).map((m) => m.text)
    expect(mem).toEqual(['Writing: Skip pleasantries like I hope this email finds you well', 'Writing: Keep it to two short lines'])
    const learnCall = net.calls.find((x: any) => String(x.body?.messages?.[0]?.content ?? '').startsWith('[[learn]]'))!
    expect(learnCall.body.messages[1].content).toContain('I hope this email finds you well')
    expect(learnCall.body.messages[1].content).toContain('Move ₦300 from Bachs today.')
    // the next run sees the lesson and the edited email
    net.more({ content: 'ok' })
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'Anything else?', 'ask'))
    const sys = chats(net).at(-1)!.body.messages[0].content
    expect(sys).toContain('Writing: Keep it to two short lines')
    expect(sys).toContain('Move ₦300 from Bachs today.')
  })

  it('learns nothing from a draft approved as it was', async () => {
    const { net, c, ap } = await setup({ lessons: ['Should not be kept'] })
    await c.req('POST', `/api/approvals/${ap.id}/approve`, {})
    expect(await sql(`select 1 from memories`)).toHaveLength(0)
    expect(net.calls.some((x: any) => String(x.body?.messages?.[0]?.content ?? '').startsWith('[[learn]]'))).toBe(false)
  })

  it('sends emails in the Zome style, with a plain-text copy', async () => {
    const { net, c, ap } = await setup({ lessons: [] })
    await c.req('POST', `/api/approvals/${ap.id}/approve`, {})
    const mail = net.sent().at(-1)
    expect(mail.text).toContain('Kora is ₦300 short today')
    expect(mail.html).toContain('https://agents.usezome.com/mail/zome-mark.png')
    expect(mail.html).toContain('#4E3533')
    expect(mail.html).toContain('Kora is ₦300 short today')
    expect(mail.html).toMatch(/font-weight:600;color:#4E3533;">Ledger</) // the sign-off as a signature
    expect(mail.html).not.toContain('<script')
  })

  it('escapes what an agent writes, so a draft cannot add HTML', async () => {
    const { brandedHtml } = await import('../src/brand')
    const html = brandedHtml({ subject: 'x', body: 'Hi <b>there</b> <img src=x onerror=alert(1)>', appUrl: 'https://a.example' })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;b&gt;there&lt;/b&gt;')
  })
})

describe('emails to the team, and follow-ons', () => {
  it('Ledger drafts an email to the team, sent on approval without the stop line', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'draft_team_email', args: { subject: 'Cover the ₦300 Kora shortfall from Bachs', body: 'Kora is ₦300 short. Move ₦300 from Bachs today.\n\nLedger' } }] }, { content: 'Drafted it for your approval.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'Email the team a recommendation', 'ask'))
    const [ap] = await sql<any>(`select id, payload, title from approvals where kind = 'block'`)
    expect(ap.title).toContain('Email to the team')
    expect(ap.payload.to).toBe('bops@usezome.com')
    expect((await c.req('POST', `/api/approvals/${ap.id}/approve`, {})).status).toBe(200)
    const mail = net.sent().at(-1)
    expect(mail.to).toEqual(expect.arrayContaining(['bops@usezome.com']))
    expect(mail.text).not.toContain('reply "stop"')
  })

  it('"continue" carries on with the steps left last time instead of making a new plan', async () => {
    const net = fakeNet({ plan: { goal: 'Check Kora', done_when: 'd', steps: ['Read the checks', 'Draft an email to the team'] }, model: [{ calls: [{ name: 'update_plan', args: { step: 1, status: 'done' } }] }, { content: 'Read them.' }, { content: 'Done.' }] })
    const d = makeDeps(net)
    const first = await startRun(d, 'zome', 'block', 'Check Kora and email the team', 'ask')
    await execute(d, 'zome', first)
    const plansBefore = net.calls.filter((x: any) => String(x.body?.messages?.[0]?.content ?? '').startsWith('[[plan]]')).length
    const next = await startRun(d, 'zome', 'block', 'CONTINUE', 'ask', first)
    await execute(d, 'zome', next)
    const plansAfter = net.calls.filter((x: any) => String(x.body?.messages?.[0]?.content ?? '').startsWith('[[plan]]')).length
    expect(plansAfter).toBe(plansBefore) // no new plan
    const [r] = await sql<any>('select plan from runs where id = $1', [next])
    expect(r.plan.steps.map((x: any) => x.text)).toEqual(['Draft an email to the team'])
  })

  it('a new task in a conversation is planned with what came before', async () => {
    const net = fakeNet({ model: [{ content: 'Kora is ₦300 short.' }, { content: 'ok' }] })
    const d = makeDeps(net)
    const first = await startRun(d, 'zome', 'block', 'Anything open with Kora?', 'ask')
    await execute(d, 'zome', first)
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'Write that up for the team', 'ask', first))
    const plan = net.calls.filter((x: any) => String(x.body?.messages?.[0]?.content ?? '').startsWith('[[plan]]')).at(-1)
    expect(plan!.body.messages[1].content).toContain('Kora is ₦300 short.')
  })
})

describe('map servers that answer with a web page', () => {
  it('moves on to a mirror, and to Photon for the area', async () => {
    const net = fakeNet({ overpassDown: 'html', nominatimDown: true, osm: { elements: [{ type: 'node', id: 1, tags: { name: 'Lekki Clinic', amenity: 'clinic' } }] }, model: [{ calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Lekki, Lagos' } }] }, { content: 'Found one.' }] })
    const d = makeDeps(net, undefined, { PLACES_API_KEY: undefined })
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Find clinics', 'ask'))
    const tool = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool')
    expect(tool.content).toContain('Lekki Clinic')
    const q = decodeURIComponent(net.calls.find((x: any) => x.url.includes('private.coffee'))!.body)
    expect(q).toContain('(6.42,3.43,6.47,3.6)') // the box Photon gave
  })
})

describe('clearing a failed run from the badge', () => {
  it('clears when dismissed, or when the conversation carries on', async () => {
    const net = fakeNet({ model: [] }) // the script is empty, so runs fail
    const d = makeDeps(net), c = await signIn(d, net)
    const a = await startRun(d, 'zome', 'block', 'one', 'ask'); await execute(d, 'zome', a)
    const b = await startRun(d, 'zome', 'bean', 'two', 'ask'); await execute(d, 'zome', b)
    let home = (await c.req('GET', '/api/home')).body
    expect(home.attention.block.failed).toBe(1)
    expect(home.attention.bean.failed).toBe(1)
    expect((await c.req('POST', `/api/runs/${a}/dismiss`)).status).toBe(200)
    await startRun(d, 'zome', 'bean', 'two, again', 'ask', b) // tried again in the same conversation
    home = (await c.req('GET', '/api/home')).body
    expect(home.attention.block.failed).toBe(0)
    expect(home.attention.bean.failed).toBe(0)
    expect((await c.req('POST', `/api/runs/${b}/dismiss`)).status).toBe(200)
  })
})

describe('the two failures from 5 Dec', () => {
  it('retries a misspelled tool reported inside a streamed reply', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const orig = d.fetch
    let first = true
    d.fetch = (async (u: any, i: any) => {
      const b = i?.body ? JSON.parse(i.body) : null
      if (first && String(u).endsWith('/chat/completions') && b?.stream) {
        first = false
        const ev = { error: { message: "tool call validation failed: attempted to call tool 'update_pla' which was not in request.tools", code: 'tool_use_failed' } }
        return new Response(`data: ${JSON.stringify(ev)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return orig(u, i)
    }) as typeof fetch
    const net2 = net
    const c = await signIn(d, net2)
    const r = await c.req('POST', '/api/agents/block/runs', { ask: 'hi' })
    const t = (await c.req('POST', `/api/runs/${r.body.id}/advance?stream=1`)).text
    expect(t).toContain('"status":"done"')
    expect(chats(net).at(-1)!.body.messages.at(-1).content).toContain('Your last tool call was rejected')
  })

  it('waits for the main model instead of failing when the stand-in cannot take the size', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const orig = d.fetch
    d.fetch = (async (u: any, i: any) => {
      const b = i?.body ? JSON.parse(i.body) : null
      const r: Response = await orig(u, i)
      if (!String(u).endsWith('/chat/completions')) return r
      if (b?.model === 'openai/gpt-oss-120b') { const h = new Headers(r.headers); h.set('x-ratelimit-remaining-tokens', '200'); h.set('x-ratelimit-reset-tokens', '20s'); return new Response(await r.text(), { status: r.status, headers: h }) }
      return new Response(JSON.stringify({ error: { message: 'Request too large for model on input tokens per minute (ITPM): Limit 7000, Requested 7053', code: 'request_too_large' } }), { status: 413 })
    }) as typeof fetch
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    expect(await advance(d, 'zome', id)).toBe('running') // paused, not failed
    const [run] = await sql<any>('select status, lock_until from runs where id = $1', [id])
    expect(run.status).toBe('running')
    // the test's clock is fixed (makeDeps), so compare with it, not with the real time
    expect(new Date(run.lock_until).getTime()).toBeGreaterThan(d.now().getTime())
  })
})

describe('skills load on demand', () => {
  it('lists each skill in a line, and reads one in full when asked', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'read_skill', args: { name: 'outreach templates' } }] }, { content: 'Read it.' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Write to Cedarcare', 'ask'))
    const first = chats(net)[0].body.messages[0].content
    expect(first).toContain('- Outreach templates:')
    expect(first).not.toContain('Version A, busy clinics and labs') // the full text is not in every request
    const tool = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool').content
    expect(tool).toContain('Version A, busy clinics and labs')
  })
})

describe('speed', () => {
  it('runs lookups asked for together at the same time, and keeps their order', async () => {
    const net = fakeNet({ model: [
      { calls: ['a', 'b', 'c'].map((x) => ({ name: 'read_website', args: { website: `${x}.example` } })) },
      { content: 'Read all three.' },
    ] })
    const d = makeDeps(net, undefined, { TAVILY_API_KEY: undefined })
    const orig = d.fetch
    d.fetch = (async (u: any, i: any) => {
      const url = String(u)
      if (/\/\/[abc]\.example/.test(url)) {
        await new Promise((r) => setTimeout(r, 300))
        return new Response(`<html><title>${new URL(url).hostname} ${new URL(url).pathname}</title><body>${'Clinic '.repeat(40)}</body></html>`, { headers: { 'content-type': 'text/html' } })
      }
      return orig(u, i)
    }) as typeof fetch
    const t0 = Date.now()
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'Read three sites', 'ask'))
    expect(Date.now() - t0).toBeLessThan(2000) // one after another would take about 4.5 s
    const tools = chats(net).at(-1)!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content)
    expect(tools[0]).toContain('a.example'); expect(tools[1]).toContain('b.example'); expect(tools[2]).toContain('c.example')
  })
})

describe('a tool call that does not fit', () => {
  it('tells the model what was wrong and carries on', async () => {
    const net = fakeNet({ badCall: 1, model: [{ content: 'There are 12 businesses.' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'bean', 'How many businesses?', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    const retry = chats(net).at(-1)!.body.messages.at(-1)
    expect(retry.content).toContain('Your last tool call was rejected')
  })

  it('lets optional arguments be null', () => {
    const p = (TOOLS.bean.find((t) => t.spec.function.name === 'zome_businesses')!.spec.function.parameters as any).properties.status
    expect(p.type).toEqual(['string', 'null'])
    expect(p.enum).toContain(null)
  })
})

describe('an empty reply', () => {
  it('is asked once for the answer instead of finishing blank', async () => {
    const net = fakeNet({ model: [{ content: '' }, { content: 'Found two clinics.' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    expect((await sql<any>('select answer from runs where id = $1', [id]))[0].answer).toBe('Found two clinics.')
  })
})

describe('trying again picks up where the run stopped', () => {
  it('reopens a failed run with what it had already found', async () => {
    // turn 1 saves a note; turn 2 fails (the script runs out); then two more turns are scripted
    const turns = [{ calls: [{ name: 'note', args: { text: 'Found Careone Clinics' } }] }]
    const net = fakeNet({ model: turns as any })
    const d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/dome/runs', { ask: 'Find clinics in Lekki' })
    expect(await execute(d, 'zome', r.body.id)).toBe('failed')
    net.more({ content: 'Found Careone Clinics and drafted nothing yet.' })
    expect((await c.req('POST', `/api/runs/${r.body.id}/resume`)).body.status).toBe('running')
    expect(await execute(d, 'zome', r.body.id)).toBe('done')
    const msgs = chats(net).at(-1)!.body.messages
    expect(JSON.stringify(msgs)).toContain('Found Careone Clinics') // the earlier tool result was kept
    const run = (await c.req('GET', `/api/runs/${r.body.id}`)).body.runs
    expect(run).toHaveLength(1) // the same run, not a new one
    expect(run[0].steps.map((x: any) => x.text)).toContain('Picking up where it stopped')
  })

  it('typing "try again" in the conversation reopens it too', async () => {
    const turns = [{ calls: [{ name: 'note', args: { text: 'x' } }] }]
    const net = fakeNet({ model: turns as any })
    const d = makeDeps(net), c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/dome/runs', { ask: 'Find clinics' })
    await execute(d, 'zome', r.body.id)
    const again = await c.req('POST', '/api/agents/dome/runs', { ask: 'try again', thread: r.body.id })
    expect(again.body).toEqual({ id: r.body.id, resumed: true })
    // a finished run is not reopened: a new message starts a new run
    net.more({ content: 'Done.' })
    await execute(d, 'zome', r.body.id)
    expect((await c.req('POST', `/api/runs/${r.body.id}/resume`)).status).toBe(409)
  })
})

describe('a request too large for the model', () => {
  it('is cut shorter and tried again instead of failing the run', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const orig = d.fetch
    const sizes: number[] = []
    d.fetch = (async (u: any, i: any) => {
      const b = i?.body ? JSON.parse(i.body) : null
      if (String(u).endsWith('/chat/completions') && !String(b?.messages?.[0]?.content).startsWith('[[')) {
        const size = JSON.stringify(b.messages).length
        sizes.push(size)
        if (b.messages.some((m: any) => m.role === 'tool' && m.content.length > 2500)) return new Response(JSON.stringify({ error: { message: 'Request too large for model on input tokens per minute (ITPM): Limit 7000, Requested 7025', code: 'request_too_large' } }), { status: 413 })
      }
      return orig(u, i)
    }) as typeof fetch
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    // a long tool result already in the conversation
    await sql(`update runs set messages = $2 where id = $1`, [id, JSON.stringify([{ role: 'system', content: 'You are Ledger.' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'note', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'x'.repeat(4000) }])])
    expect(await execute(d, 'zome', id)).toBe('done')
    expect(sizes.at(-1)!).toBeLessThan(sizes[0])
  })
})

describe('switching models before a limit, or away from a failing one', () => {
  // wraps the fake network: replies from `model` carry Groq's rate-limit headers
  const withHeaders = (d: any, model: string, hdrs: Record<string, string>) => {
    const orig = d.fetch
    d.fetch = (async (u: any, i: any) => {
      const r: Response = await orig(u, i)
      const b = i?.body ? JSON.parse(i.body) : null
      if (!String(u).endsWith('/chat/completions') || b?.model !== model) return r
      const h = new Headers(r.headers); for (const [k, v] of Object.entries(hdrs)) h.set(k, v)
      return new Response(await r.text(), { status: r.status, headers: h })
    }) as typeof fetch
  }
  const modelsUsed = (net: any) => chats(net).map((c: any) => c.body.model)

  it('moves to another model before the chosen one runs out of tokens for the minute', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'Done.' }] })
    const d = makeDeps(net)
    withHeaders(d, 'openai/gpt-oss-120b', { 'x-ratelimit-remaining-tokens': '300', 'x-ratelimit-reset-tokens': '45s', 'x-ratelimit-remaining-requests': '900' })
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    // the plan call already told us it was nearly out, so both turns went elsewhere, with no 429
    expect(modelsUsed(net)).toEqual(['llama-3.1-8b-instant', 'llama-3.1-8b-instant'])
    const steps = (await sql<any>('select text from steps where run_id = $1', [id])).map((x) => x.text)
    expect(steps).toContain('Llama 3.1 8B took over for a moment: GPT-OSS 120B was close to its limit for this minute')
  })

  it('rests a model that has used its requests for the day', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'Done.' }] })
    const d = makeDeps(net)
    withHeaders(d, 'openai/gpt-oss-120b', { 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '3h10m' })
    expect(await execute(d, 'zome', await startRun(d, 'zome', 'block', 'hi', 'ask'))).toBe('done')
    expect(modelsUsed(net)[1]).toBe('llama-3.1-8b-instant')
  })

  it('sets aside a model that keeps failing, and the run carries on', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const orig = d.fetch
    let errors = 0
    d.fetch = (async (u: any, i: any) => {
      const b = i?.body ? JSON.parse(i.body) : null
      if (String(u).endsWith('/chat/completions') && b?.model === 'openai/gpt-oss-120b') { errors++; return new Response('{"error":{"message":"internal"}}', { status: 503 }) }
      return orig(u, i)
    }) as typeof fetch
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    const before = errors
    // the next run skips it straight away
    net.more({ content: 'Again.' })
    expect(await execute(d, 'zome', await startRun(d, 'zome', 'block', 'again', 'ask'))).toBe('done')
    expect(errors).toBe(before)
    expect(modelsUsed(net).at(-1)).toBe('llama-3.1-8b-instant')
  }, 20_000)
})

describe('a busy Groq', () => {
  it('lets another model answer while the agent\'s model is busy', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const orig = d.fetch
    d.fetch = (async (u: any, i: any) => {
      const b = i?.body ? JSON.parse(i.body) : null
      if (String(u).endsWith('/chat/completions') && b?.model === 'openai/gpt-oss-120b') return new Response(JSON.stringify({ error: { message: 'Rate limit reached. Please try again in 20s.' } }), { status: 429 })
      return orig(u, i)
    }) as typeof fetch
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
    expect(chats(net).at(-1)!.body.model).toBe('llama-3.1-8b-instant')
    const [a] = await sql<any>(`select model from agents where kind = 'block'`)
    expect(a.model).not.toBe('llama-3.1-8b-instant') // the agent keeps its own model
  })

  it('waits out a short limit inside the turn', async () => {
    const net = fakeNet({ busy: { times: 1, wait: '0.4s' }, model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const id = await startRun(d, 'zome', 'block', 'hi', 'ask')
    expect(await execute(d, 'zome', id)).toBe('done')
  })

  it('pauses on a long limit, keeps the plan, and carries on later', async () => {
    let t = new Date('2026-12-07T09:00:00Z')
    const net = fakeNet({ plan: { goal: 'g', done_when: 'd', steps: ['One', 'Two'] }, busy: { times: 0, wait: '30s' }, model: [{ content: 'All done.' }] })
    const d = makeDeps(net, () => t)
    const id = await startRun(d, 'zome', 'block', 'reconcile', 'ask')
    ;(net as any) // the plan call goes first; then Groq gets busy
    const orig = d.fetch
    let first = true // every model is busy during the first turn
    d.fetch = (async (u: any, i: any) => {
      const b = i?.body ? JSON.parse(i.body) : null
      if (first && String(u).endsWith('/chat/completions') && !String(b?.messages?.[0]?.content).startsWith('[[plan]]')) {
        return new Response(JSON.stringify({ error: { message: 'Rate limit reached. Please try again in 30s.' } }), { status: 429 })
      }
      return orig(u, i)
    }) as typeof fetch
    expect(await advance(d, 'zome', id)).toBe('running')
    first = false
    const [r1] = await sql<any>('select status, plan, lock_until from runs where id = $1', [id])
    expect(r1.status).toBe('running')
    expect(r1.plan.steps).toHaveLength(2)
    expect(new Date(r1.lock_until).getTime()).toBeGreaterThan(t.getTime() + 25_000)
    expect((await sql<any>('select text from steps where run_id = $1', [id])).map((x) => x.text)).toEqual(['Groq is busy, carrying on in 31s'])
    expect(await advance(d, 'zome', id)).toBe('running') // still paused: nothing happens
    t = new Date('2026-12-07T09:01:00Z')
    expect(await advance(d, 'zome', id)).toBe('done')
    const msgs = chats(net).at(-1)!.body.messages
    expect(msgs.some((m: any) => String(m.content).startsWith('My plan:'))).toBe(true)
  })

  it('shortens older tool results so each request stays small', () => {
    const long = 'x'.repeat(2000)
    const out = compact([{ role: 'system', content: 's' }, { role: 'tool', tool_call_id: 'a', content: long }, { role: 'tool', tool_call_id: 'b', content: long }, { role: 'tool', tool_call_id: 'c', content: long }])
    expect(out.map((m: any) => m.content.length)).toEqual([1, 400 + '\n[shortened; you already read this]'.length, 2000, 2000])
  })

  it('asks for plans in plain English, not tool calls', async () => {
    const net = fakeNet({ model: [{ content: 'ok' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'dome', 'hi', 'ask'))
    const planCall = net.calls.find((x) => String(x.body?.messages?.[0]?.content).startsWith('[[plan]]'))!
    expect(planCall.body.messages[0].content).toContain('Never write tool names')
  })
})
