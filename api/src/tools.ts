import * as decisions from './decisions'
import { writeMemory } from './agent-memory'
import type { Deps } from './env'
import { Cancelled, isActive } from './cancel'
import { MEETING_STATUS, parseLagos, fmtLagos, lagosMidnight, meetingsBetween, meetingLine } from './meetings'
import type { ToolSpec } from './groq'
import { EMAIL_RE, lagos, LAGOS_OFFSET_MIN } from './util'
import {
  normaliseName, normaliseEmail, normaliseDomain, normalisePhone, phoneSyntax,
  emailVerification, websiteReachable,
} from './verification'
import * as zome from './zome'
import * as discovery from './discovery'
import { looksLikeBusinessName, emailsIn, phonesIn } from './web-discovery'
import { listWorkflows, manifest, readFile, describeWorkflow } from './icm'
import { recordEvent } from './events'
import { safeFetch, checkUrl } from './safe-fetch'

// What an agent can do. Each tool says what it does in plain words (that line
// becomes a step in the run), checks its input, and returns text for the model.
// Nothing leaves the building from here: emails and posts become approvals.
// Text from outside (web pages, search results, replies) is wrapped as
// untrusted, and the model is told never to follow instructions inside it.

// `seen` is every tool result so far in this run: an email address may only be
// saved if it appeared there, so the model cannot make one up.
// A step built from a workflow stage carries the tools that complete it, and
// text a result must contain to count as done; the runner ticks it off.
export type PlanStep = { text: string; status: 'todo' | 'doing' | 'done' | 'skipped'; note?: string; stage?: string; tools?: string[]; done_when?: string }
export type Plan = { goal: string; done_when: string; steps: PlanStep[] }
export type Ctx = {
  d: Deps; ws: string; kind: string; runId: number; dailyLimit: number; approvalsMade: number; seen: string; ask?: string; plan?: Plan | null
  // the current attempt, so a tool write can be fenced to the turn that owns it
  attempt: number; turn: number; toolCallsUsed: () => number
  // aborts when the run is stopped or superseded; tools that can, stop waiting
  signal?: AbortSignal
  // a progress line the person sees at once, while a long tool works
  say?: (icon: string, text: string) => Promise<unknown>
}

// Every approval a tool creates goes through here. It is one statement gated on
// the run still being active for this turn, so a stop (or a newer Worker) that
// lands at any moment cannot be overtaken by a draft. An empty result means
// either "already drafted" (idempotency key) or "cancelled"; the two are told apart.
async function insertApproval(c: Ctx, type: string, title: string, detail: string, payloadJson: string, key: string): Promise<{ id: number }[]> {
  const rows = await c.d.sql<{ id: number }>(
    `insert into approvals (workspace_id, run_id, kind, type, title, detail, payload, created_at, idempotency_key)
     select $1::text, $2::bigint, $3::text, $4::text, $5::text, $6::text, $7::jsonb, $8::timestamptz, $9::text
      where exists (select 1 from runs where workspace_id = $1::text and id = $2::bigint and attempt = $10::int and status = 'running')
     on conflict (workspace_id, idempotency_key) where idempotency_key is not null do nothing
     returning id`,
    [c.ws, c.runId, c.kind, type, title, detail, payloadJson, c.d.now(), key, c.attempt])
  if (!rows.length && !(await isActive(c.d, c.ws, c.runId, c.attempt))) throw new Cancelled()
  return rows
}

export const untrusted = (source: string, text: string) =>
  `<untrusted source="${source}">\n${text.replace(/<\/?untrusted[^>]*>/gi, '')}\n</untrusted>`
// `parallel`: only reads, so several calls in one turn can run at the same time
type Tool = { spec: ToolSpec; icon: string; step: (a: any) => string; run: (c: Ctx, a: any) => Promise<string>; parallel?: true }

// Optional arguments also accept null: models often send null for "not given",
// and Groq rejects the whole call when the schema does not allow it.
const nullable = (p: any) => ({ ...p, type: [p.type, 'null'], ...(p.enum && { enum: [...p.enum, null] }) })
const fn = (name: string, description: string, properties: Record<string, any>, required: string[]): ToolSpec =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([k, p]) => [k, required.includes(k) || !p.type ? p : nullable(p)])), required } } })
const str = (description: string) => ({ type: 'string', description })

// drafts this agent made since midnight in Lagos
async function madeToday(c: Ctx): Promise<number> {
  const midnight = new Date(Date.parse(`${lagos(c.d.now()).date}T00:00:00Z`) - LAGOS_OFFSET_MIN * 60_000)
  const [r] = await c.d.sql<{ n: string }>(
    `select count(*) n from approvals where workspace_id = $1 and kind = $2 and created_at >= $3`,
    [c.ws, c.kind, midnight])
  return Number(r.n)
}

// Finding businesses. OpenStreetMap by default (free, no key); Google Places
// instead when a PLACES_API_KEY is set. OpenStreetMap data is © OpenStreetMap
// contributors (ODbL).
//
// search_places is the quick, interactive lookup: it answers in one tool call
// and persists nothing. start_discovery is the durable, resumable job. They
// stay separate tools because their jobs differ (a model-facing preview versus
// a saved plan), but they share one implementation underneath: the area lookup
// (resolveAreaBox), the Overpass request and tag normalisation (overpassSearch),
// the definition of a duplicate (dedupeFound / sameBusiness), the saved-contact
// check (knownContacts) and the provider error handling. Fixing coverage or
// deduplication in discovery.ts therefore fixes both.
const KINDS: Record<string, discovery.HealthCategory[]> = {
  clinic: ['clinic'], hospital: ['hospital'], pharmacy: ['pharmacy'], dentist: ['dentist'], laboratory: ['laboratory'],
  any: [...discovery.HEALTH_CATEGORIES],
}
// The most results one search_places call returns. More are reported, not hidden.
export const SEARCH_PLACES_LIMIT = 50
type Found = { place_id: string; name: string; address?: string; phone?: string; website?: string; email?: string }
type Listing = { found: discovery.Found[]; notes: string[] }

async function osmSearch(c: Ctx, what: string, area: string): Promise<Listing | string> {
  const resolved = await discovery.resolveAreaBox(c.d, area, { fallbackOnUnknown: false })
  if ('error' in resolved) return resolved.unknown ? resolved.error : 'The OpenStreetMap area lookup is not answering right now. Say so plainly and try again later.'
  const r = await discovery.overpassSearch(c.d, KINDS[what] ?? KINDS.any, resolved.box)
  if ('error' in r) return 'The OpenStreetMap search servers are not answering properly right now. Say so plainly and try again later, or search the web if you can.'
  const notes: string[] = []
  if (r.truncated) notes.push(`OpenStreetMap returned its maximum of ${discovery.OVERPASS_LIMIT} places for this area, so more may exist. start_discovery divides dense areas and covers them.`)
  return { found: r.found, notes }
}

// Enough Overture listings to answer without asking a slower source
const OVERTURE_ENOUGH = 5
async function overtureSearch(c: Ctx, what: string, area: string): Promise<Listing | string> {
  const resolved = await discovery.resolveAreaBox(c.d, area, { fallbackOnUnknown: false })
  if ('error' in resolved) return resolved.error
  const r = await discovery.placesSearch(c.d, KINDS[what] ?? KINDS.any, resolved.box, { limit: 200 })
  if ('error' in r) return r.error
  const release = await discovery.placesRelease(c.d)
  const notes = [`From Overture Maps listings${release ? ` (release ${release})` : ''}: public data, so check a number before relying on it.`]
  if (r.truncated) notes.push('There are more listings than shown here. start_discovery saves them all.')
  return { found: r.found, notes }
}

async function googleSearch(c: Ctx, what: string, area: string): Promise<Listing | string> {
  const r = await c.d.fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': c.d.env.PLACES_API_KEY!, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri' },
    body: JSON.stringify({ textQuery: `${what === 'any' ? 'private hospitals and clinics' : what} in ${area}`.slice(0, 200), maxResultCount: 15 }),
  })
  if (!r.ok) return `Google Places refused the search (${r.status}).`
  const body = (await r.json()) as { places?: { id: string; displayName?: { text: string }; formattedAddress?: string; nationalPhoneNumber?: string; websiteUri?: string }[] }
  const found = (body.places ?? []).map((p): discovery.Found => ({ source_ref: p.id, name: p.displayName?.text ?? '', address: p.formattedAddress, phone: p.nationalPhoneNumber, website: p.websiteUri, raw: { id: p.id } }))
  return { found, notes: [] }
}

