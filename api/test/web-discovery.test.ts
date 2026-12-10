import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, makeDeps, fakeNet } from './helpers'
import { createJob, advanceJob, buildQueryMatrix, overpassOrder, resetOverpassHealth } from '../src/discovery'
import { nameFromTitle, businessFromResult, neighbourhoodsFor, emailsIn, phonesIn, cleanUrl, isSocialUrl } from '../src/web-discovery'

// Web and social search as a discovery source, the Overpass server memory,
// filling a contact from a second source, and reading a business's own pages.
// Every provider is simulated; nothing live is contacted.

beforeEach(() => { resetOverpassHealth(); return fresh() })
afterAll(() => pool.end())

const BOX: [number, number, number, number] = [6.42, 6.47, 3.43, 3.6]
const bbox = ['6.42', '6.47', '3.43', '3.60']
const KEY = { TAVILY_API_KEY: 'tvly-test' }

async function runToEnd(d: ReturnType<typeof makeDeps>, id: number, opts: Parameters<typeof advanceJob>[3] = {}) {
  const o = { maxVerify: 0, maxPromote: 500, minIntervalMs: 0, ...opts }
  let last = await advanceJob(d, 'zome', id, o)
  for (let i = 0; i < 60 && last.job.status === 'paused'; i++) last = await advanceJob(d, 'zome', id, o)
  return last
}

describe('reading a business from a page title', () => {
  it('takes the business name and drops the site furniture', () => {
    expect(nameFromTitle('Cedarcare Hospital | Lekki')).toBe('Cedarcare Hospital')
    expect(nameFromTitle('Lekki Smile Dental (@lekkismile) • Instagram photos and videos')).toBe('Lekki Smile Dental')
    expect(nameFromTitle('Home | Grace Medical Centre')).toBe('Grace Medical Centre')
    expect(nameFromTitle('Medplus Pharmacy - Ikate - Finelib')).toBe('Medplus Pharmacy')
  })
  it('refuses lists, guides, jobs and titles that name no health business', () => {
    expect(nameFromTitle('10 best hospitals in Lekki')).toBeNull()
    expect(nameFromTitle('Top 20 Clinics in Lagos 2026')).toBeNull()
    expect(nameFromTitle('Pharmacy near me')).toBeNull()
    expect(nameFromTitle('Nurse vacancy at Reddington Hospital')).toBeNull()
    expect(nameFromTitle('Lekki Gardens Estate | Homes')).toBeNull()
    expect(nameFromTitle('')).toBeNull()
  })
  it('keeps a directory page as a lead but never takes the directory as the website', () => {
    const f = businessFromResult({ title: 'Medplus Pharmacy - Ikate - Finelib', url: 'https://www.finelib.com/listing/medplus/123', content: 'Call 0803 123 4567' }, 'Ikate')
    expect(f?.name).toBe('Medplus Pharmacy')
    expect(f?.website).toBeUndefined()
    expect(f?.phone).toBe('0803 123 4567')
    expect(f?.source).toBe('web')
  })
  it('takes the site origin as the website and finds an email in the snippet', () => {
    const f = businessFromResult({ title: 'Grace Medical Centre', url: 'https://gracemedical.ng/about?utm_source=x', content: 'Write to info@gracemedical.ng' }, 'Lekki Phase 1')
    expect(f).toMatchObject({ website: 'https://gracemedical.ng', email: 'info@gracemedical.ng', source_ref: 'web:https://gracemedical.ng/about', area: 'Lekki Phase 1' })
  })
  it('takes an Instagram profile as a social lead, and skips posts and reels', () => {
    expect(businessFromResult({ title: 'Lekki Smile Dental (@lekkismile) • Instagram photos and videos', url: 'https://www.instagram.com/lekkismile/' }, 'Lekki')?.source).toBe('social')
    expect(businessFromResult({ title: 'Lekki Smile Dental on Instagram', url: 'https://www.instagram.com/p/Cx12/' }, 'Lekki')).toBeNull()
    expect(businessFromResult({ title: 'Lekki Smile Dental', url: 'https://www.instagram.com/reel/abc/' }, 'Lekki')).toBeNull()
  })
  it('rejects a result with no usable address', () => {
    expect(businessFromResult({ title: 'Grace Medical Centre', url: 'not a url' }, 'Lekki')).toBeNull()
    expect(businessFromResult({ title: 'Grace Medical Centre' }, 'Lekki')).toBeNull()
  })
})

