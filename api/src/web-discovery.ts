import type { Deps } from './env'

// Web and social search as a discovery source, beside OpenStreetMap.
//
// OpenStreetMap is patchy for Lagos clinics and its public servers are often
// down, and many clinics exist online only as a website or an Instagram page.
// So a discovery job also asks a web search (Tavily) about each neighbourhood.
//
// The engine's rule still holds: no model decides what was found. A candidate's
// name is taken from the search result's own page title, and a result counts
// only when that title names a health business, so every candidate is in its
// source by construction. Lists ("10 best hospitals in Lekki"), news and
// directories' index pages are dropped; a directory's page about one business
// is kept, but the directory is never taken as the business's website.

export type WebSource = 'web' | 'social'

// Neighbourhoods per district (knowledge/lagos-areas.md, extended with the
// districts Scout is asked about most). A district not listed is searched as
// one place.
const NEIGHBOURHOODS: Record<string, string[]> = {
  lekki: ['Lekki Phase 1', 'Oniru', 'Ikate', 'Elegushi', 'Chevron', 'Osapa London', 'Agungi', 'Idado', 'Ikota', 'VGC', 'Ajah', 'Sangotedo', 'Lekki Gardens'],
  ikeja: ['Ikeja GRA', 'Allen Avenue', 'Opebi', 'Alausa', 'Oregun', 'Toyin Street'],
  ikoyi: ['Ikoyi', 'Banana Island', 'Parkview', 'Old Ikoyi', 'Osborne'],
  'victoria island': ['Victoria Island', 'Adeola Odeku', 'Ahmadu Bello Way', 'Oniru'],
  surulere: ['Surulere', 'Adeniran Ogunsanya', 'Bode Thomas', 'Ojuelegba', 'Aguda'],
  yaba: ['Yaba', 'Sabo Yaba', 'Akoka', 'Onike', 'Alagomeji'],
  gbagada: ['Gbagada Phase 1', 'Gbagada Phase 2', 'Ifako Gbagada'],
  magodo: ['Magodo Phase 1', 'Magodo Phase 2'],
}

export function neighbourhoodsFor(area: string): { district: string; places: string[] } {
  const a = area.toLowerCase().replace(/,?\s*lagos\b/, '').trim()
  const key = Object.keys(NEIGHBOURHOODS).find((k) => a === k || a.startsWith(`${k} `) || a.endsWith(` ${k}`))
  // a single neighbourhood asked for by name is searched on its own (but the
  // district's own name, e.g. "Surulere", means the whole district)
  if (!key || (a !== key && NEIGHBOURHOODS[key].some((n) => n.toLowerCase() === a))) return { district: area, places: [area.replace(/,?\s*lagos\b/i, '').trim() || area] }
  return { district: key, places: NEIGHBOURHOODS[key] }
}

// How each category is said in a search
const SAID: Record<string, string> = {
  clinic: 'private clinic', doctors: 'private clinic', hospital: 'private hospital', pharmacy: 'pharmacy',
  dentist: 'dental clinic', laboratory: 'diagnostic laboratory',
}
export const sayCategory = (c: string) => SAID[c] ?? c

const SOCIAL_DOMAINS = ['instagram.com', 'facebook.com']
export const isSocialUrl = (u: string) => /(^|\.)(instagram|facebook|fb|tiktok|x|twitter|linkedin)\.com$/i.test(hostOf(u) ?? '')

// Business directories: a page about one business can be kept as a lead, but
// the directory is never that business's website
const DIRECTORY_RE = /(^|\.)(finelib|vconnect|businesslist|nigeriagalleria|yelu|yellowpages|ngcontacts|connectnigeria|hotels|jumia|nairaland|medicalworldnigeria|healthfacility|google|bing|tripadvisor|foursquare|cybo|infobel|yellosa|africa-business|nigeriayp|ngyellow|localpages)\./i
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase() } catch { return null } }

// A title that names a health business
const HEALTH_RE = /\b(clinic|clinics|hospital|hospitals|medical|medicare|medics?|health|healthcare|pharmacy|pharmacies|pharmaceutic\w*|chemist|dental|dentist|dentistry|diagnostic|diagnostics|laborator\w*|lab|labs|maternity|specialist|eye|optical|optometr\w*|physiotherap\w*|imaging|scan|wellness|care)\b/i
// Lists, guides and news, not a business
const NOT_A_BUSINESS_RE = /\b(top \d+|\d+ best|best \d+|best (hospitals?|clinics?|pharmac\w+)|list of|near me|directory|ranking|reviews? of|how to|news|guide to|vacanc\w+|jobs?|recruit\w*|salary|wikipedia)\b|\b(hospitals|clinics|pharmacies|laboratories) in\b/i
// Not a merchant: regulators, associations, networks and public bodies
const NOT_A_MERCHANT_RE = /\b(council|association|society|network|federation|ministry|commission|agency|board|union|nafdac|regulat\w*|registry|government|federal|state hospital|general hospital|teaching hospital|primary health)\b/i
// Words that say what a business is but not which one
const GENERIC_WORDS = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'for', 'at', 'best', 'top', 'nigeria', 'nigerian', 'lagos', 'information', 'info', 'services', 'service',
  'health', 'healthcare', 'care', 'medical', 'clinic', 'clinics', 'hospital', 'hospitals', 'pharmacy', 'pharmacies', 'lab', 'labs', 'laboratory', 'laboratories',
  'diagnostic', 'diagnostics', 'centre', 'center', 'excellence', 'online', 'ltd', 'limited', 'nig', 'plc', 'mens', 'womens', 'men', 'women'])

