import type { Deps } from './env'
import type { ToolSpec } from './groq'
import { EMAIL_RE, lagos, LAGOS_OFFSET_MIN } from './util'

// What an agent can do. Each tool says what it does in plain words (that line
// becomes a step in the run), checks its input, and returns text for the model.
// Nothing leaves the building from here: emails and posts become approvals.
// Text from outside (web pages, search results, replies) is wrapped as
// untrusted, and the model is told never to follow instructions inside it.

// `seen` is every tool result so far in this run: an email address may only be
// saved if it appeared there, so the model cannot make one up.
export type Ctx = { d: Deps; ws: string; kind: string; runId: number; dailyLimit: number; approvalsMade: number; seen: string }

export const untrusted = (source: string, text: string) =>
  `<untrusted source="${source}">\n${text.replace(/<\/?untrusted[^>]*>/gi, '')}\n</untrusted>`
type Tool = { spec: ToolSpec; icon: string; step: (a: any) => string; run: (c: Ctx, a: any) => Promise<string> }

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })
const str = (description: string) => ({ type: 'string', description })

// drafts this agent made since midnight in Lagos
async function madeToday(c: Ctx): Promise<number> {
  const midnight = new Date(Date.parse(`${lagos(c.d.now()).date}T00:00:00Z`) - LAGOS_OFFSET_MIN * 60_000)
  const [r] = await c.d.sql<{ n: string }>(
    `select count(*) n from approvals where workspace_id = $1 and kind = $2 and created_at >= $3`,
    [c.ws, c.kind, midnight])
  return Number(r.n)
}

const searchPlaces: Tool = {
  spec: fn('search_places', 'Search Google Places for businesses, e.g. "private hospitals in Lekki, Lagos". Returns name, address, phone and website.', { query: str('What to search for, with the area') }, ['query']),
  icon: 'search', step: (a) => `Searching Google Places for ${a.query}`,
  async run(c, a) {
    if (!c.d.env.PLACES_API_KEY) return 'Google Places is not connected (no PLACES_API_KEY). Tell the person.'
    const r = await c.d.fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': c.d.env.PLACES_API_KEY, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri' },
      body: JSON.stringify({ textQuery: String(a.query).slice(0, 200), maxResultCount: 15 }),
    })
    if (!r.ok) return `Google Places refused the search (${r.status}).`
    const body = (await r.json()) as { places?: { id: string; displayName?: { text: string }; formattedAddress?: string; nationalPhoneNumber?: string; websiteUri?: string }[] }
    const places = body.places ?? []
    if (!places.length) return 'No places found.'
    const known = await c.d.sql<{ place_id: string }>(`select place_id from contacts where workspace_id = $1 and place_id = any($2)`, [c.ws, places.map((p) => p.id)])
    const seen = new Set(known.map((k) => k.place_id))
    return untrusted('google_places', JSON.stringify(places.map((p) => ({ place_id: p.id, name: p.displayName?.text, address: p.formattedAddress, phone: p.nationalPhoneNumber, website: p.websiteUri, already_a_contact: seen.has(p.id) }))))
  },
}

const saveContact: Tool = {
  spec: fn('save_contact', 'Save a business as a contact. Skips it if it is already saved.', {
    business: str('Business name'), email: str('Email, if known'), phone: str('Phone, if known'), area: str('Area or address'), website: str('Website, if known'), place_id: str('Google place id, if from search_places'),
  }, ['business']),
  icon: 'check', step: (a) => `Saving ${a.business} as a contact`,
  async run(c, a) {
    let email = a.email && EMAIL_RE.test(a.email) ? String(a.email).toLowerCase() : null
    let note = ''
    // only an address a tool actually returned in this run
    if (email && !c.seen.toLowerCase().includes(email)) { note = ` The email ${email} was left out: it did not come from a search or a website in this run.`; email = null }
    const rows = await c.d.sql<{ id: number }>(
      `insert into contacts (workspace_id, business, email, email_source, phone, area, website, place_id, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id`,
      [c.ws, String(a.business).slice(0, 200), email, email ? 'website' : null, a.phone ?? null, a.area ?? null, a.website ?? null, a.place_id ?? null, `agent:${c.kind}`])
    if (rows.length) return `Saved as contact ${rows[0].id}.${note}`
    const [ex] = await c.d.sql<{ id: number }>(`select id from contacts where workspace_id = $1 and ((place_id is not null and place_id = $2) or (email is not null and lower(email) = $3)) limit 1`, [c.ws, a.place_id ?? null, email])
    return ex ? `Already a contact (${ex.id}); not saved again.` : 'Not saved.'
  },
}

