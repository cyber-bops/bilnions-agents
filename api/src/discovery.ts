import type { Deps } from './env'
import {
  normaliseName, normaliseEmail, businessDomain, normalisePhone, phoneSyntax,
  emailVerification, websiteReachable,
} from './verification'
import { neighbourhoodsFor, sayCategory, webSearch, isSocialUrl, emailsIn, phonesIn, type WebFound } from './web-discovery'
import { safeFetch } from './safe-fetch'

// Deterministic, resumable merchant discovery.
//
// The engine never asks a model what it found. It asks, in this order: the
// Overture Maps listings loaded into the `places` table (monthly, see
// api/scripts/import-overture.py), OpenStreetMap where Overture has nothing for
// the area, and, when web search is connected, the web and social pages of each
// neighbourhood (web-discovery.ts: a name comes from the result's own title). It persists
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
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]
// Which servers answered lately, in this worker's memory: the last one that
// worked is asked first, and one that just failed waits a few minutes, so a
// dead mirror costs one timeout, not one per query.
const overpassHealth = new Map<string, { okAt?: number; downUntil?: number }>()
export function overpassOrder(hosts: string[], now = Date.now()): string[] {
  const up = hosts.filter((h) => !((overpassHealth.get(h)?.downUntil ?? 0) > now))
  const down = hosts.filter((h) => !up.includes(h))
  up.sort((a, b) => (overpassHealth.get(b)?.okAt ?? 0) - (overpassHealth.get(a)?.okAt ?? 0))
  return [...up, ...down] // a resting server is still tried last, never skipped outright
}
export function resetOverpassHealth() { overpassHealth.clear() }
const overpassOk = (h: string) => overpassHealth.set(h, { okAt: Date.now() })
const overpassDown = (h: string) => overpassHealth.set(h, { ...overpassHealth.get(h), downUntil: Date.now() + 5 * 60_000 })

export type Query = { category: HealthCategory; area: string; box: [number, number, number, number] }

// One entry of the persisted query plan. The plan is the job's complete,
// bounded list of questions; nothing is dropped from it. Every entry ends in
// exactly one explicit state, so a person can always see what was and was not
// asked and why.
//   pending  not yet answered (or failed and still has attempts left)
//   done     answered and its results persisted
//   split    answered, but the answer hit the provider's result limit, so the
//            area was divided into four sub-queries appended to the plan
//   failed   gave up after MAX_ATTEMPTS provider failures
//   deferred deliberately not run: query budget or max_total reached
export type PlanStatus = 'pending' | 'done' | 'split' | 'failed' | 'deferred'
export type PlanSource = 'overture' | 'osm' | 'web' | 'social'
export type PlanEntry = Query & {
  id: string
  source?: PlanSource     // absent on plans from before web search: OpenStreetMap
  q?: string              // web and social: the search words
  place?: string          // web and social: the neighbourhood searched
  tile?: string
  depth: number
  parent?: string
  status: PlanStatus
  attempts: number
  error?: string
  reason?: string
  found?: number
  inserted?: number
  truncated?: boolean
}

// Plan and execution limits. All are explicit so cost stays bounded.
export const OVERPASS_LIMIT = 200          // elements one Overpass query may return before it counts as truncated
export const MAX_SPLIT_DEPTH = 2           // a dense tile may be divided at most twice (up to 16 sub-tiles)
export const MAX_ATTEMPTS = 3              // provider attempts per plan entry before it is reported as failed
export const PLAN_HARD_CAP = 400           // absolute ceiling on plan entries, including adaptive splits
export const DEFAULT_QUERY_BUDGET = 60     // provider requests per job unless the job says otherwise
export const MAX_QUERY_BUDGET = 120        // ceiling on a job's request budget
export const MAX_QUERIES_PER_ADVANCE = 12  // requests in one invocation (Worker subrequest and time limits)
export const MAX_CONCURRENCY = 3
const LEASE_MS = 90_000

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
  cursor: { next?: number; box?: number[]; provider?: string; max_total?: number; grid?: boolean; max_queries?: number; resolve_attempts?: number }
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

export const DEFAULT_MAX_TOTAL = 300
export function clampMaxTotal(raw: unknown): number {
  const n = Number(raw)
  // a district has a few hundred listed health businesses (Surulere about 230)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_TOTAL
  return Math.min(Math.floor(n), 500)
}

// The area's bounding box [south, north, west, east]: Nominatim first, Photon
// second. Both are free OpenStreetMap services.
export function clampQueryBudget(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_QUERY_BUDGET
  return Math.min(Math.floor(n), MAX_QUERY_BUDGET)
}

// Lagos districts Scout is asked about, as [south, north, west, east]. Looking
// an area up on OpenStreetMap could take 30 seconds (Nominatim, then Photon),
// two areas a minute: the whole start_discovery time limit, before a single
// listing was read. These answer at once; anything else is still looked up.
// Approximate boxes, generous at the edges: the listings inside decide.
const LAGOS_AREAS: Record<string, [number, number, number, number]> = {
  surulere: [6.475, 6.52, 3.325, 3.375], yaba: [6.49, 6.53, 3.365, 3.4], ojuelegba: [6.498, 6.512, 3.358, 3.372],
  ebutemetta: [6.475, 6.5, 3.375, 3.395], mushin: [6.515, 6.545, 3.335, 3.365], lagosisland: [6.445, 6.465, 3.38, 3.41],
  ikoyi: [6.44, 6.47, 3.42, 3.46], victoriaisland: [6.42, 6.44, 3.4, 3.45], lekki: [6.42, 6.47, 3.43, 3.6], ajah: [6.45, 6.49, 3.55, 3.62],
  ikeja: [6.57, 6.63, 3.32, 3.38], maryland: [6.565, 6.585, 3.36, 3.375], gbagada: [6.545, 6.565, 3.375, 3.4], ilupeju: [6.545, 6.565, 3.35, 3.37],
  magodo: [6.6, 6.63, 3.37, 3.4], ogba: [6.62, 6.64, 3.33, 3.35], ojota: [6.58, 6.595, 3.37, 3.385], oshodi: [6.54, 6.565, 3.32, 3.35],
  isolo: [6.52, 6.545, 3.3, 3.335], festac: [6.455, 6.48, 3.27, 3.3], apapa: [6.43, 6.46, 3.35, 3.38], ikorodu: [6.6, 6.65, 3.48, 3.53],
  egbeda: [6.58, 6.605, 3.28, 3.31], agege: [6.61, 6.64, 3.31, 3.34], ikotun: [6.54, 6.565, 3.255, 3.28],
}
// Neighbourhoods searched as their district
const LAGOS_PARTS: Record<string, string> = {
  akoka: 'yaba', sabo: 'yaba', saboyaba: 'yaba', onike: 'yaba', alagomeji: 'yaba', iwaya: 'yaba', jibowu: 'yaba', unilag: 'yaba',
  aguda: 'surulere', itire: 'surulere', lawanson: 'surulere', bodethomas: 'surulere', adeniranogunsanya: 'surulere', ijesha: 'surulere', masha: 'surulere',
  vi: 'victoriaisland', oniru: 'victoriaisland', lekkiphase1: 'lekki', chevron: 'lekki', allenavenue: 'ikeja', opebi: 'ikeja', ikejagra: 'ikeja', alausa: 'ikeja',
  idiaraba: 'mushin', oyingbo: 'ebutemetta',
}
export function knownLagosArea(area: string): [number, number, number, number] | null {
  const k = String(area ?? '').toLowerCase().replace(/\b(lagos|state|nigeria)\b/g, '').replace(/[^a-z0-9]+/g, '')
  return LAGOS_AREAS[k] ?? (LAGOS_PARTS[k] ? LAGOS_AREAS[LAGOS_PARTS[k]] : null)
}