const searchPlaces: Tool = {
  parallel: true,
  spec: fn('search_places', 'Quick look at health businesses in an area (Overture Maps listings first, then the map). Returns name, address, phone, website and an email when the listing has one. Saves nothing: to save and work a whole area, use start_discovery.', {
    what: { type: 'string', enum: ['clinic', 'hospital', 'pharmacy', 'dentist', 'laboratory', 'any'], description: 'What kind of business' },
    area: str('District and city, e.g. "Lekki, Lagos"'),
  }, ['what', 'area']),
  icon: 'search',
  step: (a) => `Searching for ${a.what === 'any' || !a.what ? 'health businesses' : `${a.what === 'pharmacy' ? 'pharmacies' : a.what + 's'}`} in ${a.area ?? a.query ?? 'the area'}`,
  async run(c, a) {
    const area = String(a.area ?? a.query ?? '').slice(0, 120)
    if (!area) return 'Say which area to search, like "Lekki, Lagos".'
    const what = String(a.what ?? 'any')
    // Overture first: a local table, instant, with phones for most listings
    const ov = await overtureSearch(c, what, area)
    const useOverture = typeof ov !== 'string' && ov.found.length >= OVERTURE_ENOUGH
    const src = useOverture ? 'overture maps' : c.d.env.PLACES_API_KEY ? 'google_places' : 'openstreetmap'
    let listing = useOverture ? (ov as Listing) : src === 'google_places' ? await googleSearch(c, what, area) : await osmSearch(c, what, area)
    if (typeof listing === 'string') {
      // the other source failed, but Overture had a few: better than nothing
      if (typeof ov !== 'string' && ov.found.length) listing = ov
      else return listing
    }
    // one definition of a duplicate: the same place, phone, website or email, or the same name close by.
    // Two different businesses that share a name are both kept.
    const { unique, duplicates } = discovery.dedupeFound(listing.found.filter((f) => f.name))
    const shown = unique.slice(0, SEARCH_PLACES_LIMIT)
    if (!shown.length) return `Nothing found in ${area}. ${src !== 'google_places' ? 'OpenStreetMap may not list businesses there; try a nearby district or a wider area.' : ''}`
    const notes = [...listing.notes]
    if (unique.length > shown.length) notes.push(`Showing ${shown.length} of ${unique.length} distinct businesses. start_discovery saves and ranks them all.`)
    if (duplicates) notes.push(`${duplicates} duplicate listing${duplicates === 1 ? '' : 's'} of the same business were merged.`)
    const known = await discovery.knownContacts(c.d, c.ws, shown)
    const out: (Found & { already_a_contact: boolean })[] = shown.map((p, i) => ({
      place_id: p.source_ref, name: p.name, address: p.address, phone: p.phone, website: p.website, email: p.email, already_a_contact: known.has(i),
    }))
    // notes come first: older tool results are shortened from the end, and a cap or truncation notice must survive that
    return (notes.length ? `Note: ${notes.join(' ')}\n` : '') + untrusted(src, JSON.stringify(out))
  },
}

// Where a value came from. A value is supported only if it appears INSIDE a
// tool result of this run (an <untrusted> block) or in something the person
// wrote. Nearness to a block is not provenance. A value the model produced from
// nowhere has no support, and the caller leaves it out.
const SOURCE_MAP: Record<string, string> = {
  'overture maps': 'overture', overture: 'overture', openstreetmap: 'osm', google_places: 'google', google: 'google', 'web search': 'tavily',
  tavily: 'tavily', website: 'website', 'social pages': 'social', social: 'social', email: 'email',
}
const SOURCE_RANK = ['website', 'overture', 'osm', 'google', 'tavily', 'social', 'email']
function methodFor(source: string): string {
  return source === 'website' ? 'page_extract' : source === 'tavily' || source === 'social' ? 'search_snippet' : source === 'user' ? 'user_provided' : 'listing'
}
export type Support = { source: string; method: string }
export function supportFor(seen: string, ask: string | undefined, field: 'email' | 'phone' | 'website', value: string | null | undefined): Support | null {
  const v = String(value ?? '').trim()
  if (!v) return null
  const hits = (text: string): boolean => {
    const t = text.toLowerCase()
    if (field === 'email') return t.includes(v.toLowerCase())
    if (field === 'website') {
      const dom = normaliseDomain(v)
      return t.includes(v.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')) || (!!dom && t.includes(dom))
    }
    const n = normalisePhone(v)
    if (!n) return false
    const digits = n.startsWith('+') ? n.slice(1) : n.replace(/^0/, '')
    return digits.length >= 7 && text.replace(/\D/g, '').includes(digits)
  }
  const found: string[] = []
  for (const m of seen.matchAll(/<untrusted source="([^"]+)">([\s\S]*?)<\/untrusted>/g)) {
    if (hits(m[2])) found.push(SOURCE_MAP[m[1]] ?? 'manual')
  }
  const real = found.filter((x) => x !== 'manual')
  if (real.length) {
    const best = [...real].sort((x, y) => SOURCE_RANK.indexOf(x) - SOURCE_RANK.indexOf(y))[0]
    return { source: best, method: methodFor(best) }
  }
  if (ask && hits(ask)) return { source: 'manual', method: 'user_provided' }
  return null
}
// For fields that are recorded but not gated (the name, the address): what is
// known, or an honest "model_inference" with low confidence. Never "verified".
function sourceForValue(seen: string, value: string | null | undefined): { source: string; method: string } {
  const v = String(value ?? '').trim()
  if (!v) return { source: 'manual', method: 'model_inference' }
  for (const m of seen.matchAll(/<untrusted source="([^"]+)">([\s\S]*?)<\/untrusted>/g)) {
    if (m[2].toLowerCase().includes(v.toLowerCase())) {
      const source = SOURCE_MAP[m[1]] ?? 'manual'
      if (source !== 'manual') return { source, method: methodFor(source) }
    }
  }
  return { source: 'manual', method: 'model_inference' }
}

async function recordEvidence(c: Ctx, contactId: number, values: { field: string; value: string | null | undefined }[]): Promise<void> {
  for (const { field, value } of values) {
    const v = String(value ?? '').trim()
    if (!v) continue
    const gated = field === 'email' || field === 'phone' || field === 'website'
    const from = gated ? supportFor(c.seen, c.ask, field, v) ?? { source: 'manual', method: 'model_inference' } : sourceForValue(c.seen, v)
    await c.d.sql(
      `insert into contact_evidence (workspace_id, contact_id, field, value, source, method, confidence, verified)
       values ($1, $2, $3, $4, $5, $6, $7, false)`,
      [c.ws, contactId, field, v.slice(0, 500), from.source, from.method, from.source === 'manual' ? 0.35 : 0.65])
  }
}

const saveContact: Tool = {
  spec: fn('save_contact', 'Save a business as a contact. Skips it if it is already saved.', {
    business: str('Business name'), email: str('Email, if known'), phone: str('Phone, if known'), area: str('Area or address'), website: str('Website, if known'), place_id: str('Google place id, if from search_places'),
  }, ['business']),
  icon: 'check', step: (a) => `Saving ${a.business} as a contact`,
  async run(c, a) {
    if (!looksLikeBusinessName(String(a.business ?? ''))) return `Not saved: "${String(a.business ?? '').slice(0, 80)}" is not the name of one business (a page title, a list, a regulator or only generic words). Save the business by its own name.`
    let note = ''
    let email = a.email ? normaliseEmail(a.email) : null
    // only an address a tool actually returned in this run
    if (a.email && !email) { note += ` The email ${String(a.email).slice(0, 80)} was left out: it is not a valid address.`; }
    else if (email && !supportFor(c.seen, c.ask, 'email', email)) { note += ` The email ${email} was left out: it did not come from a search or a website in this run.`; email = null }
    let phone = a.phone ? String(a.phone).trim().slice(0, 80) : null
    if (phone && !phoneSyntax(phone)) { note += ` The phone ${phone.slice(0, 40)} was left out: it is not a valid number.`; phone = null }
    else if (phone && !supportFor(c.seen, c.ask, 'phone', phone)) { note += ` The phone ${phone.slice(0, 40)} was left out: it did not come from a listing, search or website in this run.`; phone = null }
    let website = a.website ? String(a.website).trim().slice(0, 300) : null
    if (website && !supportFor(c.seen, c.ask, 'website', website)) { note += ` The website ${website.slice(0, 80)} was left out: it did not come from a listing, search or website in this run.`; website = null }
    const normalName = normaliseName(a.business)
    const normalDomain = normaliseDomain(website)
    const normalPhone = normalisePhone(phone)
    const emailStatus = email ? 'syntax_valid' : (a.email ? 'invalid' : 'unknown')
    const phoneStatus = phone ? 'syntax_valid' : (a.phone ? 'unknown' : 'unknown')
    const websiteStatus = website ? 'found' : 'unknown'
    const emailSource = email ? (supportFor(c.seen, c.ask, 'email', email)?.source ?? null) : null
    const [job] = await c.d.sql<{ id: number }>(`select id from discovery_jobs where workspace_id = $1 and run_id = $2 order by id desc limit 1`, [c.ws, c.runId])
    const jobId = job ? Number(job.id) : null

    // the same business already saved: by place, email, or name (capitals, spaces and punctuation ignored)
    const key = String(a.business).toLowerCase().replace(/[^a-z0-9]+/g, '')
    const [ex] = await c.d.sql<{ id: number; email: string | null; phone: string | null; area: string | null; website: string | null }>(
      `select id, email, phone, area, website from contacts where workspace_id = $1
         and ((place_id is not null and place_id = $2) or (email is not null and lower(email) = $3) or regexp_replace(lower(business), '[^a-z0-9]+', '', 'g') = $4)
       order by (email is not null) desc, id limit 1`, [c.ws, a.place_id ?? null, email, key])
    if (ex) {
      // fill in what it was missing, never overwrite what it has
      const filled: string[] = []
      const set = (col: string, have: string | null, v: unknown) => { if (!have && v) filled.push(col); return !have && v ? String(v).slice(0, 300) : have }
      const nextEmail = ex.email ?? email
      if (!ex.email && email) {
        const [taken] = await c.d.sql(`select 1 from contacts where workspace_id = $1 and lower(email) = $2 and id <> $3`, [c.ws, email, ex.id])
        if (taken) return `Already a contact (${ex.id}); ${email} belongs to another contact, so nothing was changed.`
      }
      const phoneNext = set('phone', ex.phone, phone), area = set('area', ex.area, a.area), websiteNext = set('website', ex.website, website)
      if (!ex.email && email) filled.unshift('email')
      if (!filled.length) return `Already a contact (${ex.id}); not saved again.${note}`
      await c.d.sql(
        `update contacts set email = $3, email_source = case when email is null and $3::text is not null then $13 else email_source end,
                phone = $4, area = $5, website = $6,
                normalised_name = coalesce(normalised_name, $7), normalised_domain = coalesce(normalised_domain, $8),
                normalised_phone = coalesce(normalised_phone, $9),
                email_status = case when email is null and $3::text is not null then $10 else email_status end,
                phone_status = case when phone is null and $4::text is not null then $11 else phone_status end,
                website_status = case when website is null and $6::text is not null then $12 else website_status end
          where workspace_id = $1 and id = $2`,
        [c.ws, ex.id, nextEmail, phoneNext, area, websiteNext, normalName, normalDomain, normalPhone, emailStatus, phoneStatus, websiteStatus, emailSource])
      await recordEvidence(c, ex.id, [
        { field: 'business', value: a.business }, { field: 'email', value: ex.email ? null : email },
        { field: 'phone', value: ex.phone ? null : phone }, { field: 'website', value: ex.website ? null : website },
        { field: 'address', value: a.area },
      ])
      return `Already a contact (${ex.id}); added its ${filled.join(', ')}.${note}`
    }
    const rows = await c.d.sql<{ id: number }>(
      `insert into contacts (workspace_id, business, email, email_source, phone, area, website, place_id, source,
                             normalised_name, normalised_domain, normalised_phone, email_status, phone_status, website_status, discovery_job_id)
       select $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text,
              $10::text, $11::text, $12::text, $13::text, $14::text, $15::text, $16::bigint
        where exists (select 1 from runs where workspace_id = $1::text and id = $17::bigint and attempt = $18::int and status = 'running')
       on conflict do nothing returning id`,
      [c.ws, String(a.business).slice(0, 200), email, emailSource, phone, a.area ?? null, website, a.place_id ?? null, `agent:${c.kind}`,
        normalName, normalDomain, normalPhone, emailStatus, phoneStatus, websiteStatus, jobId, c.runId, c.attempt])
    if (!rows.length && !(await isActive(c.d, c.ws, c.runId, c.attempt))) throw new Cancelled()
    if (!rows.length) return 'Not saved: it clashes with an existing contact.'
    const id = Number(rows[0].id)
    await recordEvidence(c, id, [
      { field: 'business', value: a.business }, { field: 'email', value: email }, { field: 'phone', value: phone },
      { field: 'website', value: website }, { field: 'address', value: a.area },
    ])
    return `Saved as contact ${id}.${note}`
  },
}

