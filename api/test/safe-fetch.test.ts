import { describe, it, expect } from 'vitest'
import { safeFetch, checkUrl, isBlockedIp, redactUrl, CRAWLER_UA } from '../src/safe-fetch'
import type { Deps } from '../src/env'

// SSRF regression suite. No database and no real network: DNS and the website
// are simulated, and every request the fetcher makes is recorded.

type Site = { status?: number; headers?: Record<string, string>; body?: string | (() => Response); hang?: boolean }
function world(opts: { dns?: Record<string, string[] | 'fail'>; sites?: Record<string, Site> } = {}) {
  const calls: { url: string; init: any }[] = []
  const fetchFn = (async (input: any, init: any = {}) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.includes('cloudflare-dns.com')) {
      const q = new URL(url).searchParams
      const name = q.get('name') ?? '', type = q.get('type')
      const rec = opts.dns?.[name]
      if (rec === 'fail') return new Response('no', { status: 500 })
      const ips = rec ?? ['93.184.216.34']
      const want = type === 'A' ? 1 : 28
      return new Response(JSON.stringify({ Status: 0, Answer: ips.filter((ip) => (want === 1) === !ip.includes(':')).map((data) => ({ type: want, data })) }), { headers: { 'content-type': 'application/json' } })
    }
    const site = opts.sites?.[url]
    if (!site) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } })
    if (site.hang) return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    if (typeof site.body === 'function') return site.body()
    return new Response(site.body ?? '<html>ok</html>', { status: site.status ?? 200, headers: { 'content-type': 'text/html', ...(site.headers ?? {}) } })
  }) as typeof fetch
  const d = { env: {} as any, sql: (async () => []) as any, fetch: fetchFn, now: () => new Date('2026-12-06T10:00:00Z') } as Deps
  const pageCalls = () => calls.filter((c) => !c.url.includes('cloudflare-dns.com'))
  return { d, calls, pageCalls }
}

// AbortSignal.timeout timers do not keep a bare Node process alive; hold it open while a timeout test runs.
async function alive<T>(fn: () => Promise<T>): Promise<T> {
  const t = setInterval(() => {}, 10)
  try { return await fn() } finally { clearInterval(t) }
}

describe('address ranges', () => {
  const blocked4 = ['10.0.0.1', '10.255.255.255', '127.0.0.1', '127.1.2.3', '169.254.169.254', '169.254.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.1']
  for (const ip of blocked4) it(`blocks IPv4 ${ip}`, () => expect(isBlockedIp(ip)).toBe(true))
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '172.15.255.255', '1.1.1.1']) it(`allows public IPv4 ${ip}`, () => expect(isBlockedIp(ip)).toBe(false))

  const blocked6 = ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'fec0::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '2001:db8::1', '2002:7f00:1::1', '2001:0:1234::1', '0:0:0:0:0:0:0:1']
  for (const ip of blocked6) it(`blocks IPv6 ${ip}`, () => expect(isBlockedIp(ip)).toBe(true))
  for (const ip of ['2606:4700:4700::1111', '2a00:1450:4009:81b::200e', '::ffff:8.8.8.8']) it(`allows public IPv6 ${ip}`, () => expect(isBlockedIp(ip)).toBe(false))
  it('treats an unparseable address as blocked', () => { expect(isBlockedIp('not-an-ip')).toBe(true); expect(isBlockedIp('1:2:3')).toBe(true) })
})

