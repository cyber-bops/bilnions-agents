import type { Deps } from './env'
import type { ToolSpec } from './groq'
import { EMAIL_RE, lagos, LAGOS_OFFSET_MIN } from './util'

// What an agent can do. Each tool says what it does in plain words (that line
// becomes a step in the run), checks its input, and returns text for the model.
// Nothing leaves the building from here: emails and posts become approvals.

export type Ctx = { d: Deps; ws: string; kind: string; runId: number; dailyLimit: number; approvalsMade: number }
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
    return JSON.stringify(places.map((p) => ({ place_id: p.id, name: p.displayName?.text, address: p.formattedAddress, phone: p.nationalPhoneNumber, website: p.websiteUri, already_a_contact: seen.has(p.id) })))
  },
}

const saveContact: Tool = {
  spec: fn('save_contact', 'Save a business as a contact. Skips it if it is already saved.', {
    business: str('Business name'), email: str('Email, if known'), phone: str('Phone, if known'), area: str('Area or address'), website: str('Website, if known'), place_id: str('Google place id, if from search_places'),
  }, ['business']),
  icon: 'check', step: (a) => `Saving ${a.business} as a contact`,
  async run(c, a) {
    const email = a.email && EMAIL_RE.test(a.email) ? String(a.email).toLowerCase() : null
    const rows = await c.d.sql<{ id: number }>(
      `insert into contacts (workspace_id, business, email, phone, area, website, place_id, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing returning id`,
      [c.ws, String(a.business).slice(0, 200), email, a.phone ?? null, a.area ?? null, a.website ?? null, a.place_id ?? null, `agent:${c.kind}`])
    if (rows.length) return `Saved as contact ${rows[0].id}.`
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

const note: Tool = {
  spec: fn('note', 'Record a short finding or a step you took, so the person can follow your work.', { text: str('One line') }, ['text']),
  icon: 'file', step: (a) => String(a.text).slice(0, 160),
  async run() { return 'Noted.' },
}

// Which agent gets which tools. Tidy and Ledger need Zome's own data, which
// is not connected yet; they say so rather than guess.
export const TOOLS: Record<string, Tool[]> = {
  dome: [searchPlaces, saveContact, listContacts, draftEmail, note],
  bean: [listContacts, note],
  block: [note],
  capsule: [draftPost, note],
}

export const NOT_CONNECTED: Record<string, string> = {
  bean: 'Zome\'s partner data is not connected to you yet, so you cannot read businesses in verification. Say so plainly if asked.',
  block: 'Zome\'s ledger, Bachs and Kora are not connected to you yet, so you cannot read payouts or balances. Say so plainly if asked; never invent figures.',
}
