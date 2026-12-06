import type { Deps } from './env'
import {
  normaliseName, normaliseEmail, normaliseDomain, normalisePhone, phoneSyntax,
  emailVerification, websiteReachable,
} from './verification'

// Deterministic, resumable merchant discovery.
//
// The engine never asks a model what it found. It asks OpenStreetMap, persists
// every raw element before asking the next question, computes exact-match keys,
// links or saves a contact, attaches field-level evidence, and ranks with a
// fixed score. A model may summarise the result, but it cannot change what was
// stored. Nothing here drafts or sends outreach.

export const HEALTH_CATEGORIES = ['clinic', 'doctors', 'hospital', 'pharmacy', 'dentist', 'laboratory'] as const
export type HealthCategory = (typeof HEALTH_CATEGORIES)[number]

const CATEGORY_ALIASES: Record<string, HealthCategory> = {
  clinic: 'clinic',
  clinics: 'clinic',
  doctor: 'clinic',
  doctors: 'clinic',
  hospital: 'hospital',
  hospitals: 'hospital',
  pharmacy: 'pharmacy',
  pharmacies: 'pharmacy',
  chemist: 'pharmacy',
  dentist: 'dentist',
  dentists: 'dentist',
  dental: 'dentist',
  laboratory: 'laboratory',
  laboratories: 'laboratory',
  lab: 'laboratory',
  labs: 'laboratory',
}

const OSM_UA = 'Bilnions/1.0 (+https://agents.usezome.com)'
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]

export type Query = { category: HealthCategory; area: string; box: [number, number, number, number] }

export type Job = {
  id: number
  workspace_id: string
  run_id: number | null
  agent_kind: string
  objective: string
  area: string
  categories: HealthCategory[]
  status: string
  query_matrix: Query[]
  cursor: { next?: number; box?: number[]; provider?: string }
  stats: Record<string, unknown>
  error: string | null
}

export type Found = {
  source_ref: string
  name: string
  address?: string
  area?: string
  phone?: string
  website?: string
  email?: string
  lat?: number
  lng?: number
  raw: Record<string, unknown>
}

// --- inputs ----------------------------------------------------------------

export function parseCategories(raw: unknown): HealthCategory[] {
  const parts = Array.isArray(raw)
    ? raw.map(String)
    : String(raw ?? '').split(/[,/]|\band\b/i)
  const out = new Set<HealthCategory>()
  for (const p of parts) {
    const key = p.trim().toLowerCase()
    if (!key) continue
    const hit = CATEGORY_ALIASES[key]
    if (hit) out.add(hit)
    else if ((HEALTH_CATEGORIES as readonly string[]).includes(key)) out.add(key as HealthCategory)
  }
  if (!out.size) ['clinic', 'hospital', 'pharmacy'].forEach((c) => out.add(c as HealthCategory))
  return [...out]
}

export function clampMaxTotal(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 60
  return Math.min(Math.floor(n), 300)
}

// The area's bounding box [south, north, west, east]: Nominatim first, Photon
// second. Both are free OpenStreetMap services.
export async function resolveAreaBox(d: Deps, area: string): Promise<{ box: [number, number, number, number]; provider: string; label?: string } | { error: string }> {
  const q = String(area ?? '').trim()
  if (!q) return { error: 'Say which area to search, like "Lekki, Lagos".' }
  try {
    const r = await d.fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'json', limit: '1', countrycodes: 'ng' })}`, {
      headers: { 'user-agent': OSM_UA, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (r.ok) {
      const [g] = (await r.json()) as { boundingbox?: string[]; display_name?: string }[]
      if (g?.boundingbox?.length === 4) {
        const [s, n, w, e] = g.boundingbox.map(Number)
        if ([s, n, w, e].every(Number.isFinite)) return { box: [s, n, w, e], provider: 'nominatim', label: g.display_name }
      }
    }
  } catch { /* fall through to Photon */ }
  try {
    const r = await d.fetch(`https://photon.komoot.io/api/?${new URLSearchParams({ q: `${q}, Nigeria`, limit: '1' })}`, {
      headers: { 'user-agent': OSM_UA, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (r.ok) {
      const f = (await r.json() as { features?: { properties?: { extent?: number[] }; geometry?: { coordinates?: number[] } }[] }).features?.[0]
      const ext = f?.properties?.extent // [west, north, east, south]
      if (ext?.length === 4) return { box: [ext[3], ext[1], ext[0], ext[2]], provider: 'photon' }
      const pt = f?.geometry?.coordinates
      if (pt?.length === 2) return { box: [pt[1] - 0.03, pt[1] + 0.03, pt[0] - 0.03, pt[0] + 0.03], provider: 'photon' }
    }
  } catch { /* both down */ }
  return { error: 'The OpenStreetMap area lookup is not answering right now. Try again later, or name a district and city.' }
}

