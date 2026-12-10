import { resetHealth } from '../src/groq'
import { readFileSync, readdirSync } from 'node:fs'
import pg from 'pg'
import type { Deps, Env, Sql } from '../src/env'
import { makeApi } from '../src/api'

// Tests run against a real local Postgres (DATABASE_URL_TEST, default below),
// with the network replaced: Groq, Resend and Google Places answer from here.

const DB_URL = process.env.DATABASE_URL_TEST ?? 'postgres://za:za@localhost:5432/zome_agents_test'
export const pool = new pg.Pool({ connectionString: DB_URL, max: 4 })
export const sql: Sql = async (text, params = []) => (await pool.query(text, params as any[])).rows

// Apply every migration in order. Kept separate from `fresh` so a test can
// prove the migrations are safe to run twice.
export async function applyMigrations() {
  const dir = new URL('../migrations/', import.meta.url).pathname
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await pool.query(readFileSync(dir + f, 'utf8'))
}

export async function fresh() {
  await pool.query('drop schema if exists public cascade; create schema public;')
  await applyMigrations()
}

export const ENV: Env = {
  DATABASE_URL: DB_URL, GROQ_API_KEY: 'test-groq', RESEND_API_KEY: 'test-resend', PLACES_API_KEY: 'test-places',
  ALLOWED_EMAILS: 'bops@usezome.com', FROM_ADDRESS: 'Bops from Zome <bops@usezome.com>', REPLY_DOMAIN: 'reply.usezome.com',
  FORWARD_TO: 'bops@usezome.com', LOGIN_FROM: 'Zome Agents <agents@usezome.com>', WORKSPACE: 'zome', DISCOVERY_MIN_INTERVAL_MS: '0',
}

type Call = { url: string; body: any; headers: Record<string, string> }
type ModelTurn = { content?: string; calls?: { name: string; args: unknown }[] }