export async function resolveAreaBox(d: Deps, area: string, opts: { fallbackOnUnknown?: boolean } = {}): Promise<{ box: [number, number, number, number]; provider: string; label?: string } | { error: string; unknown?: boolean }> {
  const fallbackOnUnknown = opts.fallbackOnUnknown !== false
  const q = String(area ?? '').trim()
  if (!q) return { error: 'Say which area to search, like "Lekki, Lagos".' }
  const known = knownLagosArea(q)
  if (known) return { box: known, provider: 'lagos_areas', label: q }
  try {
    const r = await d.fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'json', limit: '1', countrycodes: 'ng' })}`, {
      headers: { 'user-agent': OSM_UA, accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (r.ok) {
      const [g] = (await r.json()) as { boundingbox?: string[]; display_name?: string }[]
      if (g?.boundingbox?.length === 4) {
        const [s, n, w, e] = g.boundingbox.map(Number)
        if ([s, n, w, e].every(Number.isFinite)) return { box: [s, n, w, e], provider: 'nominatim', label: g.display_name }
      }
      // Nominatim answered and does not know the place
      if (!fallbackOnUnknown) return { error: `OpenStreetMap does not know an area called "${q}". Try a district and city, like "Lekki, Lagos".`, unknown: true }
    }
  } catch { /* fall through to Photon */ }
  try {
    const r = await d.fetch(`https://photon.komoot.io/api/?${new URLSearchParams({ q: `${q}, Nigeria`, limit: '1' })}`, {
      headers: { 'user-agent': OSM_UA, accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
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

// Split a box into four tiles at the midpoint. Labels are stable so a resumed
// job asks the same questions.
export function tiles(box: [number, number, number, number]): { label: string; box: [number, number, number, number] }[] {
  const [s, n, w, e] = box
  const midLat = (s + n) / 2, midLng = (w + e) / 2
  return [
    { label: 'nw', box: [midLat, n, w, midLng] },
    { label: 'ne', box: [midLat, n, midLng, e] },
    { label: 'sw', box: [s, midLat, w, midLng] },
    { label: 'se', box: [s, midLat, midLng, e] },
  ]
}

// The complete query plan: every requested category for every tile, never
// truncated. Ordering is fair by construction: tile t asks category
// (round + t) mod C in each round, so any prefix of the plan touches every tile
// and as many different categories as possible. A run that stops early (budget,
// provider outage) therefore leaves an even gap, not a missing category or a
// missing corner of the map. The order is deterministic, so a resumed job asks
// the same questions in the same order.
export function buildQueryMatrix(area: string, box: [number, number, number, number], categories: HealthCategory[], grid = false, web = false, overture: 'off' | 'first' | 'only_map' | 'only' = 'off'): PlanEntry[] {
  const cats = [...new Set(categories)]
  // Overture first: it is a local table, answers in milliseconds and lists far
  // more Lagos businesses (with phones) than OpenStreetMap. Where it covers the
  // area ('only_map'), it replaces the OpenStreetMap questions entirely; where it
  // lists plenty ('only'), the per-neighbourhood web searches too: they took
  // dozens of slow calls to add a handful of names. Emails come afterwards,
  // from fill_missing_details reading the businesses' own pages.
  if (overture !== 'off') {
    const rest = overture === 'only' ? [] : buildQueryMatrix(area, box, categories, grid, web).filter((e) => overture === 'first' || e.source !== 'osm')
    const ov: PlanEntry[] = cats.map((category) => ({ id: '', source: 'overture', category, area, box, depth: 0, status: 'pending', attempts: 0 }))
    return [...ov, ...rest].map((e, i) => ({ ...e, id: `q${i}` }))
  }
  const areas = grid ? tiles(box).map((t) => ({ label: `${area} (${t.label})`, tile: t.label, box: t.box })) : [{ label: area, tile: undefined as string | undefined, box }]
  const out: PlanEntry[] = []
  for (let round = 0; round < cats.length; round++) {
    for (let t = 0; t < areas.length; t++) {
      const category = cats[(round + t) % cats.length]
      out.push({ id: `q${out.length}`, source: 'osm', category, area: areas[t].label, box: areas[t].box, tile: areas[t].tile, depth: 0, status: 'pending', attempts: 0 })
    }
  }
  if (!web) return out
  const osm = out.splice(0)
  // the web, neighbourhood by neighbourhood, with the same fair order: every
  // neighbourhood is asked something before any is asked twice
  const { district, places } = neighbourhoodsFor(area)
  const city = /lagos/i.test(area) ? '' : ' Lagos'
  for (let round = 0; round < cats.length; round++) {
    for (let p = 0; p < places.length; p++) {
      const category = cats[(round + p) % cats.length]
      const where = places[p] === district || places[p].toLowerCase().includes(district.toLowerCase()) ? places[p] : `${places[p]}, ${district.replace(/^./, (c) => c.toUpperCase())}`
      out.push({ id: `q${out.length}`, source: 'web', category, q: `${sayCategory(category)} in ${where}${city}`, place: places[p], area, box, depth: 0, status: 'pending', attempts: 0 })
    }
  }
  // public Instagram and Facebook pages: many clinics have no website
  for (const category of cats) {
    out.push({ id: `q${out.length}`, source: 'social', category, q: `${sayCategory(category)} ${area}${city}`, place: area, area, box, depth: 0, status: 'pending', attempts: 0 })
  }
  // web and map questions take turns, web first: the web answers in seconds,
  // and a slow map server must not hold up everything behind it
  const merged: PlanEntry[] = []
  for (let i = 0; i < Math.max(out.length, osm.length); i++) {
    if (out[i]) merged.push(out[i])
    if (osm[i]) merged.push(osm[i])
  }
  return merged.map((e, i) => ({ ...e, id: `q${i}` }))
}

// Plans stored before this version have no per-entry state: entries before the
// cursor were answered, the rest were not. Normalising on load lets a job that
// was in flight continue instead of restarting.
export function normalisePlan(raw: unknown, next = 0): PlanEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.map((e: any, i) => ({
    ...e,
    id: e.id ?? `q${i}`,
    depth: Number.isFinite(e.depth) ? e.depth : 0,
    attempts: Number.isFinite(e.attempts) ? e.attempts : 0,
    status: (['pending', 'done', 'split', 'failed', 'deferred'] as const).includes(e.status) ? e.status : i < next ? 'done' : 'pending',
  }))
}