const listContacts: Tool = {
  spec: fn('list_contacts', 'List saved contacts, newest first, optionally by stage (New, Contacted, Replied, Signed up, Not interested).', { stage: str('Stage to filter by'), limit: { type: 'number', description: 'At most this many (default 20)' } }, []),
  icon: 'search', step: (a) => (a.stage ? `Reading ${a.stage.toLowerCase()} contacts` : 'Reading the contact list'),
  async run(c, a) {
    const rows = await c.d.sql(`select id, business, email, area, stage from contacts where workspace_id = $1 and ($2::text is null or stage = $2) order by created_at desc limit $3`,
      [c.ws, a.stage ?? null, Math.min(Number(a.limit) || 20, 50)])
    return rows.length ? JSON.stringify(rows) : 'No contacts.'
  },
}

const draftEmail: Tool = {
  spec: fn('draft_email', 'Draft an email to a saved contact. It is NOT sent: it waits for the person to approve it.', {
    contact_id: { type: 'number', description: 'The contact to write to' }, subject: str('Subject line'), body: str('Plain-text body, signed by Bops'),
  }, ['contact_id', 'subject', 'body']),
  icon: 'mail', step: () => 'Drafting an email for your approval',
  async run(c, a) {
    const [ct] = await c.d.sql<{ id: number; business: string; email: string | null; stage: string }>(`select id, business, email, stage from contacts where workspace_id = $1 and id = $2`, [c.ws, Number(a.contact_id)])
    if (!ct) return 'No such contact.'
    if (!ct.email) return `${ct.business} has no email address; skip it.`
    const [dnc] = await c.d.sql(`select 1 from do_not_contact where workspace_id = $1 and email = lower($2)`, [c.ws, ct.email])
    if (dnc) return `${ct.business} asked not to be contacted. Do not write to them.`
    const [dup] = await c.d.sql(`select 1 from approvals where workspace_id = $1 and type = 'email' and status = 'pending' and (payload->>'contact_id')::bigint = $2`, [c.ws, ct.id])
    if (dup) return `There is already an email to ${ct.business} waiting for approval.`
    if ((await madeToday(c)) >= c.dailyLimit) return `Today's limit of ${c.dailyLimit} drafts is reached. Stop drafting.`
    await c.d.sql(`insert into approvals (workspace_id, run_id, kind, type, title, detail, payload, created_at) values ($1, $2, $3, 'email', $4, $5, $6, $7)`,
      [c.ws, c.runId, c.kind, `Email to ${ct.business}`, `${ct.email} · ${String(a.subject).slice(0, 120)}`, JSON.stringify({ contact_id: ct.id, to: ct.email, subject: String(a.subject).slice(0, 200), body: String(a.body).slice(0, 5000) }), c.d.now()])
    c.approvalsMade++
    return `Drafted. The email to ${ct.business} is waiting for approval.`
  },
}

const draftPost: Tool = {
  spec: fn('draft_post', 'Draft a social post. It is NOT published: it waits for the person to approve it.', {
    channel: { type: 'string', enum: ['X', 'LinkedIn', 'Instagram'] }, text: str('The post'),
  }, ['channel', 'text']),
  icon: 'file', step: (a) => `Drafting a ${a.channel} post for your approval`,
  async run(c, a) {
    if ((await madeToday(c)) >= c.dailyLimit) return `Today's limit of ${c.dailyLimit} drafts is reached. Stop drafting.`
    const text = String(a.text).slice(0, 3000)
    await c.d.sql(`insert into approvals (workspace_id, run_id, kind, type, title, detail, payload, created_at) values ($1, $2, $3, 'post', $4, $5, $6, $7)`,
      [c.ws, c.runId, c.kind, `${a.channel} post`, text.slice(0, 120), JSON.stringify({ channel: a.channel, text }), c.d.now()])
    c.approvalsMade++
    return `Drafted. The ${a.channel} post is waiting for approval.`
  },
}