describe('small readers', () => {
  it('finds emails, including written-out @, and ignores image names and placeholders', () => {
    expect(emailsIn('Mail INFO@Grace.ng or admin&#64;grace.ng; logo@2x.png; you@example.com')).toEqual(['info@grace.ng', 'admin@grace.ng'])
  })
  it('finds Nigerian phone numbers in local and +234 form', () => {
    expect(phonesIn('Call 0803 123 4567 or +234 809 111 2222, not 12345')).toEqual(['0803 123 4567', '+234 809 111 2222'])
  })
  it('cleans tracking from a url', () => {
    expect(cleanUrl('https://a.ng/x/?utm_source=ig&fbclid=1&page=2#top')).toBe('https://a.ng/x?page=2')
    expect(cleanUrl('nope')).toBeNull()
  })
  it('knows social hosts', () => {
    expect(isSocialUrl('https://www.instagram.com/x')).toBe(true)
    expect(isSocialUrl('https://m.facebook.com/x')).toBe(true)
    expect(isSocialUrl('https://grace.ng')).toBe(false)
  })
  it('splits a district into neighbourhoods and leaves a single neighbourhood alone', () => {
    expect(neighbourhoodsFor('Lekki, Lagos').places).toContain('Ikate')
    expect(neighbourhoodsFor('Ikate').places).toEqual(['Ikate'])
    expect(neighbourhoodsFor('Ikeja GRA').places).toEqual(['Ikeja GRA'])
    expect(neighbourhoodsFor('Abeokuta').places).toEqual(['Abeokuta'])
  })
})

describe('the query plan with web search on', () => {
  it('adds web questions per neighbourhood and category, and one social question per category', () => {
    const plan = buildQueryMatrix('Lekki', BOX, ['clinic', 'pharmacy'], false, true)
    const web = plan.filter((p) => p.source === 'web'), social = plan.filter((p) => p.source === 'social')
    expect(plan.filter((p) => p.source === 'osm').length).toBeGreaterThan(0)
    expect(web.length).toBe(neighbourhoodsFor('Lekki').places.length * 2)
    expect(social.length).toBe(2)
    expect(web.some((p) => p.q === 'private clinic in Ikate, Lekki Lagos' || /Ikate/.test(p.q ?? ''))).toBe(true)
    // fairly interleaved: the first two web questions are not the same category
    expect(new Set(web.slice(0, 2).map((p) => p.category)).size).toBe(2)
  })
  it('asks no web questions when web search is off', () => {
    expect(buildQueryMatrix('Lekki', BOX, ['clinic'], false).every((p) => (p.source ?? 'osm') === 'osm')).toBe(true)
  })
})

describe('Overpass server memory', () => {
  it('keeps the given order when nothing is known', () => {
    expect(overpassOrder(['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
  })
  it('asks a server that just failed last, but still asks it', async () => {
    // overpass-api.de answers HTML (busy); the next server answers
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] }, overpassDown: 'html' }))
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Lekki', categories: ['clinic'] })
    await advanceJob(d, 'zome', job.id, { maxVerify: 0, maxQueries: 1, minIntervalMs: 0 })
    const order = overpassOrder(['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'])
    expect(order[order.length - 1]).toBe('https://overpass-api.de/api/interpreter')
  })
})

