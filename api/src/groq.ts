import type { Deps } from './env'
import { Cancelled } from './cancel'
import { PREFERRED_IDS, type Provider, type ModelRequest, type ModelResult } from './model-registry'

// Groq speaks the OpenAI chat-completions format, tools included.
export type Msg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ToolSpec = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }

export type Reply = { message: { content: string | null; tool_calls?: ToolCall[] }; usage: { prompt_tokens: number; completion_tokens: number }; model: string; switchedFrom?: string; stoodIn?: { from: string; why: string } }

// Best first. Groq retires models, so the list on the account decides: these
// are only the order of preference among what is there.
export const PREFERRED = PREFERRED_IDS // the single registry, src/model-registry.ts
// models that are not for chat
const NOT_CHAT = /whisper|tts|guard|embed|distil|playai|orpheus|compound|prompt-guard/i

export async function listModels(d: Deps): Promise<string[]> {
  if (!d.env.GROQ_API_KEY) return []
  // bounded: this runs before planning and reviewing, and a hang here would freeze the whole run
  const r = await d.fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${d.env.GROQ_API_KEY}` }, signal: AbortSignal.timeout(8_000) }).catch(() => null)
  if (!r || !r.ok) return []
  const body = (await r.json().catch(() => ({}))) as { data?: { id: string; active?: boolean }[] }
  return (body.data ?? []).filter((m) => m.active !== false && !NOT_CHAT.test(m.id)).map((m) => m.id)
}

export function bestOf(available: string[]): string | null {
  return PREFERRED.find((m) => available.includes(m)) ?? available[0] ?? null
}

// Groq answers 429 when busy and 5xx when it stumbles: wait and try again,
// twice, before giving up.
// Groq is busy (its per-minute limit); the run pauses this long and carries on.
export class Busy extends Error {
  constructor(public waitSec: number, message: string) { super(message) }
}

// The request is bigger than this model accepts on this plan (Groq's 413).
// Another model, or a shorter request, may still go through.
export class TooBig extends Error {}

// How long Groq asks us to wait: the Retry-After header, or "try again in 4.49s".
export function waitFor(r: Response, message = ''): number {
  const h = Number(r.headers.get('retry-after'))
  if (h > 0) return Math.ceil(h)
  const m = /try again in (?:(\d+)m)?([\d.]+)s/i.exec(message)
  return m ? Math.ceil(Number(m[1] ?? 0) * 60 + Number(m[2])) : 10
}

// A model that keeps failing or stops answering (5xx, a timeout): set aside for a while.
export class Down extends Error {}

// --- each model's health, from what Groq tells us -------------------------
// Every reply carries the model's remaining tokens this minute and requests
// today, and when each resets (x-ratelimit-* headers). Kept in this worker's
// memory: enough to switch before a limit is hit, and to skip a model that is
// failing, without a database round trip on every turn.
type Health = { tokens?: number; tokensBack?: number; dayOutUntil?: number; downUntil?: number; fails: number }
const health = new Map<string, Health>()
let modelsCache: { at: number; list: string[] } | null = null
const h = (m: string) => { let x = health.get(m); if (!x) { x = { fails: 0 }; health.set(m, x) } return x }
export function resetHealth() { health.clear(); modelsCache = null }

// "7.66s", "2m59.56s", "1h2m3s" -> seconds
function seconds(v: string | null): number {
  if (!v) return 0
  const m = /(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?(?:([\d.]+)ms)?/.exec(v)
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + Number(m[4] ?? 0) / 1000 : 0
}
function noteLimits(model: string, r: Response) {
  const now = Date.now(), x = h(model)
  const tok = r.headers.get('x-ratelimit-remaining-tokens'), req = r.headers.get('x-ratelimit-remaining-requests')
  if (tok !== null) { x.tokens = Number(tok); x.tokensBack = now + seconds(r.headers.get('x-ratelimit-reset-tokens')) * 1000 }
  // requests are counted per day: with almost none left, rest it until they come back
  if (req !== null && Number(req) <= 1) x.dayOutUntil = now + Math.max(60, seconds(r.headers.get('x-ratelimit-reset-requests'))) * 1000
}
function failed(model: string) { const x = h(model); x.fails++; if (x.fails >= 2) { x.downUntil = Date.now() + 120_000; x.fails = 0 } }
// can this model take a request of about `need` tokens right now?
function why(model: string, need: number): string | null {
  const x = health.get(model), now = Date.now()
  if (!x) return null
  if (x.downUntil && x.downUntil > now) return 'was not answering properly'
  if (x.dayOutUntil && x.dayOutUntil > now) return 'has used its requests for today'
  if (x.tokens !== undefined && x.tokensBack && x.tokensBack > now && x.tokens < need) return 'was close to its limit for this minute'
  return null
}
export async function onAccount(d: Deps): Promise<string[]> {
  if (modelsCache && Date.now() - modelsCache.at < 5 * 60_000) return modelsCache.list
  const list = await listModels(d).catch(() => [])
  if (list.length) modelsCache = { at: Date.now(), list }
  return list
}

// Short waits happen here; anything longer becomes a pause the run resumes from.
type Body = { choices?: { message: Reply['message']; finish_reason?: string | null }[]; usage?: Reply['usage']; error?: { message?: string; code?: string } }

// A turn that stops being active (Stop pressed, or a newer Worker took over) aborts
// `outer`, and the model call stops with it instead of spending tokens nobody will read.
const either = (a: AbortSignal, b?: AbortSignal): AbortSignal => {
  if (!b) return a
  const c = new AbortController(), go = () => c.abort()
  if (a.aborted || b.aborted) c.abort()
  a.addEventListener('abort', go, { once: true }); b.addEventListener('abort', go, { once: true })
  return c.signal
}
// A stream that goes quiet this long has stalled; waiting out the full 90s only freezes the run.
const STALL_MS = 30_000

async function post(d: Deps, body: Record<string, unknown>, onText?: (t: string) => void, outer?: AbortSignal) {
  const model = String(body.model)
  for (let attempt = 0; ; attempt++) {
    if (outer?.aborted) throw new Cancelled()
    let r: Response
    try {
      r = await d.fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', signal: either(AbortSignal.timeout(90_000), outer),
        headers: { authorization: `Bearer ${d.env.GROQ_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify(onText ? { ...body, stream: true, stream_options: { include_usage: true } } : body),
      })
    } catch (e) {
      if (outer?.aborted) throw new Cancelled()
      // no answer at all (a timeout, a dropped connection)
      if (attempt < 1) continue
      failed(model)
      throw new Down(`${model} did not answer: ${(e as Error).message}`)
    }
    noteLimits(model, r)
    const streamed = onText && r.ok && (r.headers.get('content-type') ?? '').includes('event-stream')
    let json: Body
    try {
      json = (streamed ? await readStream(r, onText!, outer) : await r.json().catch(() => ({}))) as Body
    } catch (e) {
      // the stream broke or stalled part-way: do not replay it (the words already went to the screen)
      if (e instanceof Cancelled) throw e
      failed(model)
      throw new Down(`${model} stopped answering part-way: ${(e as Error).message}`)
    }
    // while streaming, Groq reports a failed request inside a 200: treat it as the 400 it is
    if (streamed && json.error && !json.choices) r = new Response(null, { status: json.error.code === 'request_too_large' ? 413 : 400, headers: r.headers })
    if (r.status === 413 || json.error?.code === 'request_too_large') throw new TooBig(json.error?.message ?? 'The request is too large for this model')
    if (r.status === 429 || r.status >= 500) {
      const wait = r.status === 429 ? waitFor(r, json.error?.message) : 2 * (attempt + 1)
      if (attempt < 2 && wait <= 3) { await new Promise((res) => setTimeout(res, (wait + 0.5) * 1000)); continue }
      if (r.status >= 500) { failed(model); throw new Down(`${model} is having trouble (${r.status})`) }
      // a daily limit: rest this model until it comes back; the next one answers
      if (wait > 120 || /per day|\(RPD\)|\(TPD\)/i.test(json.error?.message ?? '')) h(model).dayOutUntil = Date.now() + wait * 1000
      throw new Busy(Math.min(wait + 1, 120), json.error?.message ?? 'Groq is busy')
    }
    if (r.ok) h(model).fails = 0
    return { r, body: json }
  }
}