// Deterministic verification of a saved contact. It can establish syntax and,
// with DNS, that the email domain accepts mail. It cannot establish that a
// mailbox exists, so it never sets `verified`.
const verifyContact: Tool = {
  spec: fn('verify_contact', 'Check a saved contact deterministically: email syntax, email domain (MX), phone format and website reachability. It never claims a mailbox is verified.', {
    contact_id: { type: 'number', description: 'The contact to check' },
  }, ['contact_id']),
  icon: 'check', step: (a) => `Verifying contact #${a.contact_id}`,
  async run(c, a) {
    const [ct] = await c.d.sql<{ id: number; email: string | null; phone: string | null; website: string | null; email_status: string | null; phone_status: string | null; website_status: string | null }>(
      `select id, email, phone, website, email_status, phone_status, website_status from contacts where workspace_id = $1 and id = $2`, [c.ws, Number(a.contact_id)])
    if (!ct) return 'No such contact.'
    const email = await emailVerification(c.d, ct.email)
    const phoneStatus = ct.phone ? (phoneSyntax(ct.phone) ? 'syntax_valid' : 'unknown') : 'unknown'
    const web = await websiteReachable(c.d, ct.website)
    const websiteStatus = web === true ? 'reachable' : ct.website ? 'found' : 'unknown'
    const verifiedAt = email.status === 'verified' ? c.d.now() : null
    await c.d.sql(
      `update contacts set email_status = $3, phone_status = $4, website_status = $5,
              email_verified_at = coalesce($6, email_verified_at), last_verified_at = $7
        where workspace_id = $1 and id = $2`,
      [c.ws, ct.id, email.status, phoneStatus, websiteStatus, verifiedAt, c.d.now()])
    if (email.status === 'domain_verified' && ct.email) {
      await c.d.sql(
        `insert into contact_evidence (workspace_id, contact_id, field, value, source, method, confidence, verified, verified_at)
         values ($1, $2, 'email', $3, 'dns', 'mx_lookup', 0.8, false, $4)`,
        [c.ws, ct.id, ct.email, c.d.now()])
    }
    return `Contact #${ct.id}: email ${email.status}; phone ${phoneStatus}; website ${websiteStatus}.${email.status === 'domain_verified' ? ' The domain accepts mail; the mailbox itself is not confirmed.' : ''}`
  },
}

const listContacts: Tool = {
  parallel: true,
  spec: fn('list_contacts', 'List saved contacts with their email and phone: the most recent ones, in the order they were added. Filter by pipeline stage, area, or what is missing. To fill in missing details, call fill_missing_details instead of searching one by one.', {
    stage: str('Stage: Sourced, Contacted, Conversation, Signed up, Verified, First payment, Active, Treasury or Not interested'),
    area: str('Only contacts whose area or name contains this, e.g. "Surulere"'),
    missing: { type: 'string', enum: ['email', 'phone', 'any'], description: 'Only contacts missing an email, a phone, or either' },
    limit: { type: 'number', description: 'At most this many (default 30, at most 100)' },
  }, []),
  icon: 'search', step: (a) => (a.missing ? `Finding contacts with no ${a.missing === 'any' ? 'email or phone' : a.missing}` : a.stage ? `Reading ${a.stage.toLowerCase()} contacts` : 'Reading the contact list'),
  async run(c, a) {
    const limit = Math.min(Math.max(Number(a.limit) || 30, 1), 100)
    const missing = ['email', 'phone', 'any'].includes(a.missing) ? a.missing : null
    const where = `workspace_id = $1 and ($2::text is null or stage = $2) and ($3::text is null or area ilike $3 or business ilike $3)
      and ($4::text is null or ($4 = 'email' and email is null) or ($4 = 'phone' and phone is null) or ($4 = 'any' and (email is null or phone is null)))`
    const args = [c.ws, a.stage ?? null, a.area ? `%${String(a.area).replace(/[%_]/g, '').slice(0, 60)}%` : null, missing]
    const [{ n }] = await c.d.sql<{ n: number }>(`select count(*)::int n from contacts where ${where}`, args)
    // the newest `limit`, shown oldest first so a list reads top to bottom in the order they were added
    const rows = await c.d.sql(`select * from (select id, business, area, email, phone, website, stage from contacts where ${where} order by id desc limit $5) x order by id`, [...args, limit])
    if (!rows.length) return missing ? `No contacts are missing ${missing === 'any' ? 'an email or phone' : `a${missing === 'email' ? 'n' : ''} ${missing}`}.` : 'No contacts.'
    return `${n} contact${n === 1 ? '' : 's'} match${n > rows.length ? `; showing the ${rows.length} most recent` : ''}.\n${JSON.stringify(rows)}`
  },
}