describe('a discovery job with web and social search', () => {
  const web = [
    { title: 'Grace Medical Centre', url: 'https://gracemedical.ng/', content: 'Private clinic in Ikate. info@gracemedical.ng 0803 123 4567' },
    { title: '10 best clinics in Lekki', url: 'https://listicle.ng/best', content: '' },
    { title: 'Lekki Smile Dental (@lekkismile) • Instagram photos and videos', url: 'https://www.instagram.com/lekkismile/', content: 'Dental clinic, Lekki' },
  ]

  it('saves businesses found on the web and on social pages, each once, with where it came from', async () => {
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] }, web }), undefined, KEY)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    const r = await runToEnd(d, job.id, { maxEnrich: 0 })
    expect(r.job.status).toBe('done')
    const rows = await sql<{ name: string; source: string; email: string | null; website: string | null }>(`select business as name, source, email, website from contacts where discovery_job_id = $1 order by business`, [job.id])
    expect(rows.map((x) => x.name)).toEqual(['Grace Medical Centre', 'Lekki Smile Dental'])
    expect(rows[0]).toMatchObject({ source: 'tavily', email: 'info@gracemedical.ng', website: 'https://gracemedical.ng' })
    expect(rows[1]).toMatchObject({ source: 'social', website: 'https://www.instagram.com/lekkismile' })
    const ev = await sql<{ source_url: string | null }>(`select source_url from contact_evidence e join contacts c on c.id = e.contact_id where c.discovery_job_id = $1`, [job.id])
    expect(ev.some((e) => e.source_url?.includes('gracemedical.ng'))).toBe(true)
  })

  it('keeps going on the web when the map cannot place the area', async () => {
    const d = makeDeps(fakeNet({ osm: { elements: [] }, web }), undefined, KEY)
    // neither geocoder can place the area
    d.fetch = ((base) => (async (url: any, init: any) => /nominatim|photon/.test(String(url)) ? new Response('[]', { status: 503 }) : base(url, init)) as typeof fetch)(d.fetch)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    const r = await runToEnd(d, job.id, { maxEnrich: 0 })
    expect(r.job.status).toBe('done')
    expect((r.job.stats as any).map_skipped).toBeTruthy()
    const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from contacts where discovery_job_id = $1`, [job.id])
    expect(n).toBe(2)
  })

  it('keeps asking the web when OpenStreetMap is down', async () => {
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] }, web, overpassDown: true }), undefined, KEY)
    d.fetch = ((base) => (async (url: any, init: any) => String(url).includes('/api/interpreter') ? new Response('{}', { status: 504 }) : base(url, init)) as typeof fetch)(d.fetch)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    await runToEnd(d, job.id, { maxEnrich: 0 })
    const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from contacts where discovery_job_id = $1`, [job.id])
    expect(n).toBe(2)
  })

  it('fills a missing email on a map contact from the same business found on the web', async () => {
    const elements = [{ type: 'node', id: 9, lat: 6.43, lon: 3.47, tags: { name: 'Grace Medical Centre', amenity: 'clinic', phone: '0803 123 4567' } }]
    const d = makeDeps(fakeNet({ osm: { bbox, elements }, web: [web[0]] }), undefined, KEY)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    await runToEnd(d, job.id, { maxEnrich: 0 })
    const rows = await sql<{ source: string; email: string | null; phone: string | null }>(`select source, email, phone from contacts where discovery_job_id = $1`, [job.id])
    expect(rows).toHaveLength(1) // one business, found on the web and on the map
    expect(rows[0]).toMatchObject({ email: 'info@gracemedical.ng', phone: '0803 123 4567' })
  })

  it('asks no web questions without a Tavily key', async () => {
    const net = fakeNet({ osm: { bbox, elements: [] }, web })
    const d = makeDeps(net)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    await runToEnd(d, job.id)
    expect(net.calls.some((c) => c.url.includes('tavily'))).toBe(false)
  })
})