// A streamed reply, put back together into the same shape as a plain one. The
// text is passed on as it arrives; tool calls come in pieces, by index.
async function readStream(r: Response, onText: (t: string) => void, outer?: AbortSignal): Promise<Body> {
  let content = '', usage: Reply['usage'] | undefined, error: Body['error'], finish: string | null = null
  const calls: ToolCall[] = []
  const reader = r.body!.getReader(), dec = new TextDecoder()
  let buf = ''
  for (;;) {
    if (outer?.aborted) { reader.cancel().catch(() => {}); throw new Cancelled() }
    let stall: ReturnType<typeof setTimeout> | undefined
    const { value, done } = await Promise.race([
      reader.read(),
      new Promise<never>((_, no) => { stall = setTimeout(() => { reader.cancel().catch(() => {}); no(new Error(`no data for ${STALL_MS / 1000}s`)) }, STALL_MS) }),
    ]).finally(() => clearTimeout(stall))
    if (done) break
    buf += dec.decode(value, { stream: true })
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      let ev: any
      try { ev = JSON.parse(data) } catch { continue }
      if (ev.error) error = ev.error
      const u = ev.usage ?? ev.x_groq?.usage
      if (u) usage = { prompt_tokens: u.prompt_tokens ?? 0, completion_tokens: u.completion_tokens ?? 0 }
      if (ev.choices?.[0]?.finish_reason) finish = ev.choices[0].finish_reason
      const delta = ev.choices?.[0]?.delta
      if (!delta) continue
      if (delta.content) { content += delta.content; onText(delta.content) }
      for (const tc of delta.tool_calls ?? []) {
        const c = (calls[tc.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } })
        if (tc.id) c.id = tc.id
        if (tc.function?.name) c.function.name += tc.function.name
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments
      }
    }
  }
  if (error && !content && !calls.length) return { error }
  const tool_calls = calls.filter(Boolean)
  return { choices: [{ message: { content: content || null, tool_calls: tool_calls.length ? tool_calls : undefined }, finish_reason: finish }], usage }
}

