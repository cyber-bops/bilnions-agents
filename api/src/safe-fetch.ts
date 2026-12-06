import type { Deps } from './env'

// The only way the platform fetches a URL that a model, a user, a merchant
// record or a search result supplied.
//
// What it enforces, in code, for every hop of a request:
//   - http and https only, no credentials in the URL, ports 80 and 443 only
//   - no localhost, internal-looking names, cloud metadata names or IP literals
//     in a private, loopback, link-local, multicast or reserved range (v4 or v6,
//     including IPv4-mapped and NAT64 forms)
//   - every A and AAAA answer for the host must be public (DNS over HTTPS)
//   - redirects are followed by hand, re-validated on each hop, and capped
//   - one overall deadline, a response-size cap and a content-type allowlist
//   - sensitive query values are redacted from anything that is reported
//
// KNOWN LIMIT (documented, not hidden): a Worker cannot resolve a name itself
// and cannot pin the connection to the address that was checked. The check
// resolves the host over DoH and then `fetch` resolves it again. A hostile DNS
// server could answer differently the second time (DNS rebinding). This module
// narrows that window but cannot close it. See docs/SECURITY_SSRF.md.

export const CRAWLER_UA = 'BilnionsBot/1.0 (+https://agents.usezome.com)'

export type SafeFetchOptions = {
  maxRedirects?: number            // default 3
  maxBytes?: number                // default 400_000
  timeoutMs?: number               // overall deadline across all hops, default 8_000
  accept?: string[]                // allowed content types (prefix match); default HTML/text/JSON
  method?: 'GET' | 'HEAD'
  headers?: Record<string, string>
}

export type SafeFetchErrorCode =
  | 'invalid_url' | 'bad_scheme' | 'credentials' | 'bad_port' | 'blocked_host' | 'blocked_ip'
  | 'dns_no_answer' | 'dns_unavailable' | 'too_many_redirects' | 'redirect_invalid'
  | 'timeout' | 'network' | 'content_type' | 'too_large' | 'http_error'

export type SafeFetchResult =
  | { ok: true; url: string; status: number; contentType: string; body: string; truncated: boolean; redirects: string[] }
  | { ok: false; code: SafeFetchErrorCode; message: string; url: string; status?: number; redirects: string[] }

const DEFAULT_ACCEPT = ['text/html', 'application/xhtml+xml', 'text/plain', 'application/json', 'application/ld+json']
const ALLOWED_PORTS = new Set(['', '80', '443'])

// ---------------------------------------------------------------- redaction

const SENSITIVE_KEY = /^(.*[-_])?(token|key|secret|password|passwd|pwd|auth|authorization|sig|signature|session|sid|code|otp|credential|bearer|jwt)([-_].*)?$/i

// A URL safe to put in a log, an event or an error: no credentials, and the
// value of any sensitive-looking query parameter replaced.
export function redactUrl(input: string): string {
  let u: URL
  try { u = new URL(input) } catch { return String(input).replace(/\/\/[^/@\s]*@/, '//[redacted]@').slice(0, 200) }
  u.username = ''
  u.password = ''
  for (const k of [...u.searchParams.keys()]) if (SENSITIVE_KEY.test(k)) u.searchParams.set(k, '[redacted]')
  u.hash = ''
  return u.toString().slice(0, 300)
}

// ------------------------------------------------------------- IP checking

function parseIPv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (!m) return null
  const p = m.slice(1).map(Number)
  return p.every((n) => n >= 0 && n <= 255) ? p : null
}

export function isBlockedIPv4(ip: string): boolean {
  const p = parseIPv4(ip)
  if (!p) return true // unparseable: treat as blocked
  const [a, b, c] = p
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||        // carrier-grade NAT
    (a === 169 && b === 254) ||                  // link-local, includes cloud metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||         // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) ||         // TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||     // benchmarking
    (a === 198 && b === 51 && c === 100) ||      // TEST-NET-2
    (a === 203 && b === 0 && c === 113) ||       // TEST-NET-3
    a >= 224                                      // multicast, reserved, broadcast
  )
}