describe("reading a business's own pages", () => {
  it("finds the email on the contact page, preferring the business's own domain", async () => {
    const elements = [{ type: 'node', id: 1, lat: 6.43, lon: 3.47, tags: { name: 'Cedar Clinic', amenity: 'clinic', website: 'https://cedar.ng' } }]
    const sites = {
      'https://cedar.ng/': '<html>Welcome</html>',
      'https://cedar.ng/contact': '<p>Write to someone@gmail.com or hello@cedar.ng, call 0809 111 2222</p>',
    }
    const d = makeDeps(fakeNet({ osm: { bbox, elements }, sites }))
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    const r = await runToEnd(d, job.id)
    expect((r.job.stats as any).emails_found).toBe(1)
    const [c] = await sql<{ email: string; phone: string; enriched_at: Date | null; email_status: string }>(`select email, phone, enriched_at, email_status from contacts where discovery_job_id = $1`, [job.id])
    expect(c.email).toBe('hello@cedar.ng')
    expect(c.phone).toBe('0809 111 2222')
    expect(c.enriched_at).not.toBeNull()
    const [ev] = await sql<{ method: string; source_url: string }>(`select method, source_url from contact_evidence where field = 'email' and method = 'page_read'`)
    expect(ev.source_url).toBe('https://cedar.ng/contact')
  })

  it('reads each business once, even when its pages give nothing', async () => {
    const elements = [{ type: 'node', id: 1, lat: 6.43, lon: 3.47, tags: { name: 'Cedar Clinic', amenity: 'clinic', website: 'https://cedar.ng' } }]
    const net = fakeNet({ osm: { bbox, elements } })
    const d = makeDeps(net)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    await runToEnd(d, job.id)
    await advanceJob(d, 'zome', job.id, { maxVerify: 0, minIntervalMs: 0 })
    expect(net.calls.filter((c) => c.url === 'https://cedar.ng/contact').length).toBe(1)
    const [c] = await sql<{ email: string | null; enriched_at: Date | null }>(`select email, enriched_at from contacts where discovery_job_id = $1`, [job.id])
    expect(c.email).toBeNull()
    expect(c.enriched_at).not.toBeNull()
  })

  it('does not take an email another contact already has', async () => {
    await sql(`insert into contacts (workspace_id, name, business, email) values ('zome', 'Someone Else', 'Other Co', 'hello@cedar.ng')`)
    const elements = [{ type: 'node', id: 1, lat: 6.43, lon: 3.47, tags: { name: 'Cedar Clinic', amenity: 'clinic', website: 'https://cedar.ng' } }]
    const d = makeDeps(fakeNet({ osm: { bbox, elements }, sites: { 'https://cedar.ng/contact': 'hello@cedar.ng' } }))
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['clinic'] })
    await runToEnd(d, job.id)
    const [c] = await sql<{ email: string | null }>(`select email from contacts where discovery_job_id = $1`, [job.id])
    expect(c.email).toBeNull()
  })

  it('reads a social page through the extract service', async () => {
    const web = [{ title: 'Lekki Smile Dental (@lekkismile) • Instagram photos and videos', url: 'https://www.instagram.com/lekkismile/', content: 'Dental clinic' }]
    const d = makeDeps(fakeNet({ osm: { bbox, elements: [] }, web, extract: 'Bookings: lekkismile@gmail.com' }), undefined, KEY)
    const job = await createJob(d, 'zome', { kind: 'dome', area: 'Ikate', categories: ['dentist'] })
    await runToEnd(d, job.id)
    const [c] = await sql<{ email: string | null; email_source: string | null }>(`select email, email_source from contacts where discovery_job_id = $1`, [job.id])
    expect(c).toMatchObject({ email: 'lekkismile@gmail.com', email_source: 'social' })
  })
})