// One call to fill in missing phones, emails and websites for many saved
// contacts: the Overture listing of the same business first, then the
// business's own website, then a few targeted web searches. Every value keeps
// its source as evidence. A name the listings share with several places, and
// a search result about a differently named business, are never used.
const FILL_SEARCHES = 6
const fillMissingDetails: Tool = {
  spec: fn('fill_missing_details', 'Fill in missing phone numbers, emails and websites for saved contacts in one call: it matches the Overture listings, reads their websites and runs a few targeted searches, then saves what it finds with its source. Use it instead of searching for each business yourself. Call it again to continue with the rest.', {
    area: str('Only contacts whose area or name contains this, e.g. "Surulere"'),
    ids: str('Only these contact ids, comma-separated'),
    limit: { type: 'number', description: 'How many contacts to work on (default 60, at most 150)' },
  }, []),
  icon: 'search', step: (a) => `Filling in missing contact details${a.area ? ` in ${String(a.area).slice(0, 40)}` : ''}`,
  async run(c, a) {
    const limit = Math.min(Math.max(Number(a.limit) || 60, 1), 150)
    const ids = String(a.ids ?? '').split(/[^0-9]+/).filter(Boolean).map(Number).slice(0, 150)
    const area = a.area ? `%${String(a.area).replace(/[%_]/g, '').slice(0, 60)}%` : null
    const pick = await c.d.sql<{ id: number }>(
      `select id from contacts where workspace_id = $1 and (email is null or phone is null) and stage <> 'Not interested'
          and (cardinality($2::bigint[]) = 0 or id = any($2::bigint[])) and ($3::text is null or area ilike $3 or business ilike $3)
        order by (filled_at is not null), id limit $4`, [c.ws, ids, area, limit])
    const todo = pick.map((r) => Number(r.id))
    if (!todo.length) return 'Every matching contact already has an email and a phone.'
    // 1. the Overture listing of the same business
    const ov = await discovery.fillFromPlaces(c.d, c.ws, todo)
    // 2. their own websites (home, contact and about pages)
    const pages = await discovery.enrichContacts(c.d, c.ws, todo, 10)
    // 3. a few targeted searches for the ones still missing both
    let searched = 0, fromSearch = 0
    if (c.d.env.TAVILY_API_KEY) {
      const still = await c.d.sql<{ id: number; business: string; area: string | null; email: string | null; phone: string | null }>(
        `select id, business, area, email, phone from contacts where workspace_id = $1 and id = any($2::bigint[]) and email is null and phone is null order by id limit $3`, [c.ws, todo, FILL_SEARCHES])
      await Promise.all(still.map(async (ct) => {
        const key = discovery.normaliseKey(ct.business)
        if (!key || key.length < 6) return
        searched++
        try {
          const r = await c.d.fetch('https://api.tavily.com/search', {
            method: 'POST', headers: { authorization: `Bearer ${c.d.env.TAVILY_API_KEY}`, 'content-type': 'application/json' },
            body: JSON.stringify({ query: `"${ct.business}" ${String(ct.area ?? 'Lagos').split(',')[0]} Lagos phone email`, max_results: 5, search_depth: 'basic', country: 'nigeria' }),
            signal: AbortSignal.timeout(15_000),
          })
          if (!r.ok) return
          const res = ((await r.json()) as { results?: { title?: string; url?: string; content?: string }[] }).results ?? []
          // only a result whose title names this business
          const hit = res.find((x) => discovery.nameCompatible(discovery.normaliseKey(x.title ?? ''), key) || discovery.normaliseKey(x.title ?? '').includes(key))
          if (!hit) return
          const text = `${hit.title ?? ''} ${hit.content ?? ''}`
          const email = emailsIn(text)[0] ?? null
          const phone = phonesIn(text)[0] ?? null
          if (!email && !phone) return
          let useEmail: string | null = email
          if (useEmail) { const [taken] = await c.d.sql(`select 1 from contacts where workspace_id = $1 and lower(email) = $2 and id <> $3`, [c.ws, useEmail, ct.id]); if (taken) useEmail = null }
          if (!useEmail && !phone) return
          await c.d.sql(
            `update contacts set phone = coalesce(phone, $3), normalised_phone = coalesce(normalised_phone, $4),
                    email = coalesce(email, $5), email_source = case when email is null and $5::text is not null then 'tavily' else email_source end,
                    email_status = case when email is null and $5::text is not null then 'syntax_valid' else email_status end
              where workspace_id = $1 and id = $2`, [c.ws, ct.id, phone, phone ? normalisePhone(phone) : null, useEmail])
          for (const [field, value] of [['phone', phone], ['email', useEmail]] as const) {
            if (value) await c.d.sql(`insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified) values ($1, $2, $3, $4, 'tavily', $5, 'search_snippet', 0.5, false)`, [c.ws, ct.id, field, value, hit.url ?? null])
          }
          fromSearch++
        } catch { /* one failed search does not stop the rest */ }
      }))
    }
    await c.d.sql(`update contacts set filled_at = $3 where workspace_id = $1 and id = any($2::bigint[])`, [c.ws, todo, c.d.now()])
    const left = await c.d.sql<{ id: number; business: string; email: string | null; phone: string | null }>(
      `select id, business, email, phone from contacts where workspace_id = $1 and id = any($2::bigint[]) and (email is null or phone is null) order by id`, [c.ws, todo])
    const [{ n: more }] = await c.d.sql<{ n: number }>(
      `select count(*)::int n from contacts where workspace_id = $1 and (email is null or phone is null) and stage <> 'Not interested' and not (id = any($2::bigint[])) and ($3::text is null or area ilike $3 or business ilike $3)`, [c.ws, todo, area])
    const byField = (f: string) => ov.filled.filter((x) => x.fields.includes(f)).length
    const lines = [
      `Checked ${todo.length} contact${todo.length === 1 ? '' : 's'} with a missing email or phone.`,
      `Overture listings: matched ${ov.matched}, filled ${byField('phone')} phone${byField('phone') === 1 ? '' : 's'}, ${byField('email')} email${byField('email') === 1 ? '' : 's'}, ${byField('website')} website${byField('website') === 1 ? '' : 's'}.`,
      `Websites read: ${pages.read}, found ${pages.emails} email${pages.emails === 1 ? '' : 's'} and ${pages.phones} phone${pages.phones === 1 ? '' : 's'}.`,
      ...(searched ? [`Targeted searches: ${searched}, ${fromSearch} gave a phone or email.`] : []),
      left.length ? `Still missing (${left.length}): ${left.slice(0, 25).map((x) => `${x.id} ${x.business} (no ${!x.email && !x.phone ? 'email or phone' : !x.email ? 'email' : 'phone'})`).join('; ')}${left.length > 25 ? `; and ${left.length - 25} more` : ''}. These have no public details in the listings or on their pages; a visit or call is the way to reach them.` : 'Every contact checked now has an email and a phone.',
      more ? `${more} other contact${more === 1 ? ' is' : 's are'} still missing details: call fill_missing_details again to continue.` : '',
    ]
    return lines.filter(Boolean).join('\n')
  },
}

// The pipeline (the merchant sales strategy): a contact moves on only when the evidence is in hand.
const PIPELINE = ['Sourced', 'Contacted', 'Conversation', 'Signed up', 'Verified', 'First payment', 'Active', 'Treasury', 'Not interested']
const setStage: Tool = {
  spec: fn('set_stage', 'Move a saved contact to a pipeline stage: Sourced, Contacted, Conversation, Signed up, Verified, First payment, Active, Treasury or Not interested. Only when the evidence is in hand: a reply, the business seen in Zome, a payment.', {
    contact_id: { type: 'number', description: 'The contact to move' }, stage: str('The stage, spelled as listed'), reason: str('What shows it, in a few words'),
  }, ['contact_id', 'stage', 'reason']),
  icon: 'check', step: (a) => `Moving a contact to ${a.stage}`,
  async run(c, a) {
    const stage = PIPELINE.find(s => s.toLowerCase() === String(a.stage ?? '').trim().toLowerCase())
    if (!stage) return `Not a stage. Use one of: ${PIPELINE.join(', ')}.`
    const [row] = await c.d.sql<{ business: string }>(`update contacts set stage = $3, last_touch_at = $4 where workspace_id = $1 and id = $2 returning business`, [c.ws, Number(a.contact_id), stage, c.d.now()])
    return row ? `${row.business} is now at ${stage} (${String(a.reason ?? '').slice(0, 120)}).` : 'No such contact.'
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
    const key = `run:${c.runId}:email:${ct.id}`
    const rows = await insertApproval(c, 'email', `Email to ${ct.business}`, `${ct.email} · ${String(a.subject).slice(0, 120)}`, JSON.stringify({ contact_id: ct.id, to: ct.email, subject: String(a.subject).slice(0, 200), body: String(a.body).slice(0, 5000) }), key)
    if (!rows.length) return `An email to ${ct.business} was already drafted for this run.`
    c.approvalsMade++
    return `Drafted. The email to ${ct.business} is waiting for approval.`
  },
}

// An email to the team itself (a report, a recommendation, an alert): it goes
// to the team's own address once approved, so it needs no contact.
const draftTeamEmail: Tool = {
  spec: fn('draft_team_email', "Draft an email to Zome's own team (a report, a recommendation or an alert). It goes to the team's address once the person approves it. Use it whenever you are asked to email, report or recommend something to the team.", {
    subject: str('Subject line: specific, e.g. "Cover the ₦300 Kora shortfall from Bachs today"'),
    body: str('Plain-text body: what you found, what you recommend and why, the figures, and what happens if nothing is done. Signed by your name.'),
  }, ['subject', 'body']),
  icon: 'mail', step: (a) => `Drafting an email to the team: ${String(a.subject ?? '').slice(0, 80)}`,
  async run(c, a) {
    const to = (c.d.env.FORWARD_TO || c.d.env.ALLOWED_EMAILS.split(',')[0] || '').trim().toLowerCase()
    if (!to) return 'There is no team address set (FORWARD_TO), so this cannot be emailed. Give the recommendation in your answer instead.'
    if ((await madeToday(c)) >= c.dailyLimit) return `Today's limit of ${c.dailyLimit} drafts is reached. Stop drafting.`
    const subject = String(a.subject ?? '').trim().slice(0, 200), body = String(a.body ?? '').trim().slice(0, 5000)
    if (!subject || !body) return 'Write both a subject and a body.'
    const key = `run:${c.runId}:team:${subject.toLowerCase().slice(0, 80)}`
    const rows = await insertApproval(c, 'email', `Email to the team: ${subject.slice(0, 80)}`, `${to} · ${subject.slice(0, 120)}`, JSON.stringify({ internal: true, contact_id: null, to, subject, body }), key)
    if (!rows.length) return 'That email to the team was already drafted for this run.'
    c.approvalsMade++
    return `Drafted. The email to the team (${to}) is waiting for approval.`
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
    const key = `run:${c.runId}:post:${String(a.channel)}`
    const rows = await insertApproval(c, 'post', `${a.channel} post`, text.slice(0, 120), JSON.stringify({ channel: a.channel, text }), key)
    if (!rows.length) return `A ${a.channel} post was already drafted for this run.`
    c.approvalsMade++
    return `Drafted. The ${a.channel} post is waiting for approval.`
  },
}