describe('URL checks without the network', () => {
  const cases: [string, string][] = [
    ['http://127.0.0.1/', 'blocked_ip'], ['http://10.1.2.3/admin', 'blocked_ip'], ['http://192.168.0.1/', 'blocked_ip'],
    ['http://169.254.169.254/latest/meta-data/', 'blocked_ip'], ['http://[::1]/', 'blocked_ip'], ['http://[fe80::1]/', 'blocked_ip'],
    ['http://[fd00::1]/', 'blocked_ip'], ['http://[::ffff:127.0.0.1]/', 'blocked_ip'],
    // the URL parser turns these numeric spellings of 127.0.0.1 into the dotted form
    ['http://2130706433/', 'blocked_ip'], ['http://0x7f000001/', 'blocked_ip'], ['http://0177.0.0.1/', 'blocked_ip'], ['http://127.1/', 'blocked_ip'],
    ['http://localhost/', 'blocked_host'], ['http://app.localhost/', 'blocked_host'], ['http://metadata.google.internal/computeMetadata/v1/', 'blocked_host'],
    ['http://printer.local/', 'blocked_host'], ['http://intranet/', 'blocked_host'], ['http://db.internal/', 'blocked_host'],
    ['ftp://example.com/', 'bad_scheme'], ['file:///etc/passwd', 'bad_scheme'], ['javascript:alert(1)', 'bad_scheme'], ['gopher://example.com/', 'bad_scheme'], ['data:text/html,hi', 'bad_scheme'],
    ['http://user:pass@example.com/', 'credentials'], ['https://admin@example.com/', 'credentials'],
    ['http://example.com:22/', 'bad_port'], ['http://example.com:6379/', 'bad_port'], ['https://example.com:8443/', 'bad_port'],
    ['', 'invalid_url'], ['not a url', 'invalid_url'], ['http://', 'invalid_url'], ['http://exa mple.com/', 'invalid_url'], ['http://example.com/\u0000', 'invalid_url'], ['https://' + 'a'.repeat(3000) + '.com', 'invalid_url'],
  ]
  for (const [url, code] of cases) it(`rejects ${JSON.stringify(url).slice(0, 60)} as ${code}`, () => {
    const r = checkUrl(url)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe(code)
  })
  it('accepts ordinary public addresses and the standard ports', () => {
    for (const u of ['https://example.com/', 'http://example.com/contact', 'https://example.com:443/', 'http://example.com:80/', 'https://clinic.example.org/about?x=1']) expect(checkUrl(u).ok).toBe(true)
  })
  it('does not throw on odd input', () => {
    for (const v of [null, undefined, 42, {}, [], '%%%', 'http://[::1', 'http://[zz]/']) expect(() => checkUrl(v as any)).not.toThrow()
  })
})

describe('DNS validation', () => {
  it('refuses a public-looking name that resolves to a private address', async () => {
    const w = world({ dns: { 'evil.example': ['10.0.0.5'] }, sites: { 'https://evil.example/': {} } })
    const r = await safeFetch(w.d, 'https://evil.example/')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('blocked_ip')
    expect(w.pageCalls().length).toBe(0) // never connected
  })
  it('refuses when ANY answer is private (mixed records)', async () => {
    const w = world({ dns: { 'mixed.example': ['93.184.216.34', '127.0.0.1'] } })
    const r = await safeFetch(w.d, 'https://mixed.example/')
    expect(r.ok).toBe(false)
    expect(w.pageCalls().length).toBe(0)
  })
  it('refuses a name that resolves to a private IPv6 address', async () => {
    const w = world({ dns: { 'v6.example': ['fd00::1'] } })
    const r = await safeFetch(w.d, 'https://v6.example/')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('blocked_ip')
  })
  it('refuses a name that resolves to the metadata address', async () => {
    const w = world({ dns: { 'meta.example': ['169.254.169.254'] } })
    const r = await safeFetch(w.d, 'https://meta.example/')
    expect(r.ok).toBe(false)
  })
  it('fails closed when DNS cannot be checked', async () => {
    const w = world({ dns: { 'down.example': 'fail' }, sites: { 'https://down.example/': {} } })
    const r = await safeFetch(w.d, 'https://down.example/')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('dns_unavailable')
    expect(w.pageCalls().length).toBe(0)
  })
  it('refuses a name with no address records', async () => {
    const w = world({ dns: { 'none.example': [] } })
    const r = await safeFetch(w.d, 'https://none.example/')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('dns_no_answer')
  })
})