// Split a dense box into four tiles at the midpoint. Labels are stable so a
// resumed job asks the same questions.
function tiles(box: [number, number, number, number]): { label: string; box: [number, number, number, number] }[] {
  const [s, n, w, e] = box
  const midLat = (s + n) / 2, midLng = (w + e) / 2
  return [
    { label: 'nw', box: [midLat, n, w, midLng] },
    { label: 'ne', box: [midLat, n, midLng, e] },
    { label: 'sw', box: [s, midLat, w, midLng] },
    { label: 'se', box: [s, midLat, midLng, e] },
  ]
}

export function buildQueryMatrix(area: string, box: [number, number, number, number], categories: HealthCategory[], grid = false): Query[] {
  const out: Query[] = []
  const areas = grid ? tiles(box).map((t) => ({ label: `${area} (${t.label})`, box: t.box })) : [{ label: area, box }]
  for (const a of areas) for (const category of categories) out.push({ category, area: a.label, box: a.box })
  return out.slice(0, 12)
}

// --- OpenStreetMap ---------------------------------------------------------

const KIND_RE: Record<HealthCategory, string> = {
  clinic: 'clinic|doctors',
  doctors: 'doctors|clinic',
  hospital: 'hospital',
  pharmacy: 'pharmacy',
  dentist: 'dentist',
  laboratory: 'laboratory',
}

type Element = { type: string; id: number; lat?: number; lon?: number; center?: { lat?: number; lon?: number }; tags?: Record<string, string> }