// Each Groq model has its own limits. The chosen model answers unless it is
// near its limit, used up for today or failing; then the next ready model on
// the account answers this one call, and the agent keeps its own model.
type StoodIn = { from: string; why: string }
async function standIn<T>(d: Deps, model: string, need: number, call: (m: string) => Promise<T>): Promise<{ res: T; used: string; stoodIn?: StoodIn }> {
  const list = await onAccount(d)
  const order = [model, ...PREFERRED.filter((m) => m !== model && list.includes(m))]
  const ready = order.filter((m) => !why(m, need))
  let wait = Infinity, last: Error | null = null, reason = why(model, need)
  for (const m of ready.length ? ready : [model]) {
    try {
      const res = await call(m)
      return { res, used: m, stoodIn: m === model ? undefined : { from: model, why: reason ?? 'was busy' } }
    } catch (e) {
      if (e instanceof Busy) { wait = Math.min(wait, e.waitSec); if (m === model) reason = 'was busy' }
      else if (e instanceof TooBig) { if (m === model) reason = 'could not take a request this long' }
      else if (e instanceof Down) { if (m === model) reason = 'was not answering properly' }
      else throw e
      last = e as Error
    }
  }
  // a model skipped for its minute limit will be back soon: wait for it rather than fail
  const now = Date.now()
  for (const m of order) {
    const x = health.get(m)
    if (x?.tokensBack && x.tokensBack > now && !(x.downUntil && x.downUntil > now) && !(x.dayOutUntil && x.dayOutUntil > now)) wait = Math.min(wait, Math.ceil((x.tokensBack - now) / 1000) + 1)
  }
  // some model was only busy: wait for it; otherwise say what went wrong
  if (wait !== Infinity) throw new Busy(wait, last?.message ?? 'Groq is busy')
  throw last ?? new Busy(30, 'No model is ready')
}

// about how many tokens a request will use: its text, plus room for the reply
const tokensFor = (body: unknown, reply: number) => Math.ceil(JSON.stringify(body).length / 3.5) + reply