describe('redirects', () => {
  it('follows a redirect to another public site, validating it', async () => {
    const w = world({ sites: { 'http://a.example/': { status: 301, headers: { location: 'https://b.example/home' } }, 'https://b.example/home': { body: '<html>hello</html>' } } })
    const r = await safeFetch(w.d, 'http://a.example/')
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.body).toContain('hello'); expect(r.redirects.length).toBe(1) }
  })
  it('never lets fetch follow a redirect by itself', async () => {
    const w = world({ sites: { 'https://a.example/': {} } })
    await safeFetch(w.d, 'https://a.example/')
    expect(w.pageCalls().every((c) => c.init.redirect === 'manual')).toBe(true)
  })
  for (const target of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://10.0.0.1/', 'http://localhost:8080/', 'file:///etc/passwd', 'http://user:pw@example.com/', 'http://example.com:22/']) {
    it(`blocks a redirect to ${target}`, async () => {
      const w = world({ sites: { 'https://a.example/': { status: 302, headers: { location: target } } } })
      const r = await safeFetch(w.d, 'https://a.example/')
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('redirect_invalid')
      expect(w.pageCalls().length).toBe(1) // only the first hop was ever requested
    })
  }
  it('blocks a redirect to a name that resolves to a private address', async () => {
    const w = world({ dns: { 'inner.example': ['192.168.1.9'] }, sites: { 'https://a.example/': { status: 302, headers: { location: 'https://inner.example/' } }, 'https://inner.example/': {} } })
    const r = await safeFetch(w.d, 'https://a.example/')
    expect(r.ok).toBe(false)
    expect(w.pageCalls().length).toBe(1)
  })
  it('stops a redirect loop', async () => {
    const w = world({ sites: { 'https://a.example/': { status: 302, headers: { location: 'https://a.example/' } } } })
    const r = await safeFetch(w.d, 'https://a.example/')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('too_many_redirects')
    expect(w.pageCalls().length).toBeLessThanOrEqual(4)
  })
  it('honours a lower redirect limit', async () => {
    const w = world({ sites: { 'https://a.example/': { status: 302, headers: { location: 'https://b.example/' } }, 'https://b.example/': { status: 302, headers: { location: 'https://c.example/' } }, 'https://c.example/': {} } })
    const r = await safeFetch(w.d, 'https://a.example/', { maxRedirects: 1 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('too_many_redirects')
  })
  it('rejects a malformed Location header', async () => {
    const w = world({ sites: { 'https://a.example/': { status: 302, headers: { location: 'http://[bad' } } } })
    const r = await safeFetch(w.d, 'https://a.example/')
    expect(r.ok).toBe(false)
  })
  it('sends only a user agent and accept header on every hop', async () => {
    const w = world({ sites: { 'https://a.example/': { status: 302, headers: { location: 'https://b.example/' } }, 'https://b.example/': {} } })
    await safeFetch(w.d, 'https://a.example/')
    for (const c of w.pageCalls()) expect(Object.keys(c.init.headers).sort()).toEqual(['accept', 'user-agent'])
  })
})