export async function overpassSearch(d: Deps, category: HealthCategory, box: [number, number, number, number]): Promise<{ found: Found[]; provider: string } | { error: string }> {
  const [south, north, west, east] = box
  const kinds = KIND_RE[category]
  const b = `${south},${west},${north},${east}`
  const query = `[out:json][timeout:25];(nwr["amenity"~"^(${kinds})$"]["name"](${b});nwr["healthcare"~"^(${kinds})$"]["name"](${b}););out center tags 120;`
  let elements: Element[] | null = null
  let provider = ''
  // An operator can point discovery at a working mirror without a deploy.
  const hosts = [d.env.OVERPASS_URL, ...OVERPASS].filter((h): h is string => !!h)
  for (const host of hosts) {
    try {
      const r = await d.fetch(host, {
        method: 'POST',
        headers: { 'user-agent': OSM_UA, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(30_000),
      })
      if (!r.ok) continue
      const body = (await r.json()) as { elements?: Element[]; remark?: string }
      if (!Array.isArray(body.elements)) continue
      if (!body.elements.length && body.remark) continue // gave up: busy or timed out
      elements = body.elements
      provider = host
      break
    } catch { /* not answering, or not data */ }
  }
  if (!elements) return { error: 'OpenStreetMap search servers are not answering properly right now.' }
  const found: Found[] = []
  for (const e of elements) {
    const t = e.tags ?? {}
    if (!t.name) continue
    const lat = e.lat ?? e.center?.lat
    const lng = e.lon ?? e.center?.lon
    const address = [t['addr:housenumber'], t['addr:street'], t['addr:suburb'] ?? t['addr:district'], t['addr:city']].filter(Boolean).join(', ') || undefined
    found.push({
      source_ref: `osm:${e.type}/${e.id}`,
      name: t.name,
      address,
      area: t['addr:suburb'] ?? t['addr:district'] ?? t['addr:city'],
      phone: t.phone ?? t['contact:phone'],
      website: t.website ?? t['contact:website'] ?? t.url,
      email: t.email ?? t['contact:email'],
      lat, lng,
      raw: { type: e.type, id: e.id, tags: t },
    })
  }
  return { found, provider }
}

// --- jobs ------------------------------------------------------------------

export async function createJob(d: Deps, ws: string, input: {
  kind: string
  objective?: string
  area: string
  categories?: unknown
  max_total?: unknown
  grid?: boolean
  run_id?: number | null
  idempotency_key?: string | null
}): Promise<Job> {
  const categories = parseCategories(input.categories)
  const area = String(input.area ?? '').trim().slice(0, 120)
  if (!area) throw new Error('A discovery job needs an area.')
  const objective = String(input.objective ?? `Find health businesses in ${area}`).slice(0, 300)
  const key = input.idempotency_key ? String(input.idempotency_key).slice(0, 200) : null
  if (key) {
    const [ex] = await d.sql<Job>(`select * from discovery_jobs where workspace_id = $1 and idempotency_key = $2`, [ws, key])
    if (ex) return ex
  }
  const [row] = await d.sql<Job>(
    `insert into discovery_jobs (workspace_id, run_id, agent_kind, objective, area, categories, status, cursor, stats, idempotency_key)
     values ($1, $2, $3, $4, $5, $6::jsonb, 'queued', $7::jsonb, $8::jsonb, $9)
     returning *`,
    [ws, input.run_id ?? null, input.kind, objective, area, JSON.stringify(categories),
      JSON.stringify({ next: 0, max_total: clampMaxTotal(input.max_total), grid: !!input.grid }),
      JSON.stringify({ raw: 0, duplicates: 0, saved: 0, queries_done: 0, queries_total: 0, failed_queries: [], ambiguous: 0, excluded: 0 }), key])
  return row
}

async function loadJob(d: Deps, ws: string, jobId: number): Promise<Job | null> {
  const [j] = await d.sql<Job>(`select * from discovery_jobs where workspace_id = $1 and id = $2`, [ws, jobId])
  return j ?? null
}

async function saveJob(d: Deps, ws: string, job: Job): Promise<void> {
  await d.sql(
    `update discovery_jobs set status = $3, query_matrix = $4::jsonb, cursor = $5::jsonb, stats = $6::jsonb,
            error = $7, updated_at = $8::timestamptz,
            started_at = coalesce(started_at, case when $3 = 'running' then $8::timestamptz end),
            finished_at = case when $3 in ('done', 'failed', 'cancelled') then coalesce(finished_at, $8::timestamptz) else finished_at end
      where workspace_id = $1 and id = $2`,
    [ws, job.id, job.status, JSON.stringify(job.query_matrix), JSON.stringify(job.cursor), JSON.stringify(job.stats), job.error, d.now()])
}

// --- persistence -----------------------------------------------------------

function normaliseCandidate(c: { name?: string | null; email?: string | null; phone?: string | null; website?: string | null; area?: string | null; address?: string | null; source_ref?: string | null }) {
  const email = normaliseEmail(c.email)
  const domain = normaliseDomain(c.website ?? (email ? email.split('@')[1] : null))
  const phone = normalisePhone(c.phone)
  const name = normaliseName(c.name)
  const area = String(c.area ?? c.address ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  // Strongest available signal first. Name plus area is the weakest, and only
  // merges within the same area.
  const dedupe_key = c.source_ref ? `ref:${c.source_ref}`
    : email ? `email:${email}`
      : domain ? `domain:${domain}`
        : phone ? `phone:${phone}`
          : name ? `name:${name}|${area}` : null
  return { email, domain, phone, name, area, dedupe_key }
}

async function promote(d: Deps, ws: string, job: Job, limit: number): Promise<{ saved: number; duplicates: number; ambiguous: number }> {
  const rows = await d.sql<{
    id: number; source: string; source_ref: string | null; name: string | null; address: string | null; area: string | null
    phone: string | null; website: string | null; email: string | null; normalised_name: string | null
    normalised_domain: string | null; normalised_phone: string | null; dedupe_key: string | null; raw: Record<string, unknown>
  }>(
    `select id, source, source_ref, name, address, area, phone, website, email,
            normalised_name, normalised_domain, normalised_phone, dedupe_key, raw
       from discovery_candidates where workspace_id = $1 and job_id = $2 and status = 'new'
      order by id limit $3`, [ws, job.id, limit])
  let saved = 0, duplicates = 0, ambiguous = 0
  for (const c of rows) {
    const email = normaliseEmail(c.email)
    const domain = normaliseDomain(c.website ?? (email ? email.split('@')[1] : null))
    const phone = normalisePhone(c.phone)
    const name = normaliseName(c.name)
    const areaKey = String(c.area ?? c.address ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const place = c.source === 'osm' || c.source === 'google' ? c.source_ref : null

    // Exact matches only. A name match in a different area is not a merge.
    const [match] = await d.sql<{ id: number; area: string | null; normalised_name: string | null }>(
      `select id, area, normalised_name from contacts
        where workspace_id = $1 and (
          ($2::text is not null and place_id = $2) or
          ($3::text is not null and lower(email) = $3) or
          ($4::text is not null and normalised_domain = $4) or
          ($5::text is not null and normalised_phone = $5) or
          ($6::text is not null and normalised_name = $6 and lower(coalesce(area, '')) = $7)
        ) order by (place_id = $2) desc nulls last, id limit 1`,
      [ws, place, email, domain, phone, name, String(c.area ?? '').toLowerCase()])
    if (match) {
      await d.sql(`update discovery_candidates set contact_id = $3, status = 'duplicate', updated_at = $4 where workspace_id = $1 and id = $2`, [ws, c.id, match.id, d.now()])
      duplicates++
      continue
    }
    // same normalised name, different area: keep both and flag the ambiguity
    if (name) {
      const [other] = await d.sql(`select 1 from contacts where workspace_id = $1 and normalised_name = $2 limit 1`, [ws, name])
      if (other) ambiguous++
    }
    const status = {
      email: email ? 'syntax_valid' : 'unknown',
      phone: phone ? 'syntax_valid' : 'unknown',
      website: c.website ? 'found' : 'unknown',
    }
    const inserted = await d.sql<{ id: number }>(
      `insert into contacts (workspace_id, business, email, email_source, phone, area, website, place_id, source,
                             normalised_name, normalised_domain, normalised_phone, email_status, phone_status, website_status, discovery_job_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       on conflict do nothing returning id`,
      [ws, String(c.name ?? 'Unknown business').slice(0, 200), email, email ? c.source : null, c.phone ?? null, c.area ?? c.address ?? null,
        c.website ?? null, place, c.source, name, domain, phone, status.email, status.phone, status.website, job.id])
    let contactId: number
    if (!inserted.length) {
      const [ex] = await d.sql<{ id: number }>(
        `select id from contacts where workspace_id = $1 and (($2::text is not null and lower(email) = $2) or ($3::text is not null and place_id = $3)) limit 1`,
        [ws, email, place])
      if (!ex) { duplicates++; continue }
      contactId = ex.id
      await d.sql(`update discovery_candidates set contact_id = $3, status = 'duplicate', updated_at = $4 where workspace_id = $1 and id = $2`, [ws, c.id, contactId, d.now()])
      duplicates++
      continue
    }
    contactId = inserted[0].id
    await d.sql(`update discovery_candidates set contact_id = $3, status = 'saved', updated_at = $4 where workspace_id = $1 and id = $2`, [ws, c.id, contactId, d.now()])
    const evidence: [string, string | null][] = [
      ['business', c.name], ['email', email], ['phone', c.phone], ['website', c.website], ['address', c.area ?? c.address],
    ]
    for (const [field, value] of evidence) {
      if (!value) continue
      await d.sql(
        `insert into contact_evidence (workspace_id, contact_id, field, value, source, method, confidence, verified)
         values ($1, $2, $3, $4, $5, 'listing', $6, false)`,
        [ws, contactId, field, String(value).slice(0, 500), c.source, c.source === 'manual' ? 0.4 : 0.6])
    }
    saved++
  }
  return { saved, duplicates, ambiguous }
}

async function verifyNew(d: Deps, ws: string, job: Job, limit: number): Promise<number> {
  const rows = await d.sql<{ id: number; email: string | null; phone: string | null; website: string | null }>(
    `select id, email, phone, website from contacts
      where workspace_id = $1 and discovery_job_id = $2 and last_verified_at is null
      order by id limit $3`, [ws, job.id, limit])
  let checked = 0
  for (const ct of rows) {
    const email = await emailVerification(d, ct.email)
    const phoneStatus = ct.phone ? (phoneSyntax(ct.phone) ? 'syntax_valid' : 'unknown') : 'unknown'
    const reachable = await websiteReachable(d, ct.website)
    const websiteStatus = reachable === true ? 'reachable' : ct.website ? 'found' : 'unknown'
    await d.sql(
      `update contacts set email_status = $3, phone_status = $4, website_status = $5,
              email_verified_at = coalesce($6, email_verified_at), last_verified_at = $7
        where workspace_id = $1 and id = $2`,
      [ws, ct.id, email.status, phoneStatus, websiteStatus, email.status === 'verified' ? d.now() : null, d.now()])
    if (email.status === 'domain_verified' && ct.email) {
      await d.sql(
        `insert into contact_evidence (workspace_id, contact_id, field, value, source, method, confidence, verified, verified_at)
         values ($1, $2, 'email', $3, 'dns', 'mx_lookup', 0.8, false, $4)`,
        [ws, ct.id, ct.email, d.now()])
    }
    checked++
  }
  return checked
}

// --- ranking ---------------------------------------------------------------

export type Ranked = { contact_id: number; business: string; area: string | null; email: string | null; phone: string | null; website: string | null; email_status: string | null; score: number; reasons: string[] }
export type Excluded = { contact_id: number; business: string; reason: string }

const EXCLUDE_RE = /\b(general hospital|federal medical cent(?:re|er)|teaching hospital|state hospital|primary health cent(?:re|er)|ministry of health|health cent(?:re|er))\b/i

export function scoreContact(c: {
  email: string | null; phone: string | null; website: string | null
  email_status: string | null; phone_status: string | null; website_status: string | null
  area: string | null; requestedArea?: string | null
}): { score: number; reasons: string[] } {
  let score = 0
  const reasons: string[] = []
  const emailOk = !!c.email && ['syntax_valid', 'domain_verified', 'verified'].includes(String(c.email_status))
  if (emailOk) { score += 30; reasons.push('public email found') }
  if (c.email_status === 'domain_verified') { score += 10; reasons.push('email domain accepts mail') }
  if (c.website_status === 'reachable') { score += 15; reasons.push('website answered') }
  if (c.phone && (c.phone_status === 'syntax_valid' || c.phone_status === 'verified')) { score += 10; reasons.push('phone listed') }
  if (c.area && c.requestedArea && c.area.toLowerCase().includes(c.requestedArea.toLowerCase())) { score += 10; reasons.push('in the requested area') }
  if (!c.email && !c.phone) { score -= 20; reasons.push('no email or phone yet') }
  if (!reasons.length) reasons.push('little contact information yet')
  return { score, reasons }
}

export async function rankJob(d: Deps, ws: string, jobId: number): Promise<{ ranked: Ranked[]; excluded: Excluded[] }> {
  const rows = await d.sql<{
    id: number; business: string; area: string | null; email: string | null; phone: string | null; website: string | null
    email_status: string | null; phone_status: string | null; website_status: string | null; ambiguous: boolean
  }>(
    `select c.id, c.business, c.area, c.email, c.phone, c.website, c.email_status, c.phone_status, c.website_status,
            exists (select 1 from contacts o where o.workspace_id = c.workspace_id and o.normalised_name = c.normalised_name and o.id <> c.id and lower(coalesce(o.area,'')) <> lower(coalesce(c.area,''))) ambiguous
       from contacts c where c.workspace_id = $1 and c.discovery_job_id = $2 order by c.id`, [ws, jobId])
  const ranked: Ranked[] = []
  const excluded: Excluded[] = []
  for (const r of rows) {
    if (EXCLUDE_RE.test(r.business)) {
      excluded.push({ contact_id: r.id, business: r.business, reason: 'looks like a public or government facility' })
      continue
    }
    const { score, reasons } = scoreContact({ ...r, requestedArea: null })
    const adj = r.ambiguous ? [...reasons, 'same name in another area: check before merging'] : reasons
    ranked.push({ contact_id: r.id, business: r.business, area: r.area, email: r.email, phone: r.phone, website: r.website, email_status: r.email_status, score: score + (r.ambiguous ? -15 : 0), reasons: adj })
  }
  ranked.sort((a, b) => b.score - a.score || a.contact_id - b.contact_id)
  return { ranked, excluded }
}

// --- advance ---------------------------------------------------------------

export type AdvanceResult = {
  job: Job
  queries: number
  raw: number
  duplicates: number
  saved: number
  verified: number
  error?: string
}

export async function advanceJob(d: Deps, ws: string, jobId: number, opts: { maxQueries?: number; maxPromote?: number; maxVerify?: number } = {}): Promise<AdvanceResult> {
  const job = await loadJob(d, ws, jobId)
  if (!job) throw new Error('No such discovery job.')
  if (job.status === 'cancelled') return { job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0, error: 'This job was cancelled.' }
  if (job.status === 'failed') return { job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0, error: job.error ?? 'This job failed.' }
  if (job.status === 'done') return { job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0 }

  const stats = { ...(job.stats ?? {}) } as Record<string, any>
  stats.failed_queries = Array.isArray(stats.failed_queries) ? stats.failed_queries : []
  const maxTotal = clampMaxTotal((job.cursor as any)?.max_total)
  const grid = !!(job.cursor as any)?.grid
  let matrix = Array.isArray(job.query_matrix) ? job.query_matrix : []
  let cursor = { ...(job.cursor ?? {}) } as Record<string, any>
  let error: string | undefined

  // Stage 01: resolve the area once, then build the matrix.
  if (!matrix.length) {
    const resolved = await resolveAreaBox(d, job.area)
    if ('error' in resolved) {
      job.status = 'failed'
      job.error = resolved.error
      stats.failed_queries.push({ area: job.area, error: resolved.error })
      await saveJob(d, ws, job)
      return { job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0, error: resolved.error }
    }
    matrix = buildQueryMatrix(job.area, resolved.box, job.categories ?? parseCategories(job.categories), grid)
    cursor = { ...cursor, next: 0, box: resolved.box, provider: resolved.provider }
    if (!matrix.length) {
      job.status = 'failed'; job.error = 'No queries to run.'
      await saveJob(d, ws, job)
      return { job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0, error: job.error }
    }
    stats.queries_total = matrix.length
  }

  job.status = 'running'
  job.query_matrix = matrix
  job.cursor = cursor
  job.stats = stats
  await saveJob(d, ws, job)

  let queries = 0
  const maxQueries = Math.max(1, Math.min(opts.maxQueries ?? 2, 12))

  // Stage 02: ask each query and persist every element before the next.
  while (queries < maxQueries && (cursor.next ?? 0) < matrix.length && Number(stats.saved ?? 0) < maxTotal) {
    const q = matrix[cursor.next]
    const result = await overpassSearch(d, q.category, q.box)
    queries++
    if ('error' in result) {
      stats.failed_queries.push({ category: q.category, area: q.area, error: result.error })
      error = `${result.error} The job is paused and can be resumed.`
      break
    }
    let inserted = 0
    for (const f of result.found) {
      const n = normaliseCandidate(f)
      const rows = await d.sql<{ id: number }>(
        `insert into discovery_candidates (workspace_id, job_id, source, source_ref, raw, name, address, area, phone, website, email, lat, lng,
                                           normalised_name, normalised_domain, normalised_phone, dedupe_key)
         values ($1, $2, 'osm', $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         on conflict (job_id, source, source_ref) where source_ref is not null do nothing returning id`,
        [ws, job.id, f.source_ref, JSON.stringify(f.raw), f.name, f.address ?? null, f.area ?? null, f.phone ?? null,
          f.website ?? null, f.email ?? null, f.lat ?? null, f.lng ?? null, n.name, n.domain, n.phone, n.dedupe_key])
      if (rows.length) inserted++
    }
    stats.raw = Number(stats.raw ?? 0) + result.found.length
    stats.duplicates = Number(stats.duplicates ?? 0) + (result.found.length - inserted)
    stats.queries_done = Number(stats.queries_done ?? 0) + 1
    cursor.next = (cursor.next ?? 0) + 1
    job.cursor = cursor
    job.stats = stats
    await saveJob(d, ws, job)
  }

  // Stages 03-05: normalise, link or save, and verify a bounded batch.
  const promoted = await promote(d, ws, job, Math.max(1, opts.maxPromote ?? 40))
  stats.saved = Number(stats.saved ?? 0) + promoted.saved
  stats.duplicates = Number(stats.duplicates ?? 0) + promoted.duplicates
  stats.ambiguous = Number(stats.ambiguous ?? 0) + promoted.ambiguous
  const verified = await verifyNew(d, ws, job, Math.max(0, opts.maxVerify ?? 5))
  stats.verified = Number(stats.verified ?? 0) + verified

  const exhausted = (cursor.next ?? 0) >= matrix.length || Number(stats.saved ?? 0) >= maxTotal
  job.status = exhausted && !error ? 'done' : 'paused'
  if (error) job.error = error
  job.stats = stats
  await saveJob(d, ws, job)
  return { job, queries, raw: stats.raw, duplicates: stats.duplicates, saved: stats.saved, verified, error }
}

export async function cancelJob(d: Deps, ws: string, jobId: number): Promise<boolean> {
  const rows = await d.sql(
    `update discovery_jobs set status = 'cancelled', error = 'Cancelled by a person.', updated_at = $3, finished_at = coalesce(finished_at, $3)
      where workspace_id = $1 and id = $2 and status in ('queued', 'running', 'paused') returning id`, [ws, jobId, d.now()])
  return rows.length > 0
}

export async function listJobs(d: Deps, ws: string, limit = 20): Promise<Job[]> {
  return d.sql<Job>(`select * from discovery_jobs where workspace_id = $1 order by created_at desc limit $2`, [ws, Math.min(Math.max(limit, 1), 100)])
}

export async function jobDetail(d: Deps, ws: string, jobId: number): Promise<{ job: Job; candidates: unknown[]; ranked: Ranked[]; excluded: Excluded[] } | null> {
  const job = await loadJob(d, ws, jobId)
  if (!job) return null
  const candidates = await d.sql(
    `select id, source, source_ref, name, area, phone, website, email, status, contact_id, dedupe_key
       from discovery_candidates where workspace_id = $1 and job_id = $2 order by id limit 500`, [ws, jobId])
  const { ranked, excluded } = await rankJob(d, ws, jobId)
  return { job, candidates, ranked, excluded }
}

// A compact, plain report for a tool result or the dashboard.
export function jobLine(job: Job): string {
  const s = (job.stats ?? {}) as Record<string, any>
  const done = Number(s.queries_done ?? 0), total = Number(s.queries_total ?? 0)
  const bits = [
    `Job ${job.id} (${job.status}): ${s.saved ?? 0} saved, ${s.duplicates ?? 0} duplicates, ${s.raw ?? 0} raw results`,
    `queries ${done}/${total || job.query_matrix?.length || 0}`,
  ]
  if (s.ambiguous) bits.push(`${s.ambiguous} name collision${s.ambiguous === 1 ? '' : 's'} to check`)
  if (job.error) bits.push(`note: ${job.error}`)
  return bits.join('; ')
}