describe('what the person sees: progress lines and the closing report', () => {
  it('says which places a round covered, then ends the run with a report from the database', async () => {
    const { startRun, execute } = await import('../src/runner')
    const elements = [{ type: 'node', id: 1, lat: 6.43, lon: 3.47, tags: { name: 'Cedar Clinic', amenity: 'clinic', 'contact:email': 'hi@cedar.ng', phone: '0809 111 2222' } }]
    const net = fakeNet({
      osm: { bbox, elements },
      web: [{ title: 'Grace Medical Centre', url: 'https://gracemedical.ng/', content: 'info@gracemedical.ng' }],
      model: [
        { calls: [{ name: 'start_discovery', args: { area: 'Ikate', categories: 'clinic' } }] },
        { content: 'Found two clinics in Ikate; Grace Medical looks strongest.' },
      ],
    })
    const d = makeDeps(net, undefined, KEY)
    const id = await startRun(d, 'zome', 'dome', 'Find clinics in Ikate', 'ask')
    await execute(d, 'zome', id)
    const steps = (await sql<{ text: string }>(`select text from steps where run_id = $1 order by id`, [id])).map((s) => s.text)
    expect(steps.some((t) => /^Searched Ikate: \d+ saved so far, \d+ with an email \(1 of 1 places done\)$/.test(t))).toBe(true)
    const [run] = await sql<{ answer: string }>(`select answer from runs where id = $1`, [id])
    expect(run.answer).toContain('Grace Medical looks strongest')
    expect(run.answer).toContain('**Report: Ikate**')
    expect(run.answer).toMatch(/\| Businesses saved \| 2 \|/)
    expect(run.answer).toMatch(/\| With an email \| 2 \(100%\) \|/)
    expect(run.answer).toContain('map 1 · web 1')
    expect(run.answer).toContain('Nothing has been sent.')
  })

  it('adds no report to a run that did not search', async () => {
    const { startRun, execute } = await import('../src/runner')
    const d = makeDeps(fakeNet({ model: [{ content: 'Hello.' }] }))
    const id = await startRun(d, 'zome', 'dome', 'Say hello', 'ask')
    await execute(d, 'zome', id)
    const [run] = await sql<{ answer: string }>(`select answer from runs where id = $1`, [id])
    expect(run.answer).toBe('Hello.')
  })
})

describe('the Surulere-and-Yaba run (12 Dec)', () => {
  it('a district named on its own means all its neighbourhoods', () => {
    expect(neighbourhoodsFor('Surulere, Lagos').places.length).toBeGreaterThan(3)
    expect(neighbourhoodsFor('Yaba').places).toContain('Akoka')
    expect(neighbourhoodsFor('Bode Thomas').places).toEqual(['Bode Thomas'])
  })

  it('web and map questions take turns, web first', () => {
    const plan = buildQueryMatrix('Surulere, Lagos', BOX, ['clinic', 'pharmacy'], true, true)
    expect(plan.slice(0, 4).map((e) => e.source)).toEqual(['web', 'osm', 'web', 'osm'])
    expect(new Set(plan.map((e) => e.id)).size).toBe(plan.length)
  })

  it('splits several places into one job each', async () => {
    const { splitAreas } = await import('../src/tools')
    expect(splitAreas('Surulere and Yaba')).toEqual(['Surulere, Lagos', 'Yaba, Lagos'])
    expect(splitAreas('Ikeja, Yaba & Surulere, Lagos')).toEqual(['Ikeja, Lagos', 'Yaba, Lagos', 'Surulere, Lagos'])
    expect(splitAreas('Surulere, Lagos')).toEqual(['Surulere, Lagos'])
  })

  it('asking again for an area already being searched continues it; two areas make two jobs', async () => {
    const { startRun, execute } = await import('../src/runner')
    const net = fakeNet({
      osm: { bbox, elements: [] }, web: [],
      model: [
        { calls: [{ name: 'start_discovery', args: { area: 'Surulere and Yaba', categories: 'clinic' } }] },
        { calls: [{ name: 'start_discovery', args: { area: 'Surulere, Lagos', categories: 'clinic' } }] },
        { content: 'Searching.' },
      ],
    })
    const d = makeDeps(net, undefined, KEY)
    const id = await startRun(d, 'zome', 'dome', 'Find clinics in Surulere and Yaba', 'ask')
    await execute(d, 'zome', id)
    const jobs = await sql<{ area: string }>(`select area from discovery_jobs order by id`)
    expect(jobs.map((j) => j.area)).toEqual(['Surulere, Lagos', 'Yaba, Lagos'])
  })
})