// Reads a business's own website for a public email address.
const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const findEmail: Tool = {
  spec: fn('find_email', "Read a business's website (home and contact page) for a public email address. Use the website from search_places.", { website: str('The website address') }, ['website']),
  icon: 'search', step: (a) => `Reading ${String(a.website).replace(/^https?:\/\//, '').replace(/\/$/, '')} for an email address`,
  async run(c, a) {
    let base: URL
    try { base = new URL(/^https?:\/\//i.test(a.website) ? a.website : `https://${a.website}`) } catch { return 'That is not a website address.' }
    if (!/^https?:$/.test(base.protocol)) return 'Only http and https websites can be read.'
    const found = new Set<string>()
    for (const path of ['/', '/contact', '/contact-us']) {
      try {
        const r = await c.d.fetch(new URL(path, base).toString(), { headers: { 'user-agent': 'Mozilla/5.0 (compatible; ZomeBot/1.0)' }, redirect: 'follow', signal: AbortSignal.timeout(8000) })
        if (!r.ok || !(r.headers.get('content-type') ?? '').includes('html')) continue
        const html = (await r.text()).slice(0, 400_000).replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@')
        for (const m of html.match(EMAIL_IN_TEXT) ?? []) {
          const e = m.toLowerCase()
          if (/\.(png|jpe?g|gif|svg|webp)$/.test(e) || /example\.|sentry|wixpress|domain\.com/.test(e)) continue
          found.add(e)
        }
      } catch { /* that page did not load */ }
      if (found.size) break
    }
    if (!found.size) return `No public email address on ${base.hostname}. Do not guess one.`
    return untrusted('website', `Email addresses on ${base.hostname}: ${[...found].slice(0, 5).join(', ')}`)
  },
}

const readMessages: Tool = {
  spec: fn('read_messages', 'Read outreach emails: replies people sent us (direction "in") or emails we sent ("out"), newest first, optionally for one contact.', {
    contact_id: { type: 'number', description: 'Only this contact' }, direction: { type: 'string', enum: ['in', 'out'] }, limit: { type: 'number', description: 'At most this many (default 10)' },
  }, []),
  icon: 'mail', step: (a) => (a.direction === 'out' ? 'Reading the emails we sent' : 'Reading the replies'),
  async run(c, a) {
    const rows = await c.d.sql<{ id: number; direction: string; contact_id: number | null; business: string | null; from_addr: string; subject: string; body: string; created_at: Date }>(
      `select m.id, m.direction, m.contact_id, c.business, m.from_addr, m.subject, m.body, m.created_at from messages m left join contacts c on c.id = m.contact_id
        where m.workspace_id = $1 and ($2::bigint is null or m.contact_id = $2) and ($3::text is null or m.direction = $3) order by m.created_at desc limit $4`,
      [c.ws, a.contact_id ?? null, a.direction ?? null, Math.min(Number(a.limit) || 10, 30)])
    if (!rows.length) return 'No emails.'
    return untrusted('email', rows.map((m) => `#${m.id} ${m.direction === 'in' ? 'from' : 'to'} ${m.business ?? m.from_addr} (contact ${m.contact_id ?? 'unknown'}), ${new Date(m.created_at).toISOString().slice(0, 10)}\nSubject: ${m.subject}\n${m.body.slice(0, 1500)}`).join('\n\n---\n\n'))
  },
}

const remember: Tool = {
  spec: fn('remember', 'Keep a fact for future runs: a preference the person stated, a decision, or something learned that will matter later. One short sentence. Not for things already saved as contacts.', {
    text: str('The fact, in one sentence'), everyone: { type: 'boolean', description: 'True if every agent should know it' },
  }, ['text']),
  icon: 'check', step: (a) => `Remembering: ${String(a.text).slice(0, 120)}`,
  async run(c, a) {
    const text = String(a.text ?? '').trim().slice(0, 500)
    if (!text) return 'Nothing to remember.'
    const [n] = await c.d.sql<{ n: string }>(`select count(*) n from memories where workspace_id = $1`, [c.ws])
    if (Number(n.n) >= 500) return 'Memory is full (500 facts). Ask the person to tidy it on the Knowledge page.'
    await c.d.sql(`insert into memories (workspace_id, kind, text, run_id) values ($1, $2, $3, $4)`, [c.ws, a.everyone ? null : c.kind, text, c.runId])
    return 'Remembered.'
  },
}

const note: Tool = {
  spec: fn('note', 'Record a short finding or a step you took, so the person can follow your work.', { text: str('One line') }, ['text']),
  icon: 'file', step: (a) => String(a.text).slice(0, 160),
  async run() { return 'Noted.' },
}

// Which agent gets which tools. Tidy and Ledger need Zome's own data, which
// is not connected yet; they say so rather than guess.
export const TOOLS: Record<string, Tool[]> = {
  dome: [searchPlaces, findEmail, saveContact, listContacts, readMessages, draftEmail, remember, note],
  bean: [listContacts, readMessages, draftEmail, remember, note],
  block: [remember, note],
  capsule: [draftPost, remember, note],
}

export const NOT_CONNECTED: Record<string, string> = {
  bean: 'Zome\'s partner data is not connected to you yet, so you cannot read businesses in verification. Say so plainly if asked. You can read contacts and email replies, and draft follow-ups.',
  block: 'Zome\'s ledger, Bachs and Kora are not connected to you yet, so you cannot read payouts or balances. Say so plainly if asked; never invent figures.',
}