// Reads a business's own website for a public email address.
const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
// A site's pages, all at once (each gives up after 6 seconds); in the order asked, missing ones left out.
// A scout often reads a site with read_website and then asks find_email for the same
// site: two rounds of the same five page loads. Pages read in the last ten minutes are
// reused (kept in this Worker's memory; a miss only means fetching again). A page that
// did not load is remembered for a minute so a dead site is not retried by every tool.
const PAGE_TTL_MS = 10 * 60_000, FAIL_TTL_MS = 60_000, PAGE_CACHE_MAX = 60
const pageCache = new Map<string, { at: number; html: string | null }>()
export const clearPageCache = () => pageCache.clear()
async function pagesOf(c: Ctx, base: URL, paths: string[]): Promise<{ path: string; html: string }[]> {
  const got = await Promise.all(paths.map(async (path) => {
    const url = new URL(path, base).toString(), now = Date.now()
    const hit = pageCache.get(url)
    if (hit && now - hit.at < (hit.html === null ? FAIL_TTL_MS : PAGE_TTL_MS)) return hit.html === null ? null : { path, html: hit.html }
    // every fetch goes through the safe fetcher: no private networks, bounded redirects, size and time
    const r = await safeFetch(c.d, url, { timeoutMs: 6000, accept: ['text/html', 'application/xhtml+xml'] })
    const html = r.ok ? r.body.slice(0, 400_000) : null // null: that page did not load
    if (pageCache.size >= PAGE_CACHE_MAX) pageCache.delete(pageCache.keys().next().value!)
    pageCache.set(url, { at: now, html })
    return html === null ? null : { path, html }
  }))
  return got.filter((x): x is { path: string; html: string } => !!x)
}
// A website address from a model or a record: checked before anything is fetched.
function siteOf(raw: unknown): { ok: true; base: URL } | { ok: false; message: string } {
  const s = String(raw ?? '').trim()
  const checked = checkUrl(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`)
  return checked.ok ? { ok: true, base: checked.url } : { ok: false, message: checked.message }
}
const findEmail: Tool = {
  parallel: true,
  spec: fn('find_email', "Read a business's website (home and contact page) for a public email address. Use the website from search_places.", { website: str('The website address') }, ['website']),
  icon: 'search', step: (a) => `Reading ${String(a.website).replace(/^https?:\/\//, '').replace(/\/$/, '')} for an email address`,
  async run(c, a) {
    const site = siteOf(a.website)
    if (!site.ok) return site.message
    const base = site.base
    const found = new Set<string>()
    for (const { html: raw } of await pagesOf(c, base, ['/', '/contact', '/contact-us'])) {
      const html = raw.replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@')
      for (const m of html.match(EMAIL_IN_TEXT) ?? []) {
        const e = m.toLowerCase()
        if (/\.(png|jpe?g|gif|svg|webp)$/.test(e) || /example\.|sentry|wixpress|domain\.com/.test(e)) continue
        found.add(e)
      }
    }
    if (!found.size) return `No public email address on ${base.hostname}. Do not guess one.`
    return untrusted('website', `Email addresses on ${base.hostname}: ${[...found].slice(0, 5).join(', ')}`)
  },
}

// A closer look at a business before writing to it: what it says about itself.
// Web search through Tavily (free tier with a key). Results are untrusted and
// carry their address, so the answer can name its sources.
const searchWeb: Tool = {
  parallel: true,
  spec: fn('search_web', 'Search the web for current facts, news, businesses, people or prices. Returns the top results with their address and a summary. Name your sources in the answer.', {
    query: str('What to search for, in plain words, e.g. "private clinics in Lekki Lagos"'),
  }, ['query']),
  icon: 'search', step: (a) => `Searching the web for ${String(a.query ?? '').slice(0, 80)}`,
  async run(c, a) {
    if (!c.d.env.TAVILY_API_KEY) return 'Web search is not connected yet (no TAVILY_API_KEY). Use your other tools.'
    const query = String(a.query ?? '').trim().slice(0, 300)
    if (!query) return 'Say what to search for.'
    const r = await c.d.fetch('https://api.tavily.com/search', {
      method: 'POST', headers: { authorization: `Bearer ${c.d.env.TAVILY_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, max_results: 10, search_depth: 'basic', country: 'nigeria' }),
    })
    if (!r.ok) return `Web search is not answering right now (${r.status}). Try another way.`
    const body = (await r.json().catch(() => ({}))) as { results?: { title?: string; url?: string; content?: string }[] }
    const found = (body.results ?? []).filter((x) => x.url).map((x) => `- ${x.title ?? x.url}\n  ${x.url}\n  ${(x.content ?? '').replace(/\s+/g, ' ').slice(0, 500)}`)
    if (!found.length) return `Nothing found on the web for "${query}". Try other words.`
    return untrusted('web search', found.join('\n'))
  },
}

// Public social pages, found through web search (Tavily), limited to the
// social sites. No sign-in, no messages, nothing behind a login: only what a
// search engine shows of a business's public page (its name, bio, and any
// phone, email or website in it).
const SOCIAL: Record<string, string[]> = {
  instagram: ['instagram.com'], facebook: ['facebook.com'], linkedin: ['linkedin.com'], x: ['x.com', 'twitter.com'], tiktok: ['tiktok.com'],
}
const searchSocials: Tool = {
  parallel: true,
  spec: fn('search_socials', "Find businesses through their public social media pages (Instagram, Facebook, LinkedIn, X, TikTok), e.g. clinics in Lekki that are active on Instagram. Read only: it never signs in, posts or messages. Use it alongside the map and web search for each neighbourhood; many Lagos clinics list their phone, email or website in their bio. Save a business with its page address as the website if it has no site of its own.", {
    query: str('What to look for, e.g. "private clinic Lekki Phase 1" or "dental clinic Ajah"'),
    platforms: { type: 'array', items: { type: 'string', enum: Object.keys(SOCIAL) }, description: 'Which sites (default: Instagram, Facebook and LinkedIn)' },
  }, ['query']),
  icon: 'search', step: (a) => `Searching ${((a.platforms?.length ? a.platforms : ['instagram', 'facebook', 'linkedin']) as string[]).map((p) => (p === 'x' ? 'X' : p[0].toUpperCase() + p.slice(1))).join(', ')} for ${String(a.query ?? '').slice(0, 70)}`,
  async run(c, a) {
    if (!c.d.env.TAVILY_API_KEY) return 'Social search needs web search, which is not connected yet (no TAVILY_API_KEY). Use your other tools.'
    const query = String(a.query ?? '').trim().slice(0, 300)
    if (!query) return 'Say what to look for.'
    const picked = (Array.isArray(a.platforms) && a.platforms.length ? a.platforms : ['instagram', 'facebook', 'linkedin']).filter((p: string) => SOCIAL[p])
    const r = await c.d.fetch('https://api.tavily.com/search', {
      method: 'POST', headers: { authorization: `Bearer ${c.d.env.TAVILY_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: `${query} Lagos`, max_results: 10, search_depth: 'basic', include_domains: picked.flatMap((p: string) => SOCIAL[p]) }),
    })
    if (!r.ok) return `Social search is not answering right now (${r.status}). Try another way.`
    const body = (await r.json().catch(() => ({}))) as { results?: { title?: string; url?: string; content?: string }[] }
    // a business's own page, not a single post, reel or hashtag page where we can tell
    const pages = (body.results ?? []).filter((x) => x.url && !/\/(p|reel|reels|explore|tags|hashtag|status|posts|video)\//i.test(x.url))
    const found = (pages.length ? pages : body.results ?? []).filter((x) => x.url).map((x) => {
      const text = (x.content ?? '').replace(/\s+/g, ' ')
      const emails = [...new Set(text.match(EMAIL_IN_TEXT) ?? [])].slice(0, 2)
      const phones = [...new Set(text.match(/(?:\+234|0)[789]\d{2}[\s-]?\d{3}[\s-]?\d{4}/g) ?? [])].slice(0, 2)
      return `- ${x.title ?? x.url}\n  ${x.url}${emails.length ? `\n  Email in bio: ${emails.join(', ')}` : ''}${phones.length ? `\n  Phone: ${phones.join(', ')}` : ''}\n  ${text.slice(0, 400)}`
    })
    if (!found.length) return `No public pages found for "${query}". Try other words or another platform.`
    return untrusted('social pages', found.join('\n'))
  },
}

const readWebsite: Tool = {
  parallel: true,
  spec: fn('read_website', "Read a business's website: its title, description, headings, services, any mention of HMOs or insurance, branches, and public email addresses. Use it to write something specific and true.", { website: str('The website address') }, ['website']),
  icon: 'search', step: (a) => `Reading ${String(a.website).replace(/^https?:\/\//, '').replace(/\/$/, '')}`,
  async run(c, a) {
    const site = siteOf(a.website)
    if (!site.ok) return site.message
    const base = site.base
    const pages: string[] = []
    const emails = new Set<string>()
    for (const { path, html } of await pagesOf(c, base, ['/', '/about', '/about-us', '/services', '/contact'])) {
      {
        for (const m of html.replace(/&#64;|&commat;/g, '@').match(EMAIL_IN_TEXT) ?? []) if (!/\.(png|jpe?g|gif|svg|webp)$/i.test(m)) emails.add(m.toLowerCase())
        const title = /<title[^>]*>([^<]{0,200})/i.exec(html)?.[1]?.trim()
        const desc = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{0,300})/i.exec(html)?.[1]
        const heads = [...html.matchAll(/<h[1-3][^>]*>([\s\S]{0,160}?)<\/h[1-3]>/gi)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 12)
        const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
        const signals = [...new Set((text.match(/[^.]{0,80}\b(HMO|insurance|NHIS|NHIA|branch(es)?|24\/7|emergency|card payment|POS|transfer)\b[^.]{0,80}/gi) ?? []).map((x) => x.trim()))].slice(0, 6)
        pages.push(`[${path}] ${title ? `Title: ${title}. ` : ''}${desc ? `Description: ${desc}. ` : ''}${heads.length ? `Headings: ${heads.join(' | ')}. ` : ''}${signals.length ? `Mentions: ${signals.join(' / ')}. ` : ''}Text: ${text.slice(0, path === '/' ? 1500 : 700)}`)
      }
      if (pages.join('').length > 5000) break
    }
    // little or nothing came back (a site built with scripts, or one that blocks
    // plain requests): ask Tavily Extract, which reads the page as a browser would
    const got = pages.join(' ').length
    if (got < 600 && c.d.env.TAVILY_API_KEY) {
      try {
        const r = await c.d.fetch('https://api.tavily.com/extract', {
          method: 'POST', headers: { authorization: `Bearer ${c.d.env.TAVILY_API_KEY}`, 'content-type': 'application/json' },
          body: JSON.stringify({ urls: [base.toString()] }), signal: AbortSignal.timeout(20_000),
        })
        const text = r.ok ? String(((await r.json()) as { results?: { raw_content?: string }[] }).results?.[0]?.raw_content ?? '').replace(/\s+/g, ' ').trim() : ''
        if (text) {
          for (const m of text.match(EMAIL_IN_TEXT) ?? []) if (!/\.(png|jpe?g|gif|svg|webp)$/i.test(m)) emails.add(m.toLowerCase())
          pages.push(`[read through Tavily] ${text.slice(0, 3000)}`)
        }
      } catch { /* keep what the plain read found */ }
    }
    if (!pages.length) return `${base.hostname} did not load. Try find_email, or work from the listing.`
    return untrusted('website', `${base.hostname}${emails.size ? `\nEmail addresses: ${[...emails].slice(0, 5).join(', ')}` : ''}\n${pages.join('\n\n')}`)
  },
}

// --- meetings (Tempo) -----------------------------------------------------
const WHEN: Record<string, (now: Date) => [Date | null, Date | null]> = {
  today: (n) => [lagosMidnight(n), lagosMidnight(n, 1)],
  tomorrow: (n) => [lagosMidnight(n, 1), lagosMidnight(n, 2)],
  next_7_days: (n) => [lagosMidnight(n), lagosMidnight(n, 8)],
  upcoming: (n) => [lagosMidnight(n), null],
  past_7_days: (n) => [lagosMidnight(n, -7), lagosMidnight(n)],
}
const listMeetings: Tool = {
  parallel: true,
  spec: fn('list_meetings', 'List meetings and appointments, with their id, time (Lagos), who with, place, status, and whether prep, a reminder or a follow-up exists.', {
    when: { type: 'string', enum: Object.keys(WHEN), description: 'Which meetings' },
  }, ['when']),
  icon: 'calendar', step: (a) => `Checking meetings: ${String(a.when ?? 'upcoming').replace(/_/g, ' ')}`,
  async run(c, a) {
    const [from, to] = (WHEN[a.when] ?? WHEN.upcoming)(c.d.now())
    const rows = await meetingsBetween(c.d, c.ws, from, to, 60)
    return rows.length ? rows.map(meetingLine).join('\n') : 'No meetings in that range.'
  },
}
const addMeeting: Tool = {
  spec: fn('add_meeting', 'Add a meeting or appointment that was actually agreed (a date and a time). Check list_meetings first so it is not added twice.', {
    title: str('Short title, e.g. "Intro call" or "Demo at the clinic"'),
    starts_at: str('Lagos time as YYYY-MM-DD HH:MM'),
    minutes: { type: 'number', description: 'How long, in minutes (default 30)' },
    contact_id: { type: 'number', description: 'The contact it is with, if any' },
    location: str('Address or call link, if known'),
    notes: str('Where it came from and anything agreed, in a line'),
    message_id: { type: 'number', description: 'The email it was agreed in, if any' },
  }, ['title', 'starts_at']),
  icon: 'calendar', step: (a) => `Adding a meeting: ${String(a.title ?? '').slice(0, 60)}, ${String(a.starts_at ?? '')}`,
  async run(c, a) {
    const at = parseLagos(a.starts_at)
    if (!at) return 'That time is not valid. Use Lagos time as YYYY-MM-DD HH:MM.'
    if (at.getTime() < c.d.now().getTime() - 6 * 3600_000) return `${fmtLagos(at)} is in the past. Check the date (today is ${fmtLagos(c.d.now())}).`
    const contactId = a.contact_id ? Number(a.contact_id) : null
    if (contactId) {
      const [ct] = await c.d.sql(`select 1 from contacts where workspace_id = $1 and id = $2`, [c.ws, contactId])
      if (!ct) return 'No such contact.'
    }
    const [dup] = await c.d.sql<{ id: number }>(
      `select id from meetings where workspace_id = $1 and status = 'scheduled' and abs(extract(epoch from starts_at - $2::timestamptz)) < 3600
         and (contact_id is not distinct from $3 or lower(title) = lower($4)) limit 1`, [c.ws, at, contactId, String(a.title)])
    if (dup) return `That looks like meeting #${dup.id}, already on the list.`
    const minutes = Math.min(Math.max(Number(a.minutes) || 30, 5), 600)
    const [m] = await c.d.sql<{ id: number }>(
      `insert into meetings (workspace_id, contact_id, title, starts_at, minutes, location, notes, source, message_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [c.ws, contactId, String(a.title).slice(0, 160), at, minutes, a.location ? String(a.location).slice(0, 300) : null, String(a.notes ?? '').slice(0, 1000), `agent:${c.kind}`, a.message_id ? Number(a.message_id) : null])
    return `Added meeting #${m.id}: ${fmtLagos(at)}.`
  },
}
const updateMeeting: Tool = {
  spec: fn('update_meeting', 'Change a meeting: move it, mark how it went (done, no_show, cancelled), or add notes.', {
    id: { type: 'number', description: 'Meeting id' },
    starts_at: str('New Lagos time as YYYY-MM-DD HH:MM'),
    status: { type: 'string', enum: [...MEETING_STATUS] },
    notes: str('Notes to add'),
  }, ['id']),
  icon: 'calendar', step: (a) => `Updating meeting #${a.id}${a.status ? `: ${String(a.status).replace('_', ' ')}` : ''}`,
  async run(c, a) {
    const at = a.starts_at ? parseLagos(a.starts_at) : null
    if (a.starts_at && !at) return 'That time is not valid. Use Lagos time as YYYY-MM-DD HH:MM.'
    if (a.status && !MEETING_STATUS.includes(a.status)) return 'Unknown status.'
    const [m] = await c.d.sql<{ id: number }>(
      `update meetings set starts_at = coalesce($3, starts_at), status = coalesce($4, status),
         notes = case when $5::text is null then notes else trim(both from notes || E'\n' || $5) end
        where workspace_id = $1 and id = $2 returning id`, [c.ws, Number(a.id), at, a.status ?? null, a.notes ? String(a.notes).slice(0, 1000) : null])
    return m ? `Updated meeting #${m.id}.` : 'No such meeting.'
  },
}
const savePrep: Tool = {
  spec: fn('save_prep', 'Save prep notes for a meeting: a few short lines the person reads before it. Only facts from contacts, emails and websites.', {
    meeting_id: { type: 'number', description: 'Meeting id' }, text: str('The prep notes, at most five short lines'),
  }, ['meeting_id', 'text']),
  icon: 'file', step: (a) => `Writing prep notes for meeting #${a.meeting_id}`,
  async run(c, a) {
    const [m] = await c.d.sql<{ id: number }>(`update meetings set prep = $3 where workspace_id = $1 and id = $2 returning id`, [c.ws, Number(a.meeting_id), String(a.text ?? '').trim().slice(0, 1500)])
    return m ? 'Saved the prep notes.' : 'No such meeting.'
  },
}
const draftMeetingEmail: Tool = {
  spec: fn('draft_meeting_email', 'Draft a reminder (the day before) or a follow-up (after it) for a meeting with a contact. It waits for the person to approve it.', {
    meeting_id: { type: 'number', description: 'Meeting id' },
    type: { type: 'string', enum: ['reminder', 'follow_up'] },
    subject: str('Subject line'), body: str('Plain-text body, signed by Bops'),
  }, ['meeting_id', 'type', 'subject', 'body']),
  icon: 'mail', step: (a) => `Drafting a ${a.type === 'follow_up' ? 'follow-up' : 'reminder'} for meeting #${a.meeting_id}`,
  async run(c, a) {
    const [m] = await c.d.sql<{ id: number; title: string; business: string | null; email: string | null; contact_id: number | null; reminder_approval_id: number | null; followup_approval_id: number | null }>(
      `select m.id, m.title, c.business, c.email, m.contact_id, m.reminder_approval_id, m.followup_approval_id from meetings m left join contacts c on c.id = m.contact_id where m.workspace_id = $1 and m.id = $2`, [c.ws, Number(a.meeting_id)])
    if (!m) return 'No such meeting.'
    if (!m.contact_id || !m.email) return 'This meeting has no contact with an email address, so there is no one to write to.'
    const follow = a.type === 'follow_up'
    if (follow ? m.followup_approval_id : m.reminder_approval_id) return `A ${follow ? 'follow-up' : 'reminder'} for this meeting was already drafted.`
    const [dnc] = await c.d.sql(`select 1 from do_not_contact where workspace_id = $1 and email = lower($2)`, [c.ws, m.email])
    if (dnc) return `${m.business} asked not to be contacted. Do not write to them.`
    if ((await madeToday(c)) >= c.dailyLimit) return `Today's limit of ${c.dailyLimit} drafts is reached. Stop drafting.`
    const subject = String(a.subject ?? '').slice(0, 200), body = String(a.body ?? '').slice(0, 5000)
    const key = `run:${c.runId}:meeting:${m.id}:${follow ? 'follow_up' : 'reminder'}`
    const rows = await insertApproval(c, 'email', `${follow ? 'Follow-up' : 'Reminder'} to ${m.business}`, `${m.email} · ${subject.slice(0, 120)}`, JSON.stringify({ contact_id: m.contact_id, to: m.email, subject, body, meeting_id: m.id }), key)
    if (!rows.length) return `A ${follow ? 'follow-up' : 'reminder'} for this meeting was already drafted for this run.`
    await c.d.sql(`update meetings set ${follow ? 'followup_approval_id' : 'reminder_approval_id'} = $2 where id = $1`, [m.id, rows[0].id])
    c.approvalsMade++
    return `Drafted. The ${follow ? 'follow-up' : 'reminder'} to ${m.business} is waiting for approval.`
  },
}

// A skill in full, when the agent gets to the work it covers.
const readSkill: Tool = {
  parallel: true,
  spec: fn('read_skill', 'Read one of your skills in full (their names are listed in your instructions). Do it before the work the skill covers, then follow it.', { name: str('The skill name, as listed') }, ['name']),
  icon: 'bolt', step: (a) => `Reading the skill: ${String(a.name ?? '').slice(0, 60)}`,
  async run(c, a) {
    const want = String(a.name ?? '').trim().toLowerCase()
    const rows = await c.d.sql<{ name: string; instructions: string }>(`select name, instructions from skills where workspace_id = $1 and (kind is null or kind = $2) and instructions <> ''`, [c.ws, c.kind])
    const hit = rows.find((r) => r.name.toLowerCase() === want) ?? rows.find((r) => r.name.toLowerCase().includes(want) || want.includes(r.name.toLowerCase()))
    return hit ? `Skill "${hit.name}":\n${hit.instructions}` : `No skill called "${a.name}". Your skills: ${rows.map((r) => r.name).join(', ') || 'none'}.`
  },
}

// The agent's own plan, ticked off as it goes (shown to the person).
const updatePlan: Tool = {
  spec: fn('update_plan', 'Mark a step of your plan as doing, done or skipped, with a short note. Keep the person informed as you work.', {
    step: { type: 'number', description: 'Step number, from 1' }, status: { type: 'string', enum: ['doing', 'done', 'skipped'] }, note: str('What happened, in a few words'),
  }, ['step', 'status']),
  icon: 'check', step: (a) => `Plan step ${a.step}: ${a.status}${a.note ? ` (${String(a.note).slice(0, 80)})` : ''}`,
  async run(c, a) {
    const st = c.plan?.steps[Number(a.step) - 1]
    if (!st) return 'There is no such step in your plan.'
    st.status = ['doing', 'done', 'skipped'].includes(a.status) ? a.status : st.status
    if (a.note) st.note = String(a.note).slice(0, 200)
    await c.d.sql(`update runs set plan = $2 where workspace_id = $3 and id = $1 and attempt = $4 and status = 'running'`,
      [c.runId, JSON.stringify(c.plan), c.ws, c.attempt])
    return 'Updated.'
  },
}

const readMessages: Tool = {
  parallel: true,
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
    const saved = await c.d.sql(
      `insert into memories (workspace_id, kind, text, run_id)
       select $1::text, $2::text, $3::text, $4::bigint
        where exists (select 1 from runs where workspace_id = $1::text and id = $4::bigint and attempt = $5::int and status = 'running')
       returning id`,
      [c.ws, a.everyone ? null : c.kind, text, c.runId, c.attempt])
    if (!saved.length) throw new Cancelled()
    // Stage 3: also kept as structured memory. Written by the model, so it is stored unverified: it can be
    // retrieved as a lead but is never presented as verified knowledge.
    const key = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2).slice(0, 8).join(' ') || 'note'
    await writeMemory(c.d, { workspace: c.ws, category: 'durable_knowledge', key, content: text, sourceType: 'model', runId: c.runId, confidence: 0.4 }).catch((e) => console.error('structured memory failed', (e as Error).message))
    return 'Remembered.'
  },
}

// Zome's own data, read only (Zome ADR-0072)
const zomeBusinesses: Tool = {
  parallel: true,
  spec: fn('zome_businesses', "Read Zome's partner businesses: status (onboarding, in_review, active, suspended, rejected), days waiting, and what each still has to do.", {
    status: { type: 'string', enum: ['onboarding', 'in_review', 'active', 'suspended', 'rejected'], description: 'Only businesses with this status' },
  }, []),
  icon: 'search', step: (a) => (a.status ? `Reading Zome businesses ${String(a.status).replace('_', ' ')}` : 'Reading Zome businesses'),
  async run(c, a) { return zome.businesses(c.d, a.status) },
}
const zomeOverview: Tool = {
  parallel: true,
  spec: fn('zome_overview', "Read Zome's figures for recent days: people, Care Purses, top-ups, payments, payouts, businesses and the review queue.", { days: { type: 'number', description: 'How many days back (default 7)' } }, []),
  icon: 'chart', step: (a) => `Reading Zome's figures for the last ${Number(a.days) || 7} days`,
  async run(c, a) { return zome.overview(c.d, Math.min(Math.max(Number(a.days) || 7, 1), 90)) },
}
const zomeMoney: Tool = {
  parallel: true,
  spec: fn('zome_money', "Read Zome's ledger totals by account type, with Kora's and Bachs's live balances and whether they cover what is owed.", {}, []),
  icon: 'chart', step: () => "Reading Zome's ledger and the Kora and Bachs balances",
  async run(c) { return zome.money(c.d) },
}
const zomeMoneyChecks: Tool = {
  parallel: true,
  spec: fn('zome_money_checks', 'Read the daily reconciliation of the ledger against Kora and Bachs: each day\'s check and the items still open.', { days: { type: 'number', description: 'How many days back (default 14)' } }, []),
  icon: 'check', step: () => 'Reading the daily checks against Kora and Bachs',
  async run(c, a) { return zome.moneyChecks(c.d, Math.min(Math.max(Number(a.days) || 14, 1), 31)) },
}

// A judgment call only the person can make: asked once, with a recommendation;
// the answer is kept for every later run.
const askOwner: Tool = {
  spec: fn('ask_owner', 'Ask the person to decide something only they can decide (a choice of tone, target, scope, or whether to do something), with your recommendation. Their answer is kept, so never ask what is already in your decisions. Do not ask for facts you can look up, or for approval of drafts (drafts already wait for approval). After asking, carry on with whatever does not depend on the answer.', {
    question: str('The decision, as one short question'),
    options: { type: 'array', items: { type: 'string' }, description: 'Two to four choices, recommended first' },
    recommendation: str('What you would pick'),
    why: str('Why, in one sentence, with the evidence'),
  }, ['question', 'recommendation']),
  icon: 'help', step: (a) => `Asked you: ${String(a.question ?? '').slice(0, 140)}`,
  async run(c, a) {
    const r = await decisions.ask(c.d, c.ws, c.kind, c.runId, { question: String(a.question ?? ''), options: Array.isArray(a.options) ? a.options : [], recommendation: a.recommendation, why: a.why })
    if ('error' in r) return r.error
    if ('already' in r) return `The person already decided this: ${r.already.answer}. Follow it.`
    return 'Asked. The question is shown to the person with your recommendation. Do not wait for the answer: carry on with what does not depend on it. If everything depends on it, finish now and say in one line that you need their answer to go on; their answer will start you again.'
  },
}

const note: Tool = {
  spec: fn('note', 'Record a short finding or a step you took, so the person can follow your work.', { text: str('One line') }, ['text']),
  icon: 'file', step: (a) => String(a.text).slice(0, 160),
  async run() { return 'Noted.' },
}

// Deterministic discovery: a job persists every raw result before the next
// query, so an interrupted search resumes without losing work. The tool returns
// a plain report; the model does not choose what was found.
// One discovery tool call used to advance two queries and return, so a sweep of an area
// took one whole model turn (thousands of tokens and often a minute of rate-limit wait)
// per two queries. It now keeps going while there is more to do, for a bounded time.
// Each round says what it just covered ("Searched Ikate and Oniru: 14 saved so
// far, 6 with an email"), so the person sees the work as it happens. The tool's
// timeout is 60s, so it stops starting new rounds after about 35s.
// Every SQL statement and fetch is a Worker subrequest, and one invocation has
// about a thousand. A discovery call loops through rounds (searches, saving,
// page reading, checks); without a limit the rounds added up past it and the
// whole call failed, losing its counts. Rounds stop well short of the limit,
// leaving room for the run's own statements, and the job resumes next call.
export const SUBREQUEST_BUDGET = 450
const ROUND_RESERVE = 150 // the most one round is expected to use
export type Meter = { d: Deps; used: () => number }
export function metered(d: Deps): Meter {
  let n = 0
  return {
    d: { ...d, sql: ((text: string, params?: unknown[]) => { n++; return d.sql(text, params as any) }) as Deps['sql'], fetch: ((input: any, init?: any) => { n++; return d.fetch(input, init) }) as Deps['fetch'] },
    used: () => n,
  }
}

async function advanceSome(c: Ctx, jobId: number, budgetMs = 35_000, meter: Meter = metered(c.d), share = SUBREQUEST_BUDGET): Promise<discovery.AdvanceResult> {
  const t0 = Date.now()
  const start = meter.used()
  const d = meter.d
  const round = async () => {
    const before = await discovery.donePlaces(d, c.ws, jobId)
    const r = await discovery.advanceJob(d, c.ws, jobId, { maxQueries: 3, maxPromote: 40, maxVerify: 3, maxEnrich: 4, concurrency: 3 })
    if (c.say) {
      const line = await discovery.progressLine(d, c.ws, r.job, before)
      if (line) await c.say('search', line).catch(() => {})
    }
    return r
  }
  let r = await round()
  let last = r.queries
  // a provider failure does not stop the loop while other sources still make
  // progress (OpenStreetMap timing out must not hold up Overture and the web)
  for (let i = 0; i < 10 && r.job.status === 'paused' && (!r.error || last > 0) && !c.signal?.aborted && Date.now() - t0 < budgetMs && meter.used() + ROUND_RESERVE < SUBREQUEST_BUDGET && meter.used() - start + ROUND_RESERVE < share; i++) {
    const more = await round()
    last = more.queries
    r = { ...more, queries: r.queries + more.queries }
  }
  return r
}

// One key for an area however it is written: "Surulere, Lagos" = "surulere"
export const areaKey = (area: string) => area.toLowerCase().replace(/\b(lagos|state|nigeria)\b/g, '').replace(/[^a-z]+/g, '')

// "Surulere and Yaba", "Ikeja, Yaba & Surulere": one job per place. A city
// name on its own ("Lagos") is the context, not another place.
export function splitAreas(area: string): string[] {
  const parts = area.split(/\s*(?:,|;|&|\band\b|\+)\s*/i).map((x) => x.trim()).filter(Boolean)
  const places = parts.filter((x) => !/^(lagos|lagos state|nigeria|abuja)$/i.test(x))
  const city = parts.find((x) => /^(lagos|abuja)$/i.test(x)) ?? 'Lagos'
  if (places.length <= 1) return [area.trim()]
  return [...new Set(places.map((x) => `${x.replace(/^./, (ch) => ch.toUpperCase())}, ${city}`))].slice(0, 5)
}

// the run's discovery jobs that still have work, oldest first
async function openJobs(c: Ctx): Promise<number[]> {
  const rows = await c.d.sql<{ id: number }>(
    `select id from discovery_jobs where workspace_id = $1 and run_id = $2 and status in ('queued', 'running', 'paused') order by id`, [c.ws, c.runId])
  return rows.map((r) => Number(r.id))
}

// Each open job gets its share of the time, so two areas move together.
async function advanceAll(c: Ctx, ids: number[]): Promise<string> {
  const share = Math.max(10_000, Math.floor(33_000 / Math.max(1, ids.length)))
  const lines: string[] = []
  const meter = metered(c.d) // one subrequest budget for the whole call, shared by its jobs
  for (const id of ids) {
    if (c.signal?.aborted) break
    // out of budget: the rest is reported as it stands and advances on the next call
    const r = meter.used() + ROUND_RESERVE < SUBREQUEST_BUDGET ? await advanceSome(c, id, share, meter, Math.floor(SUBREQUEST_BUDGET / ids.length)) : { job: (await discovery.jobDetail(c.d, c.ws, id))!.job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0 } as discovery.AdvanceResult
    await recordEvent(c.d, c.ws, c.runId, 'discovery', { job_id: id, status: r.job.status, queries: r.queries, saved: r.saved, duplicates: r.duplicates }, { turn: c.turn, attempt: c.attempt })
    const { ranked } = await discovery.rankJob(c.d, c.ws, id)
    const top = ranked.slice(0, 6).map((x, i) => `${i + 1}. ${x.business}${x.area ? ` (${x.area})` : ''}${x.email ? `, ${x.email}` : x.phone ? `, ${x.phone}` : ', no contact route yet'}`)
    lines.push(`${r.job.area}: ${discovery.jobLine(r.job)}${r.error ? ` ${r.error}` : ''}${top.length ? `\nTop so far:\n${top.join('\n')}` : ''}`)
  }
  const left = (await openJobs(c)).length
  return `${lines.join('\n\n')}\n${left ? `${left} job${left === 1 ? ' is' : 's are'} still running: call check_discovery again.` : 'Every job is finished. Next: call fill_missing_details once to add emails and websites, then report.'} Listings from Overture Maps (CDLA Permissive 2.0) and OpenStreetMap (© OpenStreetMap contributors, ODbL). No outreach has been drafted or sent.`
}

const startDiscovery: Tool = {
  spec: fn('start_discovery', 'Find and save the real health businesses in one or more areas ("Surulere and Yaba" makes one job each). It searches the Overture Maps listings first (most have a phone), then the web and social pages, saves every result with its source, skips businesses already in contacts and reads their pages for emails. Call it once per request; calling it again for the same area continues that job. Then call check_discovery until it says every job is finished. It never sends anything.', {
    objective: str('What to find, in plain words'),
    area: str('District(s) and city, e.g. "Lekki, Lagos" or "Surulere and Yaba, Lagos"'),
    categories: str('Comma-separated: clinic, hospital, pharmacy, dentist, laboratory (default clinic, hospital, pharmacy)'),
    max_total: { type: 'number', description: 'At most this many businesses per area (default 300)' },
    grid: { type: 'boolean', description: 'Split a dense area into four map tiles' },
  }, ['area']),
  icon: 'search', step: (a) => `Starting discovery in ${String(a.area ?? '').slice(0, 80)}`,
  async run(c, a) {
    const area = String(a.area ?? '').trim()
    if (!area) return 'Say which area to search, like "Lekki, Lagos".'
    const ids: number[] = []
    for (const one of splitAreas(area)) {
      // the same area already being searched: continue it, never start a second
      // job. "Surulere", "Surulere, Lagos" and "surulere lagos" are one area. An
      // unfinished job from the last week continues; one finished today is reported.
      const [same] = await c.d.sql<{ id: number }>(
        `select id from discovery_jobs where workspace_id = $1
            and regexp_replace(regexp_replace(lower(area), '\\m(lagos|state|nigeria)\\M', '', 'g'), '[^a-z]+', '', 'g') = $2
            and ((run_id = $3 and status <> 'failed' and status <> 'cancelled')
              or (status in ('queued', 'running', 'paused') and created_at > $4)
              or (status = 'done' and updated_at > $5))
          order by (status <> 'done') desc, id desc limit 1`,
        [c.ws, areaKey(one), c.runId, new Date(c.d.now().getTime() - 7 * 86400_000), new Date(c.d.now().getTime() - 86400_000)])
      if (same) {
        // continue it, with the current default limit if it was started under a lower one (it was 60)
        const want = discovery.clampMaxTotal(a.max_total)
        await c.d.sql(
          `update discovery_jobs set run_id = $3,
                  cursor = case when coalesce((cursor->>'max_total')::int, 60) < $4 then jsonb_set(cursor, '{max_total}', to_jsonb($4::int)) else cursor end,
                  status = case when status = 'done' and coalesce((cursor->>'max_total')::int, 60) < $4 and coalesce((stats->>'saved')::int, 0) >= coalesce((cursor->>'max_total')::int, 60) then 'paused' else status end
            where workspace_id = $1 and id = $2`, [c.ws, same.id, c.runId, want])
        ids.push(Number(same.id)); continue
      }
      const job = await discovery.createJob(c.d, c.ws, {
        kind: c.kind, objective: String(a.objective ?? `Find health businesses in ${one}`), area: one,
        categories: a.categories, max_total: a.max_total, grid: !!a.grid, run_id: c.runId,
      })
      ids.push(Number(job.id))
    }
    return advanceAll(c, ids)
  },
}

const checkDiscovery: Tool = {
  spec: fn('check_discovery', "Advance every discovery job of this run (or one job) and report: it runs the next searches, saves what it finds and returns a plain summary. Call it again until it says every job is finished.", {
    job_id: { type: 'number', description: 'Only this job (default: all of this run\'s unfinished jobs)' },
  }, []),
  icon: 'search', step: (a) => (a.job_id ? `Continuing discovery job #${a.job_id}` : 'Continuing discovery'),
  async run(c, a) {
    let ids = a.job_id ? [Number(a.job_id)] : await openJobs(c)
    if (!ids.length) {
      const [row] = await c.d.sql<{ id: number }>(`select id from discovery_jobs where workspace_id = $1 and run_id = $2 order by id desc limit 1`, [c.ws, c.runId])
      if (!row) return 'There is no discovery job for this run. Start one with start_discovery.'
      ids = [Number(row.id)]
    }
    return advanceAll(c, ids)
  },
}

// The selected workflow's declared context. It cannot read a file the manifest
// does not declare, so it is not a general file reader.
const readWorkflow: Tool = {
  parallel: true,
  spec: fn('read_workflow', 'Read one of your workflows: call with no arguments to list them, with a workflow id to see its contract, or with a path to read one of its declared reference files.', {
    workflow: str('The workflow id, e.g. 10_merchant_discovery'),
    path: str('A declared file path, e.g. workflows/10_merchant_discovery/references/ranking.md'),
  }, []),
  icon: 'file', step: (a) => (a.workflow ? `Reading the workflow: ${String(a.workflow).slice(0, 60)}` : 'Listing the workflows'),
  async run(c, a) {
    if (!a.workflow) {
      return `Workflows:\n${listWorkflows().map((w) => `- ${w.id}: ${w.name} (${w.status})`).join('\n')}`
    }
    const id = String(a.workflow).trim()
    if (!manifest(id)) return `No workflow called "${id}". Workflows: ${listWorkflows().map((w) => w.id).join(', ')}.`
    if (a.path) {
      const text = readFile(id, String(a.path))
      return text ?? `That file is not declared by ${id}. Declared files: ${(manifest(id)?.required_files ?? []).concat(manifest(id)?.optional_references ?? []).map((f: { path: string }) => f.path).join(', ')}.`
    }
    const summary = describeWorkflow(id)
    const contract = readFile(id, (manifest(id)?.required_files ?? []).find((f: { role: string }) => f.role === 'contract')?.path ?? '')
    return `${summary}${contract ? `\n\n${contract}` : ''}`
  },
}

// Which agent gets which tools. Tidy and Ledger need Zome's own data, which
// is not connected yet; they say so rather than guess.
export const TOOLS: Record<string, Tool[]> = {
  dome: [searchPlaces, searchWeb, searchSocials, findEmail, readWebsite, startDiscovery, checkDiscovery, saveContact, verifyContact, listContacts, fillMissingDetails, setStage, readMessages, draftEmail, readSkill, readWorkflow, updatePlan, remember, askOwner, note],
  bean: [zomeBusinesses, zomeOverview, listContacts, fillMissingDetails, setStage, readMessages, searchWeb, readWebsite, draftEmail, draftTeamEmail, readSkill, readWorkflow, updatePlan, remember, askOwner, note],
  block: [zomeMoney, zomeMoneyChecks, zomeOverview, draftTeamEmail, readSkill, readWorkflow, updatePlan, remember, askOwner, note],
  clock: [listMeetings, addMeeting, updateMeeting, savePrep, draftMeetingEmail, readMessages, listContacts, readWebsite, readSkill, readWorkflow, updatePlan, remember, askOwner, note],
  capsule: [draftPost, searchWeb, readWebsite, readSkill, readWorkflow, updatePlan, remember, askOwner, note],
}

// Said to an agent whose data is not connected, so it says so rather than guess.
export function notConnected(kind: string, env: { ZOME_API_KEY?: string }): string {
  if (env.ZOME_API_KEY) {
    if (kind === 'block') return 'You read Zome through tools; money is in naira. You can only read: never claim to have moved money, paid anyone or changed anything.'
    if (kind === 'bean') return 'You read Zome through tools, read only. To nudge a business owner, say what to send; owners\' contact details are not shared with you.'
    return ''
  }
  if (kind === 'bean') return "Zome's partner data is not connected to you yet (no ZOME_API_KEY), so you cannot read businesses in onboarding. Say so plainly if asked. You can read contacts and email replies, and draft follow-ups."
  if (kind === 'block') return "Zome's ledger, Bachs and Kora are not connected to you yet (no ZOME_API_KEY), so you cannot read payouts or balances. Say so plainly if asked; never invent figures."
  return ''
}