// A stand-in network. `model` is the script of turns Groq will answer with.
export function fakeNet(opts: { model?: ModelTurn[]; places?: unknown[]; resendFails?: boolean; sites?: Record<string, string>; osm?: { bbox?: string[]; elements: unknown[] }; retired?: string[]; available?: string[]; zome?: Record<string, unknown>; zomeStatus?: number; plan?: unknown; review?: unknown; busy?: { times: number; wait: string }; badCall?: number; overpassDown?: boolean | 'html'; learn?: unknown; nominatimDown?: boolean; web?: { title: string; url: string; content: string }[]; extract?: string; dnsMx?: boolean; dns?: Record<string, string[]> } = {}) {
  const calls: Call[] = []
  const model = [...(opts.model ?? [])]
  let n = 0
  const f = (async (input: any, init: any = {}) => {
    const url = String(input)
    let body: any = null
    try { body = init.body ? JSON.parse(init.body) : null } catch { body = init.body }
    calls.push({ url, body, headers: init.headers ?? {} })
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    if (url.includes('api.groq.com/openai/v1/models')) return json({ data: (opts.available ?? ['openai/gpt-oss-120b', 'llama-3.1-8b-instant', 'whisper-large-v3']).map((id) => ({ id, active: true })) })
    if (url.includes('api.groq.com') && opts.retired?.includes(body?.model)) return json({ error: { message: `The model \`${body.model}\` does not exist or you do not have access to it.`, code: 'model_not_found' } }, 404)
    // Groq's per-minute limit, the first few times
    if (url.endsWith('/chat/completions') && opts.busy && opts.busy.times > 0) {
      opts.busy.times--
      return json({ error: { message: `Rate limit reached for model on tokens per minute (TPM). Please try again in ${opts.busy.wait}. Need more tokens?`, code: 'rate_limit_exceeded' } }, 429)
    }
    // a tool call that does not fit its schema, the first few times
    if (url.endsWith('/chat/completions') && opts.badCall && !String(body?.messages?.[0]?.content ?? '').startsWith('[[')) {
      opts.badCall--
      return json({ error: { message: 'tool call validation failed: parameters for tool zome_businesses did not match schema: errors: [`/status`: expected string, but got null]', code: 'tool_use_failed' } }, 400)
    }
    // the planning and review calls answer from opts, apart from the agent's script
    const sys0 = String(body?.messages?.[0]?.content ?? '')
    if (url.includes('api.groq.com') && sys0.startsWith('[[plan]]')) return json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(opts.plan ?? { steps: [] }) } }], usage: { prompt_tokens: 50, completion_tokens: 10 } })
    if (url.includes('api.groq.com') && sys0.startsWith('[[learn]]')) return json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(opts.learn ?? { lessons: [] }) } }], usage: { prompt_tokens: 60, completion_tokens: 10 } })
    if (url.includes('api.groq.com') && sys0.startsWith('[[review]]')) return json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(opts.review ?? { verdict: 'pass', notes: [] }) } }], usage: { prompt_tokens: 80, completion_tokens: 10 } })
    if (url.includes('api.groq.com')) {
      const t = model.shift()
      if (!t) return json({ error: { message: 'script ran out' } }, 400)
      const tool_calls = t.calls?.map((c) => ({ id: `call_${++n}`, type: 'function', function: { name: c.name, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) } }))
      // streamed: the text in small pieces, each tool call split in two, usage last
      if (body?.stream) {
        const ev: unknown[] = []
        for (const piece of (t.content ?? '').match(/.{1,5}/gs) ?? []) ev.push({ choices: [{ delta: { content: piece } }] })
        tool_calls?.forEach((tc, index) => {
          const a = tc.function.arguments, half = Math.floor(a.length / 2)
          ev.push({ choices: [{ delta: { tool_calls: [{ index, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: a.slice(0, half) } }] } }] })
          ev.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: a.slice(half) } }] } }] })
        })
        ev.push({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })
        return new Response(ev.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      }
      return json({ choices: [{ message: { role: 'assistant', content: t.content ?? null, tool_calls } }], usage: { prompt_tokens: 100, completion_tokens: 20 } })
    }
    if (url.includes('api.resend.com')) return opts.resendFails ? json({ message: 'domain not verified' }, 403) : json({ id: `re_${++n}` })
    if (url.includes('/v1/agents/')) {
      if (opts.zomeStatus) return json({ type: 'Unauthorized' }, opts.zomeStatus)
      const path = url.split('/v1/agents/')[1].split('?')[0]
      return opts.zome && path in opts.zome ? json(opts.zome[path]) : json({ error: 'no' }, 404)
    }
    if (url.includes('api.tavily.com/extract')) return json({ results: [{ url: body?.urls?.[0], raw_content: opts.extract ?? '' }] })
    if (url.includes('api.tavily.com')) return json({ results: opts.web ?? [] })
    if (url.includes('cloudflare-dns.com')) {
      const q = new URL(url).searchParams, qtype = q.get('type'), qname = (q.get('name') ?? '').toLowerCase()
      // address lookups (the safe fetcher's DNS check): public unless the test says otherwise
      if (qtype === 'A' || qtype === 'AAAA') {
        const forced = opts.dns?.[qname]
        const answers = forced !== undefined ? forced : qtype === 'A' ? ['93.184.216.34'] : []
        return json({ Status: 0, Answer: answers.filter((ip) => (qtype === 'A') === !ip.includes(':')).map((ip) => ({ type: qtype === 'A' ? 1 : 28, data: ip })) })
      }
      return json({ Status: 0, Answer: opts.dnsMx === false ? [] : [{ type: 15, data: '10 mail.example.' }] })
    }
    if (url.includes('nominatim') && opts.nominatimDown) return new Response('<html>blocked</html>', { status: 200 })
    if (url.includes('nominatim.openstreetmap.org')) return json(opts.osm?.bbox ? [{ boundingbox: opts.osm.bbox, display_name: 'Lekki' }] : [])
    if (url.includes('overpass-api.de') && opts.overpassDown) return opts.overpassDown === 'html' ? new Response('<html>Too busy</html>', { status: 200, headers: { 'content-type': 'text/html' } }) : json({}, 522)
    if (url.includes('photon.komoot.io')) return json({ features: [{ properties: { extent: [3.43, 6.47, 3.6, 6.42] } }] })
    if (url.includes('/api/interpreter')) return json({ elements: opts.osm?.elements ?? [] })
    if (url.includes('places.googleapis.com')) return json({ places: opts.places ?? [] })
    if (opts.sites && url in opts.sites) return new Response(opts.sites[url], { headers: { 'content-type': 'text/html' } })
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  // more: add turns to the script later in a test
  return { fetch: f, calls, more: (...t: ModelTurn[]) => { model.push(...t) }, sent: () => calls.filter((c) => c.url.includes('resend')).map((c) => c.body) }
}

export function makeDeps(net = fakeNet(), now = () => new Date('2026-12-07T09:00:00Z'), env: Partial<Env> = {}): Deps {
  resetHealth() // each test starts with every model healthy
  return { env: { ...ENV, ...env }, sql, fetch: net.fetch, now }
}

// The API with work run inline, and a client that keeps the session cookie.
export function client(d: Deps) {
  const app = makeApi({ deps: () => d, later: async (_c, p) => { await p } })
  let cookie = ''
  const req = async (method: string, path: string, body?: unknown, raw = false) => {
    const r = await app.request(path, {
      method, headers: { 'content-type': raw ? 'text/csv' : 'application/json', cookie },
      body: body === undefined ? undefined : raw ? String(body) : JSON.stringify(body),
    }, ENV)
    const set = r.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    const text = await r.text()
    let parsed: any = null
    try { parsed = JSON.parse(text) } catch { /* a stream, or empty */ }
    return { status: r.status, body: parsed, text }
  }
  return { req, get cookie() { return cookie } }
}

// Sign in through the real flow: read the code out of the email that was "sent".
export async function signIn(d: Deps, net: ReturnType<typeof fakeNet>) {
  const c = client(d)
  await c.req('POST', '/api/auth/code', { email: 'bops@usezome.com' })
  const code = /(\d{6})/.exec(net.sent().at(-1).subject)![1]
  const r = await c.req('POST', '/api/auth/verify', { email: 'bops@usezome.com', code })
  if (r.status !== 200) throw new Error('sign-in failed')
  return c
}

// the agent's own working calls, without planning and review
export const chats = (net: { calls: { url: string; body: any }[] }) =>
  net.calls.filter((x) => x.url.endsWith('/chat/completions') && !String(x.body?.messages?.[0]?.content ?? '').startsWith('[['))