// Groq counts the room reserved for the reply (max_tokens) against the minute's
// token budget before the model writes a word. 1,500 reserved on every turn
// meant a tool-calling turn that writes 100 tokens still cost 1,500 of the
// minute. A tool turn is short (a call and its arguments); only the final
// answer needs room, so the turns that call tools reserve less.
export const REPLY_TOKENS = { tools: 1200, answer: 1500 }
export type ChatOpts = { signal?: AbortSignal; maxTokens?: number }

async function once(d: Deps, model: string, messages: Msg[], tools: ToolSpec[], onText?: (t: string) => void, o: ChatOpts = {}) {
  return post(d, { model, messages, tools: tools.length ? tools : undefined, tool_choice: tools.length ? 'auto' : undefined, temperature: 0.3, max_tokens: o.maxTokens ?? (tools.length ? REPLY_TOKENS.tools : REPLY_TOKENS.answer) }, onText, o.signal)
}

// `onText` receives the reply's words as Groq writes them.
export async function chat(d: Deps, model: string, messages: Msg[], tools: ToolSpec[], onText?: (t: string) => void, o: ChatOpts = {}): Promise<Reply> {
  if (!d.env.GROQ_API_KEY) throw new Error('The model is not connected: GROQ_API_KEY is not set')
  const need = tokensFor({ messages, tools }, o.maxTokens ?? (tools.length ? REPLY_TOKENS.tools : REPLY_TOKENS.answer))
  let { res: { r, body }, used, stoodIn } = await standIn(d, model, need, (m) => once(d, m, messages, tools, onText, o))
  let switchedFrom: string | undefined
  // the model was retired or is not on this account: use the best one that is
  const gone = r.status === 404 || body.error?.code === 'model_not_found' || body.error?.code === 'model_decommissioned' || /decommissioned|does not exist/i.test(body.error?.message ?? '')
  if (!r.ok && gone) {
    const next = bestOf((await listModels(d)).filter((m) => m !== model))
    if (next) {
      ;({ r, body } = await once(d, next, messages, tools, onText, o))
      used = next; switchedFrom = model
    }
  }
  // the model wrote a tool call that does not fit the tool: tell it what was wrong and let it try again
  for (let n = 0; n < 2 && r.status === 400 && isBadToolCall(body.error); n++) {
    const fix: Msg = { role: 'user', content: `Your last tool call was rejected: ${body.error?.message ?? 'it did not match the tool'}. Call the tool again with valid arguments. Leave out any optional argument you do not need instead of sending null.` }
    ;({ r, body } = await once(d, used, [...messages, fix], tools, onText, o))
  }
  // still writing broken tool calls after two corrections: let another model try
  if (r.status === 400 && isBadToolCall(body.error)) {
    const other = PREFERRED.find((m) => m !== used && (modelsCache?.list ?? []).includes(m) && !why(m, need))
    if (other) {
      const next = await once(d, other, messages, tools, onText, o).catch((e) => { if (e instanceof Cancelled) throw e; return null })
      if (next?.r.ok && next.body.choices?.[0]) { stoodIn = { from: model, why: 'kept writing tool calls that did not work' }; used = other; ({ r, body } = next) }
    }
  }
  if (!r.ok || !body.choices?.[0]) throw new Error(`Groq refused the request (${r.status}): ${body.error?.message ?? 'no reason given'}`)
  let message = body.choices[0].message
  let usage = body.usage ?? { prompt_tokens: 0, completion_tokens: 0 }
  // The shorter reservation on tool turns can cut a long written answer off mid-sentence.
  // Ask once for the rest, so the person never sees half an answer.
  if (body.choices[0].finish_reason === 'length' && !message.tool_calls?.length && message.content) {
    const more = await once(d, used, [...messages, { role: 'assistant', content: message.content }, { role: 'user', content: 'Your answer was cut off. Continue from exactly where it stopped, without repeating anything.' }], [], onText, { ...o, maxTokens: 900 }).catch((e) => { if (e instanceof Cancelled) throw e; return null })
    const extra = more?.r.ok ? more.body.choices?.[0]?.message.content : null
    if (extra) {
      message = { ...message, content: message.content + extra }
      usage = { prompt_tokens: usage.prompt_tokens + (more!.body.usage?.prompt_tokens ?? 0), completion_tokens: usage.completion_tokens + (more!.body.usage?.completion_tokens ?? 0) }
    }
  }
  return { message, usage, model: used, switchedFrom, stoodIn: switchedFrom ? undefined : stoodIn }
}