// A name a person would recognise as one particular business. Rejects page
// titles that are directions, headlines, statistics, regulators, or only
// generic words ("Pharmacy", "Health Information", "Best labs in Nigeria").
export function looksLikeBusinessName(name: string): boolean {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim()
  if (n.length < 4 || n.length > 80) return false
  if (/^(driving )?directions?\b|^(map|route) (to|of)\b|^how\b|^why\b|^what\b|^where\b|^when\b/i.test(n)) return false
  if (/['"“”‘’]{1}.*\b(visited|patients|reported|says?|said)\b|\b\d{1,3}(,\d{3})+\b|\bin (19|20)\d\d\b|\bvisited\b/i.test(n)) return false
  if (NOT_A_MERCHANT_RE.test(n)) return false
  const words = n.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').split(/\s+/).filter(Boolean)
  // a neighbourhood name counts ("Yaba Medical Centre" is one business); "best" or a country does not
  const distinctive = words.filter((w) => w.length > 1 && !GENERIC_WORDS.has(w) && !/^\d+$/.test(w))
  return distinctive.length > 0
}

// Words that page titles add after the name
const TITLE_NOISE_RE = /\s*[|•–—·:]\s*(instagram|facebook|linkedin|home|homepage|welcome|official (site|website|page)|photos and videos|lagos|nigeria|lekki|contact us|about us)\b.*$/i

export function nameFromTitle(title: string): string | null {
  let t = String(title ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return null
  t = t.replace(/\s*\(@[^)]+\)/g, '')                 // "Lekki Smile Dental (@lekkismile)"
  t = t.replace(/\s*[•|]\s*instagram photos and videos.*$/i, '')
  t = t.replace(/^(home|welcome to|welcome)\s*[|:–-]\s*/i, '')
  for (let i = 0; i < 3; i++) t = t.replace(TITLE_NOISE_RE, '')
  // of the remaining parts ("Cedarcare Hospital - Lekki - Finelib"), the first that names a health business
  const parts = t.split(/\s+[|•–—-]\s+/).map((p) => p.trim()).filter(Boolean)
  const name = parts.find((p) => HEALTH_RE.test(p)) ?? null
  if (!name || name.length < 4 || name.length > 80) return null
  if (NOT_A_BUSINESS_RE.test(name) || NOT_A_BUSINESS_RE.test(title)) return null
  if (!looksLikeBusinessName(name)) return null
  return name
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const PHONE_RE = /(?:\+?234[\s-]?|0)[789][01]\d[\s-]?\d{3}[\s-]?\d{4}/g
const BAD_EMAIL_RE = /\.(png|jpe?g|gif|svg|webp)$|example\.|sentry|wixpress|domain\.com|yourdomain|email\.com$/i

export function emailsIn(text: string): string[] {
  return [...new Set((String(text ?? '').replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@').match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))].filter((e) => !BAD_EMAIL_RE.test(e))
}
export const phonesIn = (text: string) => [...new Set(String(text ?? '').match(PHONE_RE) ?? [])]

// The page address without tracking or fragments, as a stable source ref
export function cleanUrl(u: string): string | null {
  try {
    const x = new URL(u)
    x.hash = ''
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid|gclid|igshid|ref|hl)/i.test(k)) x.searchParams.delete(k)
    if (x.pathname.length > 1) x.pathname = x.pathname.replace(/\/+$/, '')
    return x.toString().replace(/\/$/, '')
  } catch { return null }
}

export type WebResult = { title?: string; url?: string; content?: string }
export type WebFound = { source_ref: string; source: WebSource; name: string; website?: string; email?: string; phone?: string; area: string; raw: Record<string, unknown> }

// One result → one candidate, or nothing
export function businessFromResult(r: WebResult, place: string): WebFound | null {
  const url = r.url ? cleanUrl(r.url) : null
  const host = url ? hostOf(url) : null
  if (!url || !host) return null
  const name = nameFromTitle(r.title ?? '')
  if (!name) return null
  const social = isSocialUrl(url)
  // an Instagram post or reel is not the business's page
  if (social && /\/(p|reel|reels|explore|tags|hashtag|stories|status|posts|videos?|events|groups)\//i.test(url)) return null
  const directory = DIRECTORY_RE.test(`${host}.`)
  const text = `${r.title ?? ''} ${r.content ?? ''}`
  return {
    source_ref: `${social ? 'social' : 'web'}:${url}`,
    source: social ? 'social' : 'web',
    name,
    website: directory ? undefined : social ? url : new URL(url).origin,
    email: emailsIn(text)[0],
    phone: phonesIn(text)[0],
    area: place,
    raw: { title: r.title ?? null, url, snippet: String(r.content ?? '').slice(0, 600), directory },
  }
}

// One web or social search. An error is a provider failure (the job retries).
export async function webSearch(d: Deps, q: string, source: WebSource, place: string): Promise<{ found: WebFound[]; provider: string; dropped: number } | { error: string }> {
  if (!d.env.TAVILY_API_KEY) return { error: 'Web search is not connected (no TAVILY_API_KEY).' }
  try {
    const r = await d.fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { authorization: `Bearer ${d.env.TAVILY_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: q, max_results: 10, search_depth: 'basic', country: 'nigeria', ...(source === 'social' && { include_domains: SOCIAL_DOMAINS }) }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!r.ok) return { error: `Web search answered ${r.status}.` }
    const body = (await r.json().catch(() => ({}))) as { results?: WebResult[] }
    const results = body.results ?? []
    const found: WebFound[] = []
    for (const x of results) {
      const f = businessFromResult(x, place)
      if (f && !found.some((y) => y.source_ref === f.source_ref)) found.push(f)
    }
    return { found, provider: 'tavily', dropped: results.length - found.length }
  } catch (e) {
    return { error: `Web search did not answer (${(e as Error).name === 'TimeoutError' ? 'timeout' : 'network'}).` }
  }
}