// Expand an IPv6 literal (no brackets) to eight 16-bit groups, or null.
function parseIPv6(input: string): number[] | null {
  let s = input.toLowerCase().split('%')[0] // drop a zone id
  if (!s.includes(':')) return null
  // a trailing dotted IPv4 becomes two groups
  const lastColon = s.lastIndexOf(':')
  const tail = s.slice(lastColon + 1)
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail)
    if (!v4) return null
    s = `${s.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups: string[]
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length
    if (fill < 1) return null
    groups = [...head, ...Array(fill).fill('0'), ...rest]
  } else groups = head
  if (groups.length !== 8) return null
  const out = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN))
  return out.some(Number.isNaN) ? null : out
}

export function isBlockedIPv6(ip: string): boolean {
  const g = parseIPv6(ip)
  if (!g) return true
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  if (g.every((x) => x === 0)) return true                                   // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true        // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedIPv4(v4(g[6], g[7]))   // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return isBlockedIPv4(v4(g[6], g[7]))                       // ::a.b.c.d (deprecated)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isBlockedIPv4(v4(g[6], g[7])) // 64:ff9b::/96 NAT64
  if (g[0] === 0x2002) return isBlockedIPv4(v4(g[1], g[2]))                   // 6to4 embeds an IPv4
  if (g[0] === 0x2001 && g[1] === 0) return true                              // Teredo
  if ((g[0] & 0xfe00) === 0xfc00) return true                                 // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true                                 // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true                                 // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true                                 // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true                         // documentation
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true    // 100::/64 discard
  return false
}

export function isBlockedIp(ip: string): boolean {
  const s = ip.replace(/^\[|\]$/g, '')
  return s.includes(':') ? isBlockedIPv6(s) : isBlockedIPv4(s)
}

const BLOCKED_NAME = /(^|\.)(localhost|localdomain|local|internal|intranet|corp|home|lan|private|test|invalid|onion)$/i
const METADATA_NAMES = new Set(['metadata', 'metadata.google.internal', 'instance-data', 'instance-data.ec2.internal'])

// ---------------------------------------------------------- URL validation

export type Checked = { ok: true; url: URL; host: string; literalIp: boolean } | { ok: false; code: SafeFetchErrorCode; message: string }

// Everything that can be decided without the network.
export function checkUrl(input: unknown): Checked {
  const raw = String(input ?? '').trim()
  if (!raw || raw.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(raw)) return { ok: false, code: 'invalid_url', message: 'That is not a valid web address.' }
  let url: URL
  try { url = new URL(raw) } catch { return { ok: false, code: 'invalid_url', message: 'That is not a valid web address.' } }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, code: 'bad_scheme', message: 'Only http and https addresses can be read.' }
  if (url.username || url.password) return { ok: false, code: 'credentials', message: 'Addresses with a username or password are not read.' }
  if (!ALLOWED_PORTS.has(url.port)) return { ok: false, code: 'bad_port', message: 'Only the standard web ports are allowed.' }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!host) return { ok: false, code: 'invalid_url', message: 'That is not a valid web address.' }
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1)
    return isBlockedIPv6(ip) ? { ok: false, code: 'blocked_ip', message: 'That address points to a private or reserved network.' } : { ok: true, url, host: ip, literalIp: true }
  }
  // the URL parser normalises decimal, hex and octal IPv4 forms to dotted decimal
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return isBlockedIPv4(host) ? { ok: false, code: 'blocked_ip', message: 'That address points to a private or reserved network.' } : { ok: true, url, host, literalIp: true }
  }
  if (/^[0-9x.]+$/i.test(host)) return { ok: false, code: 'blocked_ip', message: 'That address is not a normal host name.' } // leftover numeric forms
  if (METADATA_NAMES.has(host) || BLOCKED_NAME.test(host) || !host.includes('.')) return { ok: false, code: 'blocked_host', message: 'That host name is not a public website.' }
  return { ok: true, url, host, literalIp: false }
}

// ------------------------------------------------------------------- DNS

type DohAnswer = { type?: number; data?: string }
async function dohLookup(d: Deps, host: string, type: 'A' | 'AAAA', signal: AbortSignal): Promise<string[] | null> {
  try {
    const r = await d.fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal })
    if (!r.ok) return null
    const body = (await r.json().catch(() => null)) as { Status?: number; Answer?: DohAnswer[] } | null
    if (!body) return null
    const want = type === 'A' ? 1 : 28
    return (body.Answer ?? []).filter((a) => a.type === want && typeof a.data === 'string').map((a) => a.data as string)
  } catch { return null }
}

// Fail closed: if the lookup cannot be completed, the host is not fetched.
export async function resolvePublic(d: Deps, host: string, signal: AbortSignal): Promise<{ ok: true } | { ok: false; code: SafeFetchErrorCode; message: string }> {
  const [a, aaaa] = await Promise.all([dohLookup(d, host, 'A', signal), dohLookup(d, host, 'AAAA', signal)])
  if (a === null && aaaa === null) return { ok: false, code: 'dns_unavailable', message: 'The address could not be checked, so it was not read.' }
  const all = [...(a ?? []), ...(aaaa ?? [])]
  if (!all.length) return { ok: false, code: 'dns_no_answer', message: 'That host name does not resolve.' }
  if (all.some(isBlockedIp)) return { ok: false, code: 'blocked_ip', message: 'That host name points to a private or reserved network.' }
  return { ok: true }
}

// ----------------------------------------------------------------- fetch

// Reads at most maxBytes. The deadline is raced against every read, so a server
// that stalls mid-body cannot hold the caller even if the runtime ignores the signal.
async function readCapped(r: Response, maxBytes: number, signal: AbortSignal): Promise<{ text: string; truncated: boolean }> {
  if (!r.body) return { text: '', truncated: false }
  const reader = r.body.getReader()
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new Error('timeout'))
    signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
  })
  aborted.catch(() => {})
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>
    try { chunk = await Promise.race([reader.read(), aborted]) } catch (e) { await reader.cancel().catch(() => {}); throw e }
    const { done, value } = chunk
    if (done) break
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.slice(0, maxBytes - total))
      total = maxBytes
      truncated = true
      await reader.cancel().catch(() => {})
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const buf = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { buf.set(c, at); at += c.byteLength }
  return { text: new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(buf), truncated }
}

export async function safeFetch(d: Deps, input: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const maxRedirects = opts.maxRedirects ?? 3
  const maxBytes = opts.maxBytes ?? 400_000
  const accept = opts.accept ?? DEFAULT_ACCEPT
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? 8_000)
  const redirects: string[] = []
  let current = String(input ?? '')

  const fail = (code: SafeFetchErrorCode, message: string, status?: number): SafeFetchResult =>
    ({ ok: false, code, message, url: redactUrl(current), status, redirects })

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const checked = checkUrl(current)
    if (!checked.ok) return fail(hop === 0 ? checked.code : 'redirect_invalid', checked.message)
    if (!checked.literalIp) {
      const dns = await resolvePublic(d, checked.host, deadline)
      if (!dns.ok) return deadline.aborted ? fail('timeout', 'The website took too long to answer.') : fail(hop === 0 ? dns.code : 'redirect_invalid', dns.message)
    }
    let r: Response
    try {
      r = await d.fetch(checked.url.toString(), {
        method: opts.method ?? 'GET',
        redirect: 'manual',
        headers: { 'user-agent': CRAWLER_UA, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1', ...(opts.headers ?? {}) },
        signal: deadline,
      })
    } catch {
      return deadline.aborted ? fail('timeout', 'The website took too long to answer.') : fail('network', 'The website could not be reached.')
    }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      await r.body?.cancel().catch(() => {})
      let next: string
      try { next = new URL(r.headers.get('location') as string, checked.url).toString() } catch { return fail('redirect_invalid', 'The website redirected somewhere invalid.') }
      redirects.push(redactUrl(next))
      if (hop === maxRedirects) return fail('too_many_redirects', 'The website redirected too many times.')
      current = next
      continue
    }
    const contentType = (r.headers.get('content-type') ?? '').toLowerCase()
    if (opts.method === 'HEAD') {
      await r.body?.cancel().catch(() => {})
      return r.status < 400 ? { ok: true, url: redactUrl(checked.url.toString()), status: r.status, contentType, body: '', truncated: false, redirects } : fail('http_error', `The website answered ${r.status}.`, r.status)
    }
    if (r.status >= 400) {
      await r.body?.cancel().catch(() => {})
      return fail('http_error', `The website answered ${r.status}.`, r.status)
    }
    if (!accept.some((t) => contentType.startsWith(t))) {
      await r.body?.cancel().catch(() => {})
      return fail('content_type', 'The page is not a kind of content that is read.', r.status)
    }
    const declared = Number(r.headers.get('content-length') ?? 0)
    if (declared > maxBytes * 20) { await r.body?.cancel().catch(() => {}); return fail('too_large', 'The page is too large to read.', r.status) }
    try {
      const { text, truncated } = await readCapped(r, maxBytes, deadline)
      return { ok: true, url: redactUrl(checked.url.toString()), status: r.status, contentType, body: text, truncated, redirects }
    } catch {
      return deadline.aborted ? fail('timeout', 'The website took too long to answer.') : fail('network', 'The page could not be read.')
    }
  }
  return fail('too_many_redirects', 'The website redirected too many times.')
}