export function planSummary(plan: PlanEntry[]) {
  const n = (st: PlanStatus) => plan.filter((e) => e.status === st).length
  return {
    total: plan.length, pending: n('pending'), done: n('done'), split: n('split'), failed: n('failed'), deferred: n('deferred'),
    truncated: plan.filter((e) => e.truncated).length,
    complete: plan.length > 0 && plan.every((e) => (e.status === 'done' && !e.truncated) || e.status === 'split'),
  }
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

// The one Overpass implementation. Discovery jobs and the legacy search_places
// tool both call it, so provider order, the operator mirror, error handling,
// normalisation of OSM tags and the result limit are the same in both.
export async function overpassSearch(
  d: Deps,
  category: HealthCategory | HealthCategory[],
  box: [number, number, number, number],
  opts: { limit?: number } = {},
): Promise<{ found: Found[]; provider: string; truncated: boolean } | { error: string }> {
  const [south, north, west, east] = box
  const limit = opts.limit ?? OVERPASS_LIMIT
  const cats = Array.isArray(category) ? category : [category]
  const kinds = [...new Set(cats.flatMap((c) => KIND_RE[c].split('|')))].join('|')
  const b = `${south},${west},${north},${east}`
  const query = `[out:json][timeout:12];(nwr["amenity"~"^(${kinds})$"]["name"](${b});nwr["healthcare"~"^(${kinds})$"]["name"](${b}););out center tags ${limit};`
  let elements: Element[] | null = null
  let provider = ''
  // An operator can point discovery at a working mirror without a deploy.
  // at most two servers per question, 15s each: a dead mirror costs seconds, not minutes
  const hosts = [...(d.env.OVERPASS_URL ? [d.env.OVERPASS_URL] : []), ...overpassOrder(OVERPASS)].slice(0, 2)
  for (const host of hosts) {
    try {
      const r = await d.fetch(host, {
        method: 'POST',
        headers: { 'user-agent': OSM_UA, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(15_000),
      })
      if (!r.ok) { overpassDown(host); continue }
      const body = JSON.parse(await r.text()) as { elements?: Element[]; remark?: string }
      if (!Array.isArray(body.elements)) { overpassDown(host); continue }
      if (!body.elements.length && body.remark) { overpassDown(host); continue } // gave up: busy or timed out
      elements = body.elements
      provider = host
      overpassOk(host)
      break
    } catch { overpassDown(host) /* not answering, or not data */ }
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
  // The server returns at most `limit` elements. Reaching it means there may be
  // more in this box than we were given.
  return { found, provider, truncated: elements.length >= limit }
}

// --- Overture Maps (the places table) --------------------------------------

// Enough Overture listings in an area that searching the web for more is not worth the wait
export const OVERTURE_PLENTY = 20
export const PLACES_LIMIT = 400 // rows one places question may return before the box is divided

// How many listed places fall in a box; 0 when the table is missing or empty.
export async function placesInBox(d: Deps, box: [number, number, number, number]): Promise<number> {
  const [s, n, w, e] = box
  try {
    const [r] = await d.sql<{ n: number }>(`select count(*)::int n from places where lat between $1 and $2 and lng between $3 and $4`, [s, n, w, e])
    return Number(r?.n ?? 0)
  } catch { return 0 } // table not migrated yet: Overture is simply not available
}

// The newest Overture release loaded, for reports and notes.
export async function placesRelease(d: Deps): Promise<string | null> {
  try {
    const [r] = await d.sql<{ release: string }>(`select release from places_imports where finished_at is not null and error is null order by finished_at desc limit 1`)
    return r?.release ?? null
  } catch { return null }
}

const placeCats = (c: HealthCategory | HealthCategory[]) => [...new Set((Array.isArray(c) ? c : [c]).map((x) => (x === 'doctors' ? 'clinic' : x)))]

// Overture listings in a box, best listings first. Same Found shape as the
// map and web sources, so deduplication and saving are shared.
export async function placesSearch(d: Deps, category: HealthCategory | HealthCategory[], box: [number, number, number, number], opts: { limit?: number } = {}): Promise<{ found: Found[]; provider: string; truncated: boolean } | { error: string }> {
  const [s, n, w, e] = box
  const limit = opts.limit ?? PLACES_LIMIT
  let rows: { id: string; name: string; category: string; address: string | null; locality: string | null; phone: string | null; phone2: string | null; email: string | null; website: string | null; socials: unknown; lat: number; lng: number; confidence: number | null; release: string }[]
  try {
    rows = await d.sql(
      `select id, name, category, address, locality, phone, phone2, email, website, socials, lat, lng, confidence, release
         from places where category = any($1::text[]) and lat between $2 and $3 and lng between $4 and $5
        order by confidence desc nulls last, id limit $6`, [placeCats(category), s, n, w, e, limit + 1])
  } catch {
    return { error: 'The Overture listings are not loaded yet (run the Overture places import).' }
  }
  const found: Found[] = rows.slice(0, limit).map((r) => {
    const socials = Array.isArray(r.socials) ? (r.socials as string[]) : []
    return {
      source_ref: `overture:${r.id}`,
      name: r.name,
      address: r.address ?? undefined,
      area: r.locality && !/^(lagos|lagos state|nigeria)$/i.test(r.locality) ? r.locality : undefined,
      phone: r.phone ?? undefined,
      website: r.website ?? socials.find((x) => /instagram|facebook/i.test(x)) ?? undefined,
      email: r.email ?? undefined,
      lat: Number(r.lat), lng: Number(r.lng),
      raw: { overture_id: r.id, category: r.category, phone2: r.phone2, socials, confidence: r.confidence, release: r.release },
    }
  })
  return { found, provider: 'overture', truncated: rows.length > limit }
}

const webToFound = (w: WebFound): Found => ({ source_ref: w.source_ref, name: w.name, area: w.area, website: w.website, email: w.email, phone: w.phone, raw: w.raw })

// --- one definition of "the same business" ---------------------------------
//
// Used by the discovery engine (against saved contacts) and by search_places
// (within one result set and against saved contacts). Merging two different
// businesses is worse than keeping a duplicate, so the rules are conservative:
//  * an exact provider id (OSM element, Google place) is the same place;
//  * a shared email, phone or website domain counts only when the names are
//    compatible (equal, or one contains the other), because chains and
//    switchboards share them across branches;
//  * a shared social page or free mailbox domain is never an identity;
//  * the same name counts only when the area matches, or when both records
//    have coordinates that are close together.
// Two same-name records with no area and no coordinates are kept apart.

export type MatchKey = {
  place?: string | null
  email: string | null
  domain: string | null
  phone: string | null
  name: string | null
  area: string
  lat?: number | null
  lng?: number | null
}

export function matchKey(c: { source_ref?: string | null; place_id?: string | null; name?: string | null; email?: string | null; phone?: string | null; website?: string | null; area?: string | null; address?: string | null; lat?: number | null; lng?: number | null }): MatchKey {
  const email = normaliseEmail(c.email)
  return {
    place: c.place_id ?? c.source_ref ?? null,
    email,
    domain: businessDomain(c.website) ?? (email ? businessDomain(email.split('@')[1]) : null),
    phone: normalisePhone(c.phone),
    name: normaliseName(c.name),
    area: String(c.area ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
    lat: c.lat ?? null,
    lng: c.lng ?? null,
  }
}

export const normaliseKey = (x: string | null | undefined) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')

export function nameCompatible(a: string | null, b: string | null): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  return short.length >= 6 && long.includes(short)
}

const NEAR = 0.0014   // about 150 m
const SAME_AREA = 0.01 // about 1 km: same-named places farther apart are different places
const have = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n)
function apart(a: MatchKey, b: MatchKey): number | null {
  if (!have(a.lat) || !have(a.lng) || !have(b.lat) || !have(b.lng)) return null
  return Math.max(Math.abs(a.lat - b.lat), Math.abs(a.lng - b.lng))
}

export type MatchReason = 'place' | 'email' | 'domain' | 'phone' | 'name_area' | 'name_near'
const RANK: MatchReason[] = ['place', 'email', 'domain', 'phone', 'name_area', 'name_near']

export function sameBusiness(a: MatchKey, b: MatchKey): MatchReason | null {
  if (a.place && b.place && a.place === b.place) return 'place'
  const dist = apart(a, b)
  const compatible = nameCompatible(a.name, b.name) || (dist !== null && dist <= NEAR && !!a.name && !!b.name && a.name === b.name)
  if (a.email && a.email === b.email && compatible) return 'email'
  if (a.domain && a.domain === b.domain && compatible) return 'domain'
  if (a.phone && a.phone === b.phone && compatible) return 'phone'
  if (a.name && a.name === b.name) {
    if (dist !== null && dist <= NEAR) return 'name_near'
    if (a.area && a.area === b.area && (dist === null || dist <= SAME_AREA)) return 'name_area'
  }
  return null
}

// The best match among already-known records, by the strength of the reason.
export function bestMatch<T extends { key: MatchKey }>(rows: T[], k: MatchKey): { row: T; by: MatchReason } | null {
  let best: { row: T; by: MatchReason } | null = null
  for (const row of rows) {
    const by = sameBusiness(k, row.key)
    if (by && (!best || RANK.indexOf(by) < RANK.indexOf(best.by))) best = { row, by }
  }
  return best
}

// Drop true duplicates from one provider result set, keeping the first of each
// group. Different businesses that merely share a name are kept.
export function dedupeFound(items: Found[]): { unique: Found[]; duplicates: number } {
  const unique: { f: Found; key: MatchKey }[] = []
  let duplicates = 0
  for (const f of items) {
    const key = matchKey(f)
    if (unique.some((u) => sameBusiness(key, u.key))) { duplicates++; continue }
    unique.push({ f, key })
  }
  return { unique: unique.map((u) => u.f), duplicates }
}

// Saved contacts that match each found record, in one round trip (the Worker
// has a small subrequest allowance, so this must not be one query per record).
export async function knownContacts(d: Deps, ws: string, found: Found[]): Promise<Map<number, number>> {
  const keys = found.map(matchKey)
  const places = keys.map((k) => k.place).filter((x): x is string => !!x)
  const emails = keys.map((k) => k.email).filter((x): x is string => !!x)
  const domains = keys.map((k) => k.domain).filter((x): x is string => !!x)
  const phones = keys.map((k) => k.phone).filter((x): x is string => !!x)
  const names = keys.map((k) => k.name).filter((x): x is string => !!x)
  const rows = await d.sql<{ id: number; place_id: string | null; email: string | null; normalised_domain: string | null; normalised_phone: string | null; normalised_name: string | null; area: string | null; lat: number | null; lng: number | null }>(
    `select c.id, c.place_id, c.email, c.normalised_domain, c.normalised_phone, c.normalised_name, c.area, dc.lat, dc.lng
       from contacts c
       left join lateral (select lat, lng from discovery_candidates x where x.contact_id = c.id and x.lat is not null order by x.id limit 1) dc on true
      where c.workspace_id = $1 and (c.place_id = any($2) or lower(c.email) = any($3) or c.normalised_domain = any($4) or c.normalised_phone = any($5) or c.normalised_name = any($6))
      limit 500`, [ws, places, emails, domains, phones, names])
  const known = rows.map((r) => ({ id: Number(r.id), key: {
    place: r.place_id, email: normaliseEmail(r.email), domain: businessDomain(r.normalised_domain), phone: r.normalised_phone, name: r.normalised_name,
    area: String(r.area ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), lat: r.lat, lng: r.lng } as MatchKey }))
  const out = new Map<number, number>()
  keys.forEach((k, i) => { const m = bestMatch(known, k); if (m) out.set(i, m.row.id) })
  return out
}

// --- jobs ------------------------------------------------------------------

export async function createJob(d: Deps, ws: string, input: {
  kind: string
  objective?: string
  area: string
  categories?: unknown
  max_total?: unknown
  max_queries?: unknown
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
      JSON.stringify({ next: 0, max_total: clampMaxTotal(input.max_total), grid: !!input.grid, max_queries: clampQueryBudget(input.max_queries) }),
      JSON.stringify({ raw: 0, duplicates: 0, saved: 0, queries_done: 0, queries_total: 0, failed_queries: [], ambiguous: 0, excluded: 0 }), key])
  return row
}

async function loadJob(d: Deps, ws: string, jobId: number): Promise<Job | null> {
  const [j] = await d.sql<Job>(`select * from discovery_jobs where workspace_id = $1 and id = $2`, [ws, jobId])
  return j ?? null
}

// Raised when this worker no longer owns the job: it was cancelled, or its
// lease expired and another worker took over. The stale worker stops without
// writing anything further.
class LeaseLost extends Error {}

// Take the job for one advance. Succeeds only if nobody else holds an unexpired
// lease. A worker that crashed leaves a lease that simply expires.
async function claimJob(d: Deps, ws: string, jobId: number, owner: string): Promise<boolean> {
  const now = d.now()
  const rows = await d.sql(
    `update discovery_jobs set lease_owner = $3, lease_until = $4::timestamptz
      where workspace_id = $1 and id = $2 and status in ('queued', 'running', 'paused')
        and (lease_until is null or lease_until < $5::timestamptz or lease_owner = $3)
      returning id`, [ws, jobId, owner, new Date(now.getTime() + LEASE_MS), now])
  return rows.length > 0
}

async function releaseJob(d: Deps, ws: string, jobId: number, owner: string): Promise<void> {
  await d.sql(`update discovery_jobs set lease_owner = null, lease_until = null where workspace_id = $1 and id = $2 and lease_owner = $3`, [ws, jobId, owner])
}

// Every write is fenced by the lease and renews it (this is the heartbeat). A
// write that matches no row means the job was cancelled or taken over.
async function saveJob(d: Deps, ws: string, job: Job, owner: string, release = false): Promise<void> {
  const now = d.now()
  const rows = await d.sql(
    `update discovery_jobs set status = $3, query_matrix = $4::jsonb, cursor = $5::jsonb, stats = $6::jsonb,
            error = $7, updated_at = $8::timestamptz,
            lease_owner = case when $10 then null else lease_owner end,
            lease_until = case when $10 then null else $9::timestamptz end,
            started_at = coalesce(started_at, case when $3 = 'running' then $8::timestamptz end),
            finished_at = case when $3 in ('done', 'failed', 'cancelled') then coalesce(finished_at, $8::timestamptz) else finished_at end
      where workspace_id = $1 and id = $2 and lease_owner = $11 and status <> 'cancelled'
      returning id`,
    [ws, job.id, job.status, JSON.stringify(job.query_matrix), JSON.stringify(job.cursor), JSON.stringify(job.stats), job.error, now,
      new Date(now.getTime() + LEASE_MS), release, owner])
  if (!rows.length) throw new LeaseLost()
}

// --- persistence -----------------------------------------------------------

function normaliseCandidate(c: { name?: string | null; email?: string | null; phone?: string | null; website?: string | null; area?: string | null; address?: string | null; source_ref?: string | null }) {
  const k = matchKey(c)
  // Strongest available signal first. Name plus area is the weakest, and only
  // merges within the same area. A social page or free mailbox is not a key.
  const dedupe_key = c.source_ref ? `ref:${c.source_ref}`
    : k.email ? `email:${k.email}`
      : k.domain ? `domain:${k.domain}`
        : k.phone ? `phone:${k.phone}`
          : k.name ? `name:${k.name}|${k.area}` : null
  return { email: k.email, domain: k.domain, phone: k.phone, name: k.name, area: k.area, dedupe_key }
}

// Listings (Overture, the map, Google) are saved in bulk: a handful of SQL
// statements for a whole batch, whatever its size. Each statement is a Worker
// subrequest and a Worker has about a thousand per invocation, so saving 270
// Surulere listings one by one (six to ten statements each) ran out part way
// and nothing was recorded. The rules are the same as for one candidate: the
// same place, email, phone, domain or name-and-location as a saved contact (or
// as an earlier listing in the batch) is a duplicate; a duplicate fills the
// contact's empty phone and website; everything else is a new contact.
export const BULK_PROMOTE = 250
type Cand = {
  id: number; source: string; source_ref: string | null; name: string | null; address: string | null; area: string | null
  phone: string | null; website: string | null; email: string | null; lat: number | null; lng: number | null
  normalised_name: string | null; normalised_domain: string | null; normalised_phone: string | null; dedupe_key: string | null; raw: Record<string, unknown>
}
async function promoteListed(d: Deps, ws: string, job: Job, limit: number): Promise<{ saved: number; duplicates: number; ambiguous: number }> {
  if (limit <= 0) return { saved: 0, duplicates: 0, ambiguous: 0 }
  const rows = await d.sql<Cand>(
    `select id, source, source_ref, name, address, area, phone, website, email, lat, lng,
            normalised_name, normalised_domain, normalised_phone, dedupe_key, raw
       from discovery_candidates where workspace_id = $1 and job_id = $2 and status = 'new' and source in ('overture', 'osm', 'google') and source_ref is not null
      order by id limit $3`, [ws, job.id, limit])
  if (!rows.length) return { saved: 0, duplicates: 0, ambiguous: 0 }
  const found: Found[] = rows.map((c) => ({ source_ref: c.source_ref!, name: c.name ?? '', address: c.address ?? undefined, area: c.area ?? undefined,
    phone: c.phone ?? undefined, website: c.website ?? undefined, email: c.email ?? undefined, lat: c.lat ?? undefined, lng: c.lng ?? undefined, raw: c.raw }))
  const keys = found.map(matchKey)
  // 1. saved contacts that are the same business (one statement)
  const known = await knownContacts(d, ws, found)
  // 2. within one job, the same name from a different source is the same business (one statement)
  const names = [...new Set(rows.map((r) => r.normalised_name).filter((x): x is string => !!x))]
  const inJob = names.length ? await d.sql<{ id: number; normalised_name: string; source: string }>(
    `select id, normalised_name, source from contacts where workspace_id = $1 and discovery_job_id = $2 and normalised_name = any($3::text[])`, [ws, job.id, names]) : []
  const target: (number | null)[] = rows.map((c, i) => {
    const k = known.get(i)
    if (k) return Number(k)
    const same = inJob.filter((x) => x.normalised_name === c.normalised_name)
    return same.length === 1 && same[0].source !== c.source ? Number(same[0].id) : null
  })
  // 3. the same business twice in this batch: the later one follows the earlier
  const follows: (number | null)[] = rows.map(() => null)
  for (let i = 0; i < rows.length; i++) {
    if (target[i]) continue
    for (let j = 0; j < i; j++) if (!follows[j] && sameBusiness(keys[i], keys[j])) { follows[i] = j; break }
  }
  // same name, not provably the same place: both kept, and flagged (against saved contacts, or an earlier listing in this batch)
  const ambiguous = rows.filter((c, i) => !target[i] && follows[i] === null && c.normalised_name &&
    (inJob.some((x) => x.normalised_name === c.normalised_name) || rows.some((o, j) => j < i && !target[j] && follows[j] === null && o.normalised_name === c.normalised_name))).length
  // 4. new contacts, in one statement
  const fresh = rows.map((c, i) => ({ c, i })).filter(({ i }) => !target[i] && follows[i] === null)
  const payload = fresh.map(({ c, i }) => {
    const k = keys[i]
    return { business: String(c.name ?? 'Unknown business').slice(0, 200), email: k.email, email_source: k.email ? c.source : null, phone: c.phone,
      area: c.area ?? (c.source === 'overture' ? job.area : c.address) ?? null, website: c.website, place_id: c.source_ref, source: c.source,
      nn: k.name, nd: k.domain, np: k.phone, es: k.email ? 'syntax_valid' : 'unknown', ps: k.phone ? 'syntax_valid' : 'unknown', wst: c.website ? 'found' : 'unknown' }
  })
  const inserted = payload.length ? await d.sql<{ id: number; place_id: string }>(
    `insert into contacts (workspace_id, business, email, email_source, phone, area, website, place_id, source,
                           normalised_name, normalised_domain, normalised_phone, email_status, phone_status, website_status, discovery_job_id)
     select $1, x.business, x.email, x.email_source, x.phone, x.area, x.website, x.place_id, x.source, x.nn, x.nd, x.np, x.es, x.ps, x.wst, $2
       from jsonb_to_recordset($3::jsonb) as x(business text, email text, email_source text, phone text, area text, website text, place_id text, source text,
                                               nn text, nd text, np text, es text, ps text, wst text)
     on conflict do nothing returning id, place_id`, [ws, job.id, JSON.stringify(payload)]) : []
  const newIds = new Map(inserted.map((r) => [r.place_id, Number(r.id)]))
  // a unique index refused some (that place or email is already saved): find them (one statement)
  const refused = fresh.filter(({ c }) => !newIds.has(c.source_ref!))
  const already = refused.length ? await d.sql<{ id: number; place_id: string | null; email: string | null }>(
    `select id, place_id, lower(email) email from contacts where workspace_id = $1 and (place_id = any($2::text[]) or lower(email) = any($3::text[]))`,
    [ws, refused.map(({ c }) => c.source_ref!), refused.map(({ i }) => keys[i].email).filter(Boolean)]) : []
  const contactOf: (number | null)[] = rows.map(() => null)
  let saved = 0, duplicates = 0
  for (let i = 0; i < rows.length; i++) {
    if (target[i]) { contactOf[i] = target[i]; continue }
    if (follows[i] !== null) continue
    const id = newIds.get(rows[i].source_ref!)
    if (id) { contactOf[i] = id; saved++; continue }
    const ex = already.find((r) => r.place_id === rows[i].source_ref || (keys[i].email && r.email === keys[i].email))
    contactOf[i] = ex ? Number(ex.id) : null
  }
  for (let i = 0; i < rows.length; i++) if (follows[i] !== null) contactOf[i] = contactOf[follows[i]!]
  // 5. candidates marked saved or duplicate (one statement)
  const marks = rows.map((c, i) => ({ id: Number(c.id), cid: contactOf[i], st: newIds.get(c.source_ref!) === contactOf[i] && contactOf[i] && !target[i] && follows[i] === null ? 'saved' : 'duplicate' }))
  duplicates = marks.filter((m) => m.st === 'duplicate').length
  await d.sql(
    `update discovery_candidates x set contact_id = y.cid, status = y.st, updated_at = $3
       from jsonb_to_recordset($2::jsonb) as y(id bigint, cid bigint, st text) where x.workspace_id = $1 and x.id = y.id`, [ws, JSON.stringify(marks), d.now()])
  // 6. duplicates fill the saved contact's empty phone and website, and say where from (two statements)
  const fills = rows.map((c, i) => ({ c, cid: contactOf[i], st: marks[i].st })).filter((x) => x.st === 'duplicate' && x.cid && (x.c.phone || x.c.website))
  if (fills.length) {
    const filled = await d.sql<{ id: number; phone_was: string | null; website_was: string | null; phone: string | null; website: string | null }>(
      `with y as (select distinct on (cid) * from jsonb_to_recordset($2::jsonb) as y(cid bigint, phone text, np text, website text) order by cid),
            before as (select c.id, c.phone phone_was, c.website website_was from contacts c join y on y.cid = c.id where c.workspace_id = $1)
       update contacts c set phone = coalesce(c.phone, y.phone), normalised_phone = coalesce(c.normalised_phone, y.np), website = coalesce(c.website, y.website)
         from y, before b where c.workspace_id = $1 and c.id = y.cid and b.id = c.id and ((c.phone is null and y.phone is not null) or (c.website is null and y.website is not null))
       returning c.id, b.phone_was, b.website_was, c.phone, c.website`,
      [ws, JSON.stringify(fills.map((f) => ({ cid: f.cid, phone: f.c.phone, np: normalisePhone(f.c.phone), website: f.c.website })))])
    const ev = filled.flatMap((r) => {
      const src = fills.find((f) => f.cid === Number(r.id))!.c
      return [!r.phone_was && r.phone ? { cid: r.id, field: 'phone', value: r.phone, source: src.source } : null,
        !r.website_was && r.website ? { cid: r.id, field: 'website', value: r.website, source: src.source } : null].filter(Boolean)
    })
    if (ev.length) await d.sql(
      `insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified)
       select $1, y.cid, y.field, left(y.value, 500), y.source, null, 'listing', 0.6, false from jsonb_to_recordset($2::jsonb) as y(cid bigint, field text, value text, source text)`,
      [ws, JSON.stringify(ev)])
  }
  // 7. evidence for the new contacts (one statement)
  const ev = rows.flatMap((c, i) => {
    const id = newIds.get(c.source_ref!)
    if (!id || contactOf[i] !== id || follows[i] !== null || target[i]) return []
    return ([['business', c.name], ['email', keys[i].email], ['phone', c.phone], ['website', c.website], ['address', c.area ?? c.address]] as [string, string | null][])
      .filter(([, v]) => v).map(([field, value]) => ({ cid: id, field, value: String(value).slice(0, 500), source: c.source }))
  })
  if (ev.length) await d.sql(
    `insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified)
     select $1, y.cid, y.field, y.value, y.source, null, 'listing', 0.6, false from jsonb_to_recordset($2::jsonb) as y(cid bigint, field text, value text, source text)`,
    [ws, JSON.stringify(ev)])
  return { saved, duplicates, ambiguous }
}

async function promote(d: Deps, ws: string, job: Job, limit: number): Promise<{ saved: number; duplicates: number; ambiguous: number }> {
  const rows = await d.sql<{
    id: number; source: string; source_ref: string | null; name: string | null; address: string | null; area: string | null
    phone: string | null; website: string | null; email: string | null; lat: number | null; lng: number | null
    normalised_name: string | null; normalised_domain: string | null; normalised_phone: string | null; dedupe_key: string | null; raw: Record<string, unknown>
  }>(
    `select id, source, source_ref, name, address, area, phone, website, email, lat, lng,
            normalised_name, normalised_domain, normalised_phone, dedupe_key, raw
       from discovery_candidates where workspace_id = $1 and job_id = $2 and status = 'new' and source not in ('overture', 'osm', 'google')
      order by id limit $3`, [ws, job.id, limit])
  let saved = 0, duplicates = 0, ambiguous = 0
  for (const c of rows) {
    const k = matchKey(c)
    const place = c.source === 'osm' || c.source === 'google' || c.source === 'overture' ? c.source_ref : null

    // Saved contacts that share any key with this candidate; the shared
    // matcher decides which, if any, is the same business.
    const known = await d.sql<{ id: number; place_id: string | null; email: string | null; normalised_domain: string | null; normalised_phone: string | null; normalised_name: string | null; area: string | null; lat: number | null; lng: number | null }>(
      `select c.id, c.place_id, c.email, c.normalised_domain, c.normalised_phone, c.normalised_name, c.area, dc.lat, dc.lng
         from contacts c
         left join lateral (select lat, lng from discovery_candidates x where x.contact_id = c.id and x.lat is not null order by x.id limit 1) dc on true
        where c.workspace_id = $1 and (
          ($2::text is not null and c.place_id = $2) or
          ($3::text is not null and lower(c.email) = $3) or
          ($4::text is not null and c.normalised_domain = $4) or
          ($5::text is not null and c.normalised_phone = $5) or
          ($6::text is not null and c.normalised_name = $6)
        ) order by c.id limit 100`,
      [ws, place, k.email, k.domain, k.phone, k.name])
    const match = bestMatch(known.map((r) => ({ id: Number(r.id), key: {
      place: r.place_id, email: normaliseEmail(r.email), domain: businessDomain(r.normalised_domain), phone: r.normalised_phone, name: r.normalised_name,
      area: String(r.area ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), lat: r.lat, lng: r.lng } as MatchKey })), { ...k, place })
    // Within one job (one district), the same name found by a *different* source
    // (the map, then a web or social page) is the same business: sources say the
    // area differently, so the name+area rule would keep them apart. Two results
    // from the same source with the same name stay apart, as everywhere else.
    let sameJob: { id: number } | undefined
    if (!match && k.name) {
      ;[sameJob] = await d.sql<{ id: number }>(
        `select id from contacts where workspace_id = $1 and discovery_job_id = $2 and normalised_name = $3 and source <> $4
           and (select count(*) from contacts x where x.workspace_id = $1 and x.discovery_job_id = $2 and x.normalised_name = $3) = 1
         order by id limit 1`, [ws, job.id, k.name, c.source])
    }
    const into = match ? match.row.id : sameJob?.id
    if (into) {
      await d.sql(`update discovery_candidates set contact_id = $3, status = 'duplicate', updated_at = $4 where workspace_id = $1 and id = $2`, [ws, c.id, into, d.now()])
      await fillMissing(d, ws, into, c, k)
      duplicates++
      continue
    }
    // Same normalised name but not provably the same place: keep both and flag it.
    if (k.name && known.some((r) => r.normalised_name === k.name)) ambiguous++
    const status = {
      email: k.email ? 'syntax_valid' : 'unknown',
      phone: k.phone ? 'syntax_valid' : 'unknown',
      website: c.website ? 'found' : 'unknown',
    }
    const inserted = await d.sql<{ id: number }>(
      `insert into contacts (workspace_id, business, email, email_source, phone, area, website, place_id, source,
                             normalised_name, normalised_domain, normalised_phone, email_status, phone_status, website_status, discovery_job_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       on conflict do nothing returning id`,
      [ws, String(c.name ?? 'Unknown business').slice(0, 200), k.email, k.email ? c.source : null, c.phone ?? null, c.area ?? (c.source === 'overture' ? job.area : c.address) ?? null,
        c.website ?? null, place, c.source, k.name, k.domain, k.phone, status.email, status.phone, status.website, job.id])
    if (!inserted.length) {
      // a unique index (same email or place id) refused it: that contact exists
      const [ex] = await d.sql<{ id: number }>(
        `select id from contacts where workspace_id = $1 and (($2::text is not null and lower(email) = $2) or ($3::text is not null and place_id = $3)) limit 1`,
        [ws, k.email, place])
      if (ex) await d.sql(`update discovery_candidates set contact_id = $3, status = 'duplicate', updated_at = $4 where workspace_id = $1 and id = $2`, [ws, c.id, ex.id, d.now()])
      duplicates++
      continue
    }
    const contactId = inserted[0].id
    await d.sql(`update discovery_candidates set contact_id = $3, status = 'saved', updated_at = $4 where workspace_id = $1 and id = $2`, [ws, c.id, contactId, d.now()])
    const evidence: [string, string | null][] = [
      ['business', c.name], ['email', k.email], ['phone', c.phone], ['website', c.website], ['address', c.area ?? c.address],
    ]
    for (const [field, value] of evidence) {
      if (!value) continue
      await d.sql(
        `insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified)
         values ($1, $2, $3, $4, $5, $7, 'listing', $6, false)`,
        [ws, contactId, field, String(value).slice(0, 500), c.source, c.source === 'manual' ? 0.4 : 0.6, typeof c.raw?.url === 'string' ? c.raw.url : null])
    }
    saved++
  }
  return { saved, duplicates, ambiguous }
}

// A duplicate may still know something the saved contact does not (the map has
// the phone, the clinic's Instagram has the email). Fill only empty fields,
// never overwrite, and record where each value came from.
async function fillMissing(d: Deps, ws: string, contactId: number, c: { source: string; phone: string | null; website: string | null; raw: Record<string, unknown> }, k: MatchKey) {
  const [ct] = await d.sql<{ email: string | null; phone: string | null; website: string | null }>(`select email, phone, website from contacts where workspace_id = $1 and id = $2`, [ws, contactId])
  if (!ct) return
  const add: [string, string][] = []
  if (!ct.email && k.email) {
    const [taken] = await d.sql(`select 1 from contacts where workspace_id = $1 and lower(email) = $2 and id <> $3`, [ws, k.email, contactId])
    if (!taken) add.push(['email', k.email])
  }
  if (!ct.phone && c.phone) add.push(['phone', c.phone])
  if (!ct.website && c.website) add.push(['website', c.website])
  if (!add.length) return
  const v = Object.fromEntries(add)
  await d.sql(
    `update contacts set email = coalesce(email, $3), email_source = case when email is null and $3::text is not null then $6 else email_source end,
            email_status = case when email is null and $3::text is not null then 'syntax_valid' else email_status end,
            phone = coalesce(phone, $4), normalised_phone = coalesce(normalised_phone, $7), website = coalesce(website, $5),
            last_verified_at = case when email is null and $3::text is not null then null else last_verified_at end
      where workspace_id = $1 and id = $2`,
    [ws, contactId, v.email ?? null, v.phone ?? null, v.website ?? null, c.source, k.phone])
  for (const [field, value] of add) {
    await d.sql(
      `insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified)
       values ($1, $2, $3, $4, $5, $6, 'listing', 0.6, false)`,
      [ws, contactId, field, value.slice(0, 500), c.source, typeof c.raw?.url === 'string' ? c.raw.url : null])
  }
}

// Stage 04: read a bounded batch of saved businesses' own pages for a public
// email and phone. A website's home, contact and about pages are read at once
// through the safe fetcher; a social page is read through Tavily Extract (the
// platforms refuse plain requests). Each found value keeps its page as
// evidence. A page that gives nothing is still marked read.
const PAGES = ['/', '/contact', '/contact-us', '/about']
export async function enrichSome(d: Deps, ws: string, job: Job, limit: number): Promise<{ read: number; emails: number; phones: number }> {
  const rows = await d.sql<{ id: number; website: string; phone: string | null }>(
    `select id, website, phone from contacts
      where workspace_id = $1 and discovery_job_id = $2 and email is null and website is not null and enriched_at is null
      order by id limit $3`, [ws, job.id, limit])
  return readPages(d, ws, rows)
}

// The same page reading for any saved contacts (fill_missing_details), not
// only one job's: those without an email whose website has not been read yet.
export async function enrichContacts(d: Deps, ws: string, ids: number[], limit: number): Promise<{ read: number; emails: number; phones: number }> {
  if (!ids.length || limit <= 0) return { read: 0, emails: 0, phones: 0 }
  const rows = await d.sql<{ id: number; website: string; phone: string | null }>(
    `select id, website, phone from contacts
      where workspace_id = $1 and id = any($2::bigint[]) and email is null and website is not null and enriched_at is null
      order by id limit $3`, [ws, ids, limit])
  return readPages(d, ws, rows)
}

async function readPages(d: Deps, ws: string, rows: { id: number; website: string; phone: string | null }[]): Promise<{ read: number; emails: number; phones: number }> {
  let emails = 0, phones = 0
  await Promise.all(rows.map(async (ct) => {
    let text = '', from = ct.website, source = 'website'
    try {
      if (isSocialUrl(ct.website)) {
        source = 'social'
        if (d.env.TAVILY_API_KEY) {
          const r = await d.fetch('https://api.tavily.com/extract', {
            method: 'POST', headers: { authorization: `Bearer ${d.env.TAVILY_API_KEY}`, 'content-type': 'application/json' },
            body: JSON.stringify({ urls: [ct.website] }), signal: AbortSignal.timeout(20_000),
          })
          if (r.ok) text = String(((await r.json()) as { results?: { raw_content?: string }[] }).results?.[0]?.raw_content ?? '')
        }
      } else {
        const base = new URL(/^https?:\/\//i.test(ct.website) ? ct.website : `https://${ct.website}`)
        const got = await Promise.all(PAGES.map((p) => safeFetch(d, new URL(p, base).toString(), { timeoutMs: 7000 })))
        const okPages = got.filter((g) => g.ok) as Extract<Awaited<ReturnType<typeof safeFetch>>, { ok: true }>[]
        // a page that says where to write, first
        okPages.sort((a, b) => Number(/contact/i.test(b.url)) - Number(/contact/i.test(a.url)))
        text = okPages.map((g) => g.body.slice(0, 200_000)).join('\n')
        from = okPages.find((g) => emailsIn(g.body).length)?.url ?? okPages[0]?.url ?? ct.website
      }
    } catch { /* unreadable: marked read below, nothing found */ }
    const site = businessDomain(ct.website)
    const found = emailsIn(text)
    // the business's own domain first, then any other address on its own page
    const email = found.find((e) => site && e.endsWith(`@${site}`)) ?? found[0] ?? null
    const phone = !ct.phone ? phonesIn(text.replace(/<[^>]+>/g, ' '))[0] ?? null : null
    let taken = false
    if (email) [taken] = (await d.sql(`select 1 from contacts where workspace_id = $1 and lower(email) = $2 and id <> $3`, [ws, email, ct.id])).map(() => true)
    const useEmail = email && !taken ? email : null
    await d.sql(
      `update contacts set enriched_at = $3,
              email = coalesce(email, $4), email_source = case when email is null and $4::text is not null then $6 else email_source end,
              email_status = case when email is null and $4::text is not null then 'syntax_valid' else email_status end,
              normalised_domain = coalesce(normalised_domain, $7),
              last_verified_at = case when email is null and $4::text is not null then null else last_verified_at end,
              phone = coalesce(phone, $5), normalised_phone = coalesce(normalised_phone, $8)
        where workspace_id = $1 and id = $2`,
      [ws, ct.id, d.now(), useEmail, phone, source, useEmail ? businessDomain(useEmail.split('@')[1]) : null, phone ? normalisePhone(phone) : null])
    for (const [field, value] of [['email', useEmail], ['phone', phone]] as const) {
      if (!value) continue
      await d.sql(
        `insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified)
         values ($1, $2, $3, $4, $5, $6, 'page_read', 0.7, false)`, [ws, ct.id, field, value, source, from])
    }
    if (useEmail) emails++
    if (phone) phones++
  }))
  return { read: rows.length, emails, phones }
}

// Fill saved contacts' missing phone, website and email from the Overture
// listing of the same business. The listing must be the same place: the same
// Overture id, the same phone, or the same name with the location agreeing
// (within about 1.5 km, or the contact's area named in the listing's address).
// A name shared by several listings with nothing to tell them apart is left
// alone: a wrong number is worse than none.
export async function fillFromPlaces(d: Deps, ws: string, ids: number[]): Promise<{ matched: number; filled: { id: number; business: string; fields: string[] }[] }> {
  if (!ids.length) return { matched: 0, filled: [] }
  const cts = await d.sql<{ id: number; business: string; place_id: string | null; email: string | null; phone: string | null; website: string | null; area: string | null; normalised_phone: string | null; lat: number | null; lng: number | null }>(
    `select c.id, c.business, c.place_id, c.email, c.phone, c.website, c.area, c.normalised_phone, dc.lat, dc.lng
       from contacts c
       left join lateral (select lat, lng from discovery_candidates x where x.contact_id = c.id and x.lat is not null order by x.id limit 1) dc on true
      where c.workspace_id = $1 and c.id = any($2::bigint[])`, [ws, ids])
  const key = (x: string | null) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
  const names = [...new Set(cts.map((c) => key(c.business)).filter((k) => k.length >= 6))]
  const phones = [...new Set(cts.map((c) => c.normalised_phone ?? normalisePhone(c.phone)).filter((x): x is string => !!x))]
  const pids = cts.map((c) => (c.place_id?.startsWith('overture:') ? c.place_id.slice(9) : null)).filter((x): x is string => !!x)
  type P = { id: string; name: string; address: string | null; locality: string | null; phone: string | null; phone2: string | null; email: string | null; website: string | null; socials: unknown; lat: number; lng: number; release: string }
  let places: P[] = []
  try {
    places = await d.sql<P>(
      `select id, name, address, locality, phone, phone2, email, website, socials, lat, lng, release from places
        where id = any($1::text[]) or phone = any($2::text[]) or phone2 = any($2::text[]) or regexp_replace(lower(name), '[^a-z0-9]+', '', 'g') = any($3::text[])
        limit 2000`, [pids, phones, names])
  } catch { return { matched: 0, filled: [] } } // listings not loaded
  const near = (c: { lat: number | null; lng: number | null }, p: P) => c.lat != null && c.lng != null && Math.abs(c.lat - p.lat) < 0.014 && Math.abs(c.lng - p.lng) < 0.014
  const areaWord = (c: { area: string | null }) => key(String(c.area ?? '').split(/[,(]/)[0])
  let matched = 0
  const filled: { id: number; business: string; fields: string[] }[] = []
  for (const c of cts) {
    const pid = c.place_id?.startsWith('overture:') ? c.place_id.slice(9) : null
    const ph = c.normalised_phone ?? normalisePhone(c.phone)
    let p = (pid && places.find((x) => x.id === pid)) || (ph && places.find((x) => x.phone === ph || x.phone2 === ph)) || null
    if (!p) {
      const same = places.filter((x) => key(x.name) === key(c.business) && key(c.business).length >= 6)
      const located = same.filter((x) => near(c, x) || (areaWord(c).length >= 4 && key(`${x.address ?? ''} ${x.locality ?? ''}`).includes(areaWord(c))))
      p = located.length === 1 ? located[0] : null
    }
    if (!p) continue
    matched++
    const socials = Array.isArray(p.socials) ? (p.socials as string[]) : []
    const website = p.website ?? socials.find((x) => /instagram|facebook/i.test(x)) ?? null
    let email = !c.email && p.email ? normaliseEmail(p.email) : null
    if (email) {
      const [taken] = await d.sql(`select 1 from contacts where workspace_id = $1 and lower(email) = $2 and id <> $3`, [ws, email, c.id])
      if (taken) email = null
    }
    const phone = !c.phone && p.phone ? p.phone : null
    const site = !c.website && website ? website : null
    const fields = [phone && 'phone', email && 'email', site && 'website'].filter(Boolean) as string[]
    if (!fields.length) continue
    await d.sql(
      `update contacts set phone = coalesce(phone, $3), normalised_phone = coalesce(normalised_phone, $4), website = coalesce(website, $5),
              normalised_domain = coalesce(normalised_domain, $7),
              email = coalesce(email, $6), email_source = case when email is null and $6::text is not null then 'overture' else email_source end,
              email_status = case when email is null and $6::text is not null then 'syntax_valid' else email_status end
        where workspace_id = $1 and id = $2`,
      [ws, c.id, phone, phone ? normalisePhone(phone) : null, site, email, site && !isSocialUrl(site) ? businessDomain(site) : null])
    for (const [field, value] of [['phone', phone], ['email', email], ['website', site]] as const) {
      if (!value) continue
      await d.sql(
        `insert into contact_evidence (workspace_id, contact_id, field, value, source, source_url, method, confidence, verified)
         values ($1, $2, $3, $4, 'overture', $5, 'listing', 0.6, false)`, [ws, c.id, field, value.slice(0, 500), `overture:${p.id}`])
    }
    filled.push({ id: Number(c.id), business: c.business, fields })
  }
  return { matched, filled }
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

const empty = (job: Job, error?: string): AdvanceResult => ({ job, queries: 0, raw: 0, duplicates: 0, saved: 0, verified: 0, error })
const clamp = (n: unknown, lo: number, hi: number, dflt: number) => { const v = Number(n); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.floor(v))) : dflt }
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export type AdvanceOptions = {
  maxQueries?: number      // provider requests in this call (1..12)
  maxPromote?: number
  maxVerify?: number
  maxEnrich?: number       // saved businesses whose own pages are read in this call (default 4)
  concurrency?: number     // simultaneous provider requests (1..3, default 1)
  minIntervalMs?: number   // minimum gap between request starts (default env or 1000)
}

// Advance one discovery job by a bounded amount of work, then stop. Safe to
// call repeatedly, from the API, an agent tool, or the cron: the lease means
// two callers never advance the same job at once, and every step is persisted
// before the next so an interrupted call loses nothing.
export async function advanceJob(d: Deps, ws: string, jobId: number, opts: AdvanceOptions = {}): Promise<AdvanceResult> {
  const job = await loadJob(d, ws, jobId)
  if (!job) throw new Error('No such discovery job.')
  if (job.status === 'cancelled') return empty(job, 'This job was cancelled.')
  if (job.status === 'failed') return empty(job, job.error ?? 'This job failed.')
  if (job.status === 'done') return empty(job)

  const owner = crypto.randomUUID()
  if (!(await claimJob(d, ws, jobId, owner))) return empty(job, 'Another worker is already advancing this job. Try again shortly.')
  try {
    return await advanceClaimed(d, ws, jobId, owner, opts)
  } catch (e) {
    if (e instanceof LeaseLost) {
      const now = await loadJob(d, ws, jobId)
      return empty(now ?? job, now?.status === 'cancelled' ? 'This job was cancelled.' : 'Another worker took over this job; this call stopped without writing.')
    }
    await releaseJob(d, ws, jobId, owner).catch(() => {})
    throw e
  }
}

async function advanceClaimed(d: Deps, ws: string, jobId: number, owner: string, opts: AdvanceOptions): Promise<AdvanceResult> {
  const job = (await loadJob(d, ws, jobId))!
  const stats = { ...(job.stats ?? {}) } as Record<string, any>
  stats.failed_queries = Array.isArray(stats.failed_queries) ? stats.failed_queries : []
  const cursor = { ...(job.cursor ?? {}) } as Record<string, any>
  const maxTotal = clampMaxTotal(cursor.max_total)
  const grid = !!cursor.grid
  const budget = clampQueryBudget(cursor.max_queries)
  let plan = normalisePlan(job.query_matrix, Number(cursor.next ?? 0))
  let error: string | undefined
  job.error = null

  // Stage 01: resolve the area once and persist the complete plan before
  // asking the provider anything. A flaky geocoder is retried across calls
  // instead of failing the job on the first miss.
  if (!plan.length) {
    const web = !!d.env.TAVILY_API_KEY
    let resolved = await resolveAreaBox(d, job.area)
    // the map's area lookup is down, but web search can still cover the area
    if ('error' in resolved && web && !(resolved as any).unknown) {
      stats.map_skipped = resolved.error
      resolved = { box: [0, 0, 0, 0], provider: 'none' }
    }
    if ('error' in resolved) {
      cursor.resolve_attempts = Number(cursor.resolve_attempts ?? 0) + 1
      stats.failed_queries.push({ area: job.area, error: resolved.error })
      job.cursor = cursor as Job['cursor']; job.stats = stats
      if (Number(cursor.resolve_attempts) >= MAX_ATTEMPTS || (resolved as any).unknown) {
        job.status = 'failed'; job.error = resolved.error
      } else {
        job.status = 'paused'; job.error = `${resolved.error} The job is paused and will be retried.`
      }
      await saveJob(d, ws, job, owner, true)
      return empty(job, job.error)
    }
    const listed = resolved.provider === 'none' ? 0 : await placesInBox(d, resolved.box)
    stats.overture_listed = listed
    plan = buildQueryMatrix(job.area, resolved.box, job.categories?.length ? job.categories : parseCategories(job.categories), grid, web, listed >= OVERTURE_PLENTY ? 'only' : listed ? 'only_map' : 'off')
    if (resolved.provider === 'none') plan = plan.filter((e) => e.source !== 'osm' && e.source !== 'overture')
    cursor.next = 0; cursor.box = resolved.box; cursor.provider = resolved.provider
    if (!plan.length) {
      job.status = 'failed'; job.error = 'No queries to run.'
      await saveJob(d, ws, job, owner, true)
      return empty(job, job.error)
    }
  }

  // A job planned before the Overture listings were loaded: ask Overture now,
  // first, and close the map questions it covers instead of waiting on them.
  const cbox = Array.isArray(cursor.box) && cursor.box.length === 4 ? (cursor.box as number[]).map(Number) as [number, number, number, number] : null
  if (plan.length && cbox && cbox.some((v) => v !== 0) && !plan.some((e) => e.source === 'overture')) {
    const listed = await placesInBox(d, cbox)
    if (listed) {
      const cats = [...new Set(plan.map((e) => e.category))]
      for (const e of plan) if ((e.source ?? 'osm') === 'osm' && e.status === 'pending') { e.status = 'done'; e.reason = 'overture_covered'; e.found = 0 }
      plan = [...cats.map((category, i): PlanEntry => ({ id: `ov${i}`, source: 'overture', category, area: job.area, box: cbox, depth: 0, status: 'pending', attempts: 0 })), ...plan]
      stats.overture_listed = listed
      stats.upgraded_to_overture = true
    }
  }

  // the limit was raised since these were set aside: ask them after all
  if (Number(stats.saved ?? 0) < maxTotal) for (const e of plan) if (e.status === 'deferred' && e.reason === 'max_total') { e.status = 'pending'; delete e.reason }

  job.status = 'running'
  job.query_matrix = plan
  job.cursor = cursor as Job['cursor']
  job.stats = stats
  const sync = () => { cursor.next = plan.filter((e) => e.status !== 'pending').length; Object.assign(stats, counts(plan)); job.query_matrix = plan }
  sync()
  await saveJob(d, ws, job, owner)

  const perCall = clamp(opts.maxQueries ?? 2, 1, MAX_QUERIES_PER_ADVANCE, 2)
  const concurrency = clamp(opts.concurrency ?? 1, 1, MAX_CONCURRENCY, 1)
  const gap = Math.max(0, opts.minIntervalMs ?? Number(d.env.DISCOVERY_MIN_INTERVAL_MS ?? 1000))
  let issued = 0
  const failuresInRow: Record<string, number> = {}
  const downThisCall = new Set<string>() // a source that failed twice in a row rests until the next call
  const triedThisCall = new Set<string>() // a failed query waits for a later call; it is not hammered
  let nextSlot = 0
  const slot = async () => { // rate limit: request starts are at least `gap` apart
    const now = Date.now(), at = Math.max(now, nextSlot)
    nextSlot = at + gap
    if (at > now) await sleep(at - now)
  }

  // Stage 02: ask the pending entries, untried ones before retries so one
  // failing query cannot block the rest. Results are persisted in plan order
  // after each small batch.
  while (issued < perCall && Number(stats.requests ?? 0) < budget && Number(stats.saved ?? 0) < maxTotal) {
    const pending = plan.map((e, i) => ({ e, i })).filter((x) => x.e.status === 'pending' && !triedThisCall.has(x.e.id) && !downThisCall.has(x.e.source ?? 'osm'))
      .sort((x, y) => x.e.attempts - y.e.attempts || x.i - y.i)
    if (!pending.length) break
    const n = Math.min(concurrency, perCall - issued, budget - Number(stats.requests ?? 0), pending.length)
    const batch = pending.slice(0, n).map((x) => x.e)
    const results = await Promise.all(batch.map(async (q): Promise<{ found: Found[]; provider: string; truncated: boolean } | { error: string }> => {
      if (q.source === 'overture') return placesSearch(d, q.category, q.box) // a local table: no rate limit
      await slot()
      if ((q.source ?? 'osm') === 'osm') return overpassSearch(d, q.category, q.box)
      const w = await webSearch(d, q.q ?? `${sayCategory(q.category)} ${q.area}`, q.source === 'social' ? 'social' : 'web', q.place ?? q.area)
      if ('error' in w) return w
      stats.web_dropped = Number(stats.web_dropped ?? 0) + w.dropped
      return { found: w.found.map(webToFound), provider: w.provider, truncated: false }
    }))
    issued += batch.length
    for (const q of batch) triedThisCall.add(q.id)
    // the request budget limits calls to outside providers; the local table is free
    stats.requests = Number(stats.requests ?? 0) + batch.filter((q) => q.source !== 'overture').length

    for (let bi = 0; bi < batch.length; bi++) {
      const q = batch[bi], result = results[bi]
      const src = q.source ?? 'osm'
      if ('error' in result) {
        q.attempts++
        q.error = result.error
        stats.provider_failures = Number(stats.provider_failures ?? 0) + 1
        stats.failed_queries = [...stats.failed_queries, { id: q.id, category: q.category, area: q.area, attempt: q.attempts, error: result.error }].slice(-50)
        if (q.attempts >= MAX_ATTEMPTS) { q.status = 'failed'; q.reason = 'provider_failed' }
        failuresInRow[src] = (failuresInRow[src] ?? 0) + 1
        // two failures in a row means that source is down, not one bad query: the others carry on
        if (failuresInRow[src] >= 2) downThisCall.add(src)
        error = `${result.error} The job is paused and can be resumed.`
        continue
      }
      failuresInRow[src] = 0
      delete q.error
      // one statement for the whole answer: each SQL call is a Worker subrequest,
      // and a dense answer can hold 200 places
      const rowsIn = result.found.map((f) => {
        const nk = normaliseCandidate(f)
        // a social page is labelled social whichever question found it
        const source = src === 'osm' || src === 'overture' ? src : f.source_ref.startsWith('social:') ? 'social' : 'tavily'
        return { source, source_ref: f.source_ref, raw: f.raw, name: f.name, address: f.address ?? null, area: f.area ?? null, phone: f.phone ?? null,
          website: f.website ?? null, email: f.email ?? null, lat: f.lat ?? null, lng: f.lng ?? null,
          normalised_name: nk.name, normalised_domain: nk.domain, normalised_phone: nk.phone, dedupe_key: nk.dedupe_key }
      })
      const added = rowsIn.length ? await d.sql<{ id: number }>(
        `insert into discovery_candidates (workspace_id, job_id, source, source_ref, raw, name, address, area, phone, website, email, lat, lng,
                                           normalised_name, normalised_domain, normalised_phone, dedupe_key, query_id)
         select $1, $2, x.source, x.source_ref, x.raw, x.name, x.address, x.area, x.phone, x.website, x.email, x.lat, x.lng,
                x.normalised_name, x.normalised_domain, x.normalised_phone, x.dedupe_key, $4
           from jsonb_to_recordset($3::jsonb) as x(source text, source_ref text, raw jsonb, name text, address text, area text, phone text, website text, email text,
                                                   lat double precision, lng double precision, normalised_name text, normalised_domain text, normalised_phone text, dedupe_key text)
         on conflict (job_id, source, source_ref) where source_ref is not null do nothing returning id`,
        [ws, job.id, JSON.stringify(rowsIn), q.id]) : []
      const inserted = added.length
      q.found = result.found.length
      q.inserted = inserted
      stats.raw = Number(stats.raw ?? 0) + result.found.length
      stats.duplicates = Number(stats.duplicates ?? 0) + (result.found.length - inserted)
      // A full answer means the box may hold more than we were given. Divide it
      // and ask the pieces, rather than silently accepting a partial answer.
      if (result.truncated) {
        if (q.depth < MAX_SPLIT_DEPTH && plan.length + 4 <= PLAN_HARD_CAP) {
          q.status = 'split'
          for (const [k, t] of tiles(q.box).entries()) {
            plan.push({ id: `${q.id}.${k}`, source: q.source, category: q.category, area: `${q.area}/${t.label}`, box: t.box, tile: t.label, depth: q.depth + 1, parent: q.id, status: 'pending', attempts: 0 })
          }
        } else {
          q.status = 'done'; q.truncated = true
        }
      } else {
        q.status = 'done'
      }
    }
    sync()
    await saveJob(d, ws, job, owner)
  }

  // Stages 03-05: normalise, link or save, and verify a bounded batch.
  const room = Math.max(0, maxTotal - Number(stats.saved ?? 0))
  const listed = room ? await promoteListed(d, ws, job, Math.min(BULK_PROMOTE, room)) : { saved: 0, duplicates: 0, ambiguous: 0 }
  const room2 = Math.max(0, room - listed.saved)
  const one = room2 ? await promote(d, ws, job, Math.min(Math.max(1, opts.maxPromote ?? 40), room2)) : { saved: 0, duplicates: 0, ambiguous: 0 }
  const promoted = { saved: listed.saved + one.saved, duplicates: listed.duplicates + one.duplicates, ambiguous: listed.ambiguous + one.ambiguous }
  // "saved" is counted from the contacts themselves, so it is right even when an
  // earlier call saved contacts and then failed before it could record them
  const [{ n: savedNow }] = await d.sql<{ n: number }>(`select count(*)::int n from contacts where workspace_id = $1 and discovery_job_id = $2`, [ws, job.id])
  stats.saved = Math.max(Number(savedNow), Number(stats.saved ?? 0) + promoted.saved)
  stats.duplicates = Number(stats.duplicates ?? 0) + promoted.duplicates
  stats.ambiguous = Number(stats.ambiguous ?? 0) + promoted.ambiguous
  sync()
  await saveJob(d, ws, job, owner) // what was saved is recorded before the slower page reading and checks
  // Reading pages and checking contacts are extras: a failure there is noted, never lost work
  let verified = 0
  try {
    const enriched = await enrichSome(d, ws, job, Math.max(0, opts.maxEnrich ?? 4))
    stats.enriched = Number(stats.enriched ?? 0) + enriched.read
    stats.emails_found = Number(stats.emails_found ?? 0) + enriched.emails
    verified = await verifyNew(d, ws, job, Math.max(0, opts.maxVerify ?? 5))
    stats.verified = Number(stats.verified ?? 0) + verified
  } catch (e) {
    stats.extras_error = String((e as Error)?.message ?? e).slice(0, 300)
  }

  // Anything left unasked is marked, with the reason, never dropped.
  const capped = Number(stats.saved ?? 0) >= maxTotal
  const overBudget = Number(stats.requests ?? 0) >= budget
  if (capped || overBudget) {
    for (const e of plan) if (e.status === 'pending') { e.status = 'deferred'; e.reason = capped ? 'max_total' : 'query_budget' }
  }
  const [{ n: waiting }] = await d.sql<{ n: string }>(`select count(*) n from discovery_candidates where workspace_id = $1 and job_id = $2 and status = 'new'`, [ws, job.id])
  stats.unpromoted = capped ? Number(waiting) : 0
  sync()

  // Done means nothing is left that a later call could still do.
  const pendingLeft = plan.some((e) => e.status === 'pending')
  const [{ n: unread }] = await d.sql<{ n: string }>(`select count(*) n from contacts where workspace_id = $1 and discovery_job_id = $2 and email is null and website is not null and enriched_at is null`, [ws, job.id])
  // pages still to read count only when this caller reads pages (maxEnrich 0 turns reading off)
  // Done when every question is answered and every result saved. Reading
  // websites for emails is not a reason to keep a job open: 4 pages a call
  // over 200 saved businesses kept Scout "continuing discovery" for dozens of
  // calls. Pages still to read are left to fill_missing_details. (Jobs with
  // only a few web results still read theirs before finishing, as before.)
  const fewToRead = Number(unread) > 0 && Number(unread) <= 8
  const workLeft = pendingLeft || (!capped && Number(waiting) > 0) || ((opts.maxEnrich ?? 4) > 0 && fewToRead)
  job.status = workLeft ? 'paused' : 'done'
  const c = planSummary(plan)
  stats.coverage = c.complete && !workLeft ? 'complete' : workLeft ? 'in_progress' : 'partial'
  if (job.status === 'done' && stats.coverage === 'partial') {
    const bits: string[] = []
    if (c.failed) bits.push(`${c.failed} query${c.failed === 1 ? '' : 's'} failed after ${MAX_ATTEMPTS} attempts`)
    const budgetDeferred = plan.filter((e) => e.reason === 'query_budget').length
    const capDeferred = plan.filter((e) => e.reason === 'max_total').length
    if (budgetDeferred) bits.push(`${budgetDeferred} deferred at the query budget (${budget})`)
    if (capDeferred) bits.push(`${capDeferred} deferred at the ${maxTotal}-business limit`)
    if (c.truncated) bits.push(`${c.truncated} dense area${c.truncated === 1 ? '' : 's'} still hit the provider limit after ${MAX_SPLIT_DEPTH} splits`)
    job.error = `Partial coverage: ${bits.join('; ')}.`
  } else if (error && workLeft) {
    job.error = error
  }
  job.stats = stats
  await saveJob(d, ws, job, owner, true)
  return { job, queries: issued, raw: Number(stats.raw ?? 0), duplicates: Number(stats.duplicates ?? 0), saved: Number(stats.saved ?? 0), verified, error: job.error ?? error }
}

function counts(plan: PlanEntry[]) {
  const c = planSummary(plan)
  return {
    queries_total: c.total,
    queries_done: c.done + c.split,
    queries_pending: c.pending,
    queries_failed: c.failed,
    queries_deferred: c.deferred,
    queries_truncated: c.truncated,
  }
}

// Raise a finished or paused job's request budget and re-open what was deferred
// for the budget. This is the explicit, human-authorised way to buy more
// coverage; nothing raises the budget automatically.
export async function extendBudget(d: Deps, ws: string, jobId: number, newBudget: unknown): Promise<Job | null> {
  const job = await loadJob(d, ws, jobId)
  if (!job || job.status === 'cancelled' || job.status === 'failed') return null
  const owner = crypto.randomUUID()
  const got = await d.sql(
    `update discovery_jobs set lease_owner = $3, lease_until = $4::timestamptz
      where workspace_id = $1 and id = $2 and status in ('queued', 'running', 'paused', 'done')
        and (lease_until is null or lease_until < $5::timestamptz or lease_owner = $3) returning id`,
    [ws, jobId, owner, new Date(d.now().getTime() + LEASE_MS), d.now()])
  if (!got.length) return null
  try {
    const fresh = (await loadJob(d, ws, jobId))!
    const plan = normalisePlan(fresh.query_matrix, Number((fresh.cursor as any)?.next ?? 0))
    const budget = clampQueryBudget(newBudget)
    const cur = { ...(fresh.cursor ?? {}) } as Record<string, any>
    if (budget <= clampQueryBudget(cur.max_queries)) { await releaseJob(d, ws, jobId, owner); return fresh }
    cur.max_queries = budget
    let reopened = 0
    for (const e of plan) if (e.status === 'deferred' && e.reason === 'query_budget') { e.status = 'pending'; delete e.reason; reopened++ }
    fresh.cursor = cur as Job['cursor']
    fresh.query_matrix = plan
    const st = { ...(fresh.stats ?? {}), ...counts(plan), coverage: 'in_progress' } as Record<string, any>
    fresh.stats = st
    fresh.status = reopened || plan.some((e) => e.status === 'pending') ? 'paused' : fresh.status
    if (fresh.status === 'paused') { fresh.error = null; await d.sql(`update discovery_jobs set finished_at = null where workspace_id = $1 and id = $2`, [ws, jobId]) }
    await saveJobForce(d, ws, fresh, owner)
    return await loadJob(d, ws, jobId)
  } finally {
    await releaseJob(d, ws, jobId, owner).catch(() => {})
  }
}

async function saveJobForce(d: Deps, ws: string, job: Job, owner: string): Promise<void> {
  await d.sql(
    `update discovery_jobs set status = $3, query_matrix = $4::jsonb, cursor = $5::jsonb, stats = $6::jsonb, error = $7, updated_at = $8::timestamptz
      where workspace_id = $1 and id = $2 and lease_owner = $9`,
    [ws, job.id, job.status, JSON.stringify(job.query_matrix), JSON.stringify(job.cursor), JSON.stringify(job.stats), job.error, d.now(), owner])
}

// The cron's share of discovery: pick up paused or abandoned jobs that nothing
// has touched for a few minutes and give each a small, bounded step. Oldest
// first, so one busy job cannot starve the others. Provider failures back off
// naturally because the idle threshold applies after every attempt.
export async function resumeDiscoveryJobs(d: Deps, ws: string, opts: { jobs?: number; idleMs?: number; queriesEach?: number } = {}): Promise<{ resumed: number[]; errors: string[] }> {
  const idle = new Date(d.now().getTime() - (opts.idleMs ?? 3 * 60_000))
  const due = await d.sql<{ id: number }>(
    `select id from discovery_jobs
      where workspace_id = $1 and status in ('queued', 'paused', 'running') and updated_at <= $2::timestamptz
        and (lease_until is null or lease_until < $3::timestamptz)
      order by updated_at limit $4`, [ws, idle, d.now(), Math.min(Math.max(opts.jobs ?? 2, 1), 5)])
  const resumed: number[] = [], errors: string[] = []
  for (const j of due) {
    try {
      await advanceJob(d, ws, Number(j.id), { maxQueries: opts.queriesEach ?? 3, maxPromote: 40, maxVerify: 3 })
      resumed.push(Number(j.id))
    } catch (e) {
      errors.push(`job ${j.id}: ${String((e as Error).message ?? e).slice(0, 200)}`)
    }
  }
  return { resumed, errors }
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

export async function jobDetail(d: Deps, ws: string, jobId: number): Promise<{ job: Job; plan: { summary: ReturnType<typeof planSummary>; entries: PlanEntry[] }; candidates: unknown[]; ranked: Ranked[]; excluded: Excluded[] } | null> {
  const job = await loadJob(d, ws, jobId)
  if (!job) return null
  const candidates = await d.sql(
    `select id, source, source_ref, name, area, phone, website, email, status, contact_id, dedupe_key
       from discovery_candidates where workspace_id = $1 and job_id = $2 order by id limit 500`, [ws, jobId])
  const { ranked, excluded } = await rankJob(d, ws, jobId)
  const entries = normalisePlan(job.query_matrix, Number((job.cursor as any)?.next ?? 0))
  return { job, plan: { summary: planSummary(entries), entries }, candidates, ranked, excluded }
}

// A compact, plain report for a tool result or the dashboard.
export function jobLine(job: Job): string {
  const s = (job.stats ?? {}) as Record<string, any>
  const done = Number(s.queries_done ?? 0), total = Number(s.queries_total ?? 0)
  const bits = [
    `Job ${job.id} (${job.status}): ${s.saved ?? 0} saved, ${s.duplicates ?? 0} duplicates, ${s.raw ?? 0} raw results`,
    `queries ${done}/${total || job.query_matrix?.length || 0}`,
  ]
  if (Number(s.queries_failed)) bits.push(`${s.queries_failed} failed`)
  if (Number(s.queries_deferred)) bits.push(`${s.queries_deferred} deferred (not run)`)
  if (Number(s.queries_truncated)) bits.push(`${s.queries_truncated} dense area${Number(s.queries_truncated) === 1 ? '' : 's'} may be incomplete`)
  if (s.coverage) bits.push(`coverage: ${s.coverage}`)
  if (s.ambiguous) bits.push(`${s.ambiguous} name collision${s.ambiguous === 1 ? '' : 's'} to check`)
  if (job.error) bits.push(`note: ${job.error}`)
  return bits.join('; ')
}

// --- what the person sees while a job works, and at the end ------------------

// Places whose every question is answered, for "what did this round cover".
export async function donePlaces(d: Deps, ws: string, jobId: number): Promise<Set<string>> {
  const job = await loadJob(d, ws, jobId)
  if (!job) return new Set()
  const plan = normalisePlan(job.query_matrix, Number((job.cursor as any)?.next ?? 0))
  return placesDone(plan)
}
function placesDone(plan: PlanEntry[]): Set<string> {
  const by = new Map<string, boolean>()
  for (const e of plan) {
    const p = e.place ?? e.area
    if (!p) continue
    const finished = e.status !== 'pending'
    by.set(p, (by.get(p) ?? true) && finished)
  }
  return new Set([...by].filter(([, ok]) => ok).map(([p]) => p))
}

async function jobCounts(d: Deps, ws: string, jobId: number) {
  const [c] = await d.sql<{ saved: number; email: number; phone: number; overture: number; osm: number; web: number; social: number }>(
    `select count(*)::int saved, count(email)::int email, count(phone)::int phone,
            count(*) filter (where source = 'overture')::int overture, count(*) filter (where source = 'osm')::int osm, count(*) filter (where source = 'tavily')::int web,
            count(*) filter (where source = 'social')::int social
       from contacts where workspace_id = $1 and discovery_job_id = $2`, [ws, jobId])
  return c
}

const listPlaces = (p: string[]) => (p.length <= 3 ? p.join(p.length === 2 ? ' and ' : ', ').replace(/, ([^,]*)$/, ' and $1') : `${p.slice(0, 3).join(', ')} and ${p.length - 3} more`)

// One line after a round of work, or null when the round did nothing new.
export async function progressLine(d: Deps, ws: string, job: Job, before: Set<string>): Promise<string | null> {
  const plan = normalisePlan(job.query_matrix, Number((job.cursor as any)?.next ?? 0))
  const now = placesDone(plan)
  const fresh = [...now].filter((p) => !before.has(p))
  const c = await jobCounts(d, ws, job.id)
  const totalPlaces = new Set(plan.map((e) => e.place ?? e.area).filter(Boolean)).size
  const where = fresh.length ? `Searched ${listPlaces(fresh)}` : job.status === 'done' ? 'Finished searching' : null
  if (!where) return null
  return `${where}: ${c.saved} saved so far, ${c.email} with an email (${now.size} of ${totalPlaces} places done)`
}

// The short, fixed-format report at the end of a run that used discovery. Every
// number comes from the database, never from the model.
export async function runReport(d: Deps, ws: string, runId: number): Promise<string | null> {
  const jobs = await d.sql<Job>(`select * from discovery_jobs where workspace_id = $1 and run_id = $2 order by id`, [ws, runId])
  if (!jobs.length) return null
  const parts: string[] = []
  for (const job of jobs) {
    const c = await jobCounts(d, ws, job.id)
    const plan = normalisePlan(job.query_matrix, Number((job.cursor as any)?.next ?? 0))
    const sum = planSummary(plan)
    const done = placesDone(plan)
    const all = [...new Set(plan.map((e) => e.place ?? e.area).filter(Boolean) as string[])]
    const left = all.filter((p) => !done.has(p))
    const sources = [c.overture && `Overture ${c.overture}`, c.osm && `map ${c.osm}`, c.web && `web ${c.web}`, c.social && `social ${c.social}`].filter(Boolean).join(' · ')
    const [{ known }] = await d.sql<{ known: number }>(
      `select count(distinct x.contact_id)::int known from discovery_candidates x join contacts k on k.id = x.contact_id
        where x.workspace_id = $1 and x.job_id = $2 and x.status = 'duplicate' and k.discovery_job_id is distinct from $2`, [ws, job.id])
    const rows = [
      ['Businesses saved', String(c.saved)],
      ...(known ? [['Already in your contacts', String(known)]] : []),
      ['With an email', `${c.email}${c.saved ? ` (${Math.round((c.email / c.saved) * 100)}%)` : ''}`],
      ['With a phone', String(c.phone)],
      ...(sources ? [['Where they came from', sources]] : []),
      ['Searches', `${sum.done + sum.split} of ${sum.total} done${sum.failed ? ` · ${sum.failed} failed` : ''}${sum.deferred ? ` · ${sum.deferred} not run` : ''}`],
    ]
    parts.push([
      `**Report: ${job.area}**${job.status !== 'done' ? ` (still running, job ${job.id})` : ''}`,
      '', '| | |', '|---|---|', ...rows.map(([k, v]) => `| ${k} | ${v} |`),
      left.length ? `\nNot covered yet: ${listPlaces(left)}. Say "continue" to carry on.` : '',
      'The full list is in Contacts. Nothing has been sent.',
    ].filter((x) => x !== '').join('\n'))
  }
  return parts.join('\n\n')
}