const isBadToolCall = (e?: { message?: string; code?: string }) => e?.code === 'tool_use_failed' || /tool call validation failed|failed to call a function/i.test(e?.message ?? '')

// A short structured answer (a plan, a review): JSON back, read leniently.
export async function think<T>(d: Deps, model: string, system: string, user: string, maxTokens = 900): Promise<{ data: T | null; usage: Reply['usage']; model?: string }> {
  if (!d.env.GROQ_API_KEY) return { data: null, usage: { prompt_tokens: 0, completion_tokens: 0 } }
  let models = [model]
  // a plan or a review is a nice-to-have: when every model is busy, go without
  let first
  try { first = await standIn(d, model, tokensFor({ system, user }, maxTokens), (m) => post(d, { model: m, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2, max_tokens: maxTokens, response_format: { type: 'json_object' } })) }
  catch (e) { if (e instanceof Busy || e instanceof TooBig || e instanceof Down) return { data: null, usage: { prompt_tokens: 0, completion_tokens: 0 } }; throw e }
  const { r, body } = first.res
  let res = { r, body }
  let answered = first.used
  if (!r.ok && r.status === 404) {
    const next = bestOf((await listModels(d)).filter((m) => !models.includes(m)))
    if (next) { models = [next]; answered = next; res = await post(d, { model: next, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2, max_tokens: maxTokens, response_format: { type: 'json_object' } }) }
  }
  const usage = res.body.usage ?? { prompt_tokens: 0, completion_tokens: 0 }
  const text = res.body.choices?.[0]?.message?.content ?? ''
  if (!res.r.ok || !text) return { data: null, usage, model: answered }
  try { return { data: JSON.parse(text) as T, usage, model: answered } } catch { /* fall through */ }
  const m = /\{[\s\S]*\}/.exec(text)
  try { return { data: m ? (JSON.parse(m[0]) as T) : null, usage, model: answered } } catch { return { data: null, usage, model: answered } }
}

// Models set aside right now (busy, failing, used up for the day), for routing.
export function unavailableModels(models: readonly string[], need: number): string[] {
  return models.filter((m) => why(m, need) !== null)
}

/**
 * The Groq adapter as a shared Provider. Same stand-in, rate-limit and health handling
 * as chat() and think(); provider failures come back as an explicit errorCode, never a throw.
 */
export function groqProvider(d: Deps): Provider {
  return {
    name: 'groq',
    async complete(model: string, req: ModelRequest): Promise<ModelResult> {
      const t0 = Date.now(), zero = { tokensIn: 0, tokensOut: 0 }
      const fail = (errorCode: NonNullable<ModelResult['errorCode']>, used = model): ModelResult => ({ ok: false, text: '', model: used, usage: zero, latencyMs: Date.now() - t0, errorCode })
      if (!d.env.GROQ_API_KEY) return fail('unavailable')
      const maxTokens = req.maxTokens ?? 900
      try {
        const { res: { r, body }, used } = await standIn(d, model, tokensFor({ system: req.system, user: req.user }, maxTokens),
          (m) => post(d, { model: m, messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }], temperature: 0.2, max_tokens: maxTokens }))
        if (r.status === 404) return fail('not_found', used)
        // a rejected key or no access is the provider being unusable, not a malformed reply
        if (r.status === 401 || r.status === 403) return fail('unavailable', used)
        const text = body.choices?.[0]?.message?.content ?? ''
        if (!r.ok || !text) return fail('invalid_response', used)
        return { ok: true, text, model: used, usage: { tokensIn: body.usage?.prompt_tokens ?? 0, tokensOut: body.usage?.completion_tokens ?? 0 }, latencyMs: Date.now() - t0 }
      } catch (e) {
        if (e instanceof Busy) return fail('busy')
        if (e instanceof TooBig) return fail('too_big')
        if (e instanceof Down) return fail('down')
        throw e // an unexpected bug is not a provider failure; do not hide it
      }
    },
  }
}