describe('response limits', () => {
  it('truncates an oversized body at the cap', async () => {
    const big = 'x'.repeat(50_000)
    const w = world({ sites: { 'https://a.example/': { body: big } } })
    const r = await safeFetch(w.d, 'https://a.example/', { maxBytes: 1000 })
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.body.length).toBe(1000); expect(r.truncated).toBe(true) }
  })
  it('does not flag a body under the cap', async () => {
    const w = world({ sites: { 'https://a.example/': { body: 'short' } } })
    const r = await safeFetch(w.d, 'https://a.example/')
    if (r.ok) { expect(r.truncated).toBe(false); expect(r.body).toBe('short') }
    expect(r.ok).toBe(true)
  })
  it('refuses a response that declares an enormous size', async () => {
    const w = world({ sites: { 'https://a.example/': { headers: { 'content-length': '999999999' } } } })
    const r = await safeFetch(w.d, 'https://a.example/', { maxBytes: 1000 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('too_large')
  })
  it('refuses content types that are not read', async () => {
    for (const ct of ['application/pdf', 'image/png', 'application/octet-stream', 'video/mp4']) {
      const w = world({ sites: { 'https://a.example/': { headers: { 'content-type': ct } } } })
      const r = await safeFetch(w.d, 'https://a.example/')
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('content_type')
    }
  })
  it('times out a server that never answers', async () => {
    await alive(async () => {
      const w = world({ sites: { 'https://a.example/': { hang: true } } })
      const started = Date.now()
      const r = await safeFetch(w.d, 'https://a.example/', { timeoutMs: 60 })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('timeout')
      expect(Date.now() - started).toBeLessThan(2000)
    })
  })
  it('applies ONE deadline across redirect hops', async () => {
    await alive(async () => {
      const w = world({ sites: { 'https://a.example/': { status: 302, headers: { location: 'https://b.example/' } }, 'https://b.example/': { hang: true } } })
      const r = await safeFetch(w.d, 'https://a.example/', { timeoutMs: 80 })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('timeout')
    })
  })
  it('times out a body that stalls mid-stream', async () => {
    await alive(async () => {
      const stall = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('partial')) } }), { headers: { 'content-type': 'text/html' } })
      const w = world({ sites: { 'https://a.example/': { body: stall } } })
      const r = await safeFetch(w.d, 'https://a.example/', { timeoutMs: 80 })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.code).toBe('timeout')
    })
  })
  it('reports HTTP errors without a body', async () => {
    const w = world({ sites: { 'https://a.example/': { status: 403 } } })
    const r = await safeFetch(w.d, 'https://a.example/')
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.code).toBe('http_error'); expect(r.status).toBe(403) }
  })
})

describe('requests and reporting', () => {
  it('identifies itself with the crawler user agent', async () => {
    const w = world({ sites: { 'https://a.example/': {} } })
    await safeFetch(w.d, 'https://a.example/')
    expect(w.pageCalls()[0].init.headers['user-agent']).toBe(CRAWLER_UA)
    expect(CRAWLER_UA).toMatch(/^BilnionsBot\//)
  })
  it('does not reveal secrets in a returned error or a redirect record', async () => {
    const w = world({ sites: { 'https://a.example/x?token=SECRET123&page=2': { status: 302, headers: { location: 'http://127.0.0.1/?api_key=SECRET456' } } } })
    const r = await safeFetch(w.d, 'https://a.example/x?token=SECRET123&page=2')
    expect(r.ok).toBe(false)
    const text = JSON.stringify(r)
    expect(text).not.toContain('SECRET123')
    expect(text).not.toContain('SECRET456')
  })
  it('redacts credentials and sensitive query values', () => {
    const u = redactUrl('https://user:hunter2@example.com/p?token=abc&page=2&API_KEY=k&session_id=s&sig=z&x=1#frag')
    expect(u).not.toContain('hunter2')
    expect(u).not.toContain('token=abc')
    expect(u).not.toContain('API_KEY=k')
    expect(u).not.toContain('session_id=s')
    expect(u).not.toContain('sig=z')
    expect(u).toContain('page=2')
    expect(u).toContain('x=1')
    expect(u).not.toContain('frag')
  })
  it('redacts even when the URL cannot be parsed', () => {
    expect(redactUrl('http://user:pw@')).not.toContain('pw')
  })
  it('a HEAD check returns no body', async () => {
    const w = world({ sites: { 'https://a.example/': {} } })
    const r = await safeFetch(w.d, 'https://a.example/', { method: 'HEAD' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.body).toBe('')
  })
})
