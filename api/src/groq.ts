import type { Deps } from './env'

// Groq speaks the OpenAI chat-completions format, tools included.
export type Msg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ToolSpec = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }

export type Reply = { message: { content: string | null; tool_calls?: ToolCall[] }; usage: { prompt_tokens: number; completion_tokens: number }; model: string; switchedFrom?: string }

// Best first. Groq retires models, so the list on the account decides: these
// are only the order of preference among what is there.
export const PREFERRED = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'llama-3.3-70b-versatile', 'moonshotai/kimi-k2-instruct', 'qwen/qwen3-32b', 'openai/gpt-oss-20b', 'meta-llama/llama-4-maverick-17b-128e-instruct', 'llama-3.1-8b-instant']
// models that are not for chat
const NOT_CHAT = /whisper|tts|guard|embed|distil|playai|orpheus|compound|prompt-guard/i

export async function listModels(d: Deps): Promise<string[]> {
  if (!d.env.GROQ_API_KEY) return []
  const r = await d.fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${d.env.GROQ_API_KEY}` } })
  if (!r.ok) return []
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

// Short waits happen here; anything longer becomes a pause the run resumes from.
type Body = { choices?: { message: Reply['message'] }[]; usage?: Reply['usage']; error?: { message?: string; code?: string } }

async function post(d: Deps, body: Record<string, unknown>, onText?: (t: string) => void) {
  for (let attempt = 0; ; attempt++) {
    const r = await d.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${d.env.GROQ_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(onText ? { ...body, stream: true, stream_options: { include_usage: true } } : body),
    })
    const streamed = onText && r.ok && (r.headers.get('content-type') ?? '').includes('event-stream')
    const json = (streamed ? await readStream(r, onText!) : await r.json().catch(() => ({}))) as Body
    if (r.status === 413 || json.error?.code === 'request_too_large') throw new TooBig(json.error?.message ?? 'The request is too large for this model')
    if (r.status === 429 || r.status >= 500) {
      const wait = r.status === 429 ? waitFor(r, json.error?.message) : 2 * (attempt + 1)
      if (attempt < 2 && wait <= 3) { await new Promise((res) => setTimeout(res, (wait + 0.5) * 1000)); continue }
      if (r.status === 429) throw new Busy(Math.min(wait + 1, 120), json.error?.message ?? 'Groq is busy')
    }
    return { r, body: json }
  }
}

// A streamed reply, put back together into the same shape as a plain one. The
// text is passed on as it arrives; tool calls come in pieces, by index.
async function readStream(r: Response, onText: (t: string) => void): Promise<Body> {
  let content = '', usage: Reply['usage'] | undefined, error: Body['error']
  const calls: ToolCall[] = []
  const reader = r.body!.getReader(), dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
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
  return { choices: [{ message: { content: content || null, tool_calls: tool_calls.length ? tool_calls : undefined } }], usage }
}

// Each Groq model has its own per-minute limit. When the chosen one is busy, the
// next free model on the account answers this one call; the agent keeps its model.
async function standIn<T>(d: Deps, model: string, call: (m: string) => Promise<T>): Promise<{ res: T; used: string }> {
  try { return { res: await call(model), used: model } } catch (e) {
    if (!(e instanceof Busy) && !(e instanceof TooBig)) throw e
    let wait = e instanceof Busy ? e.waitSec : Infinity
    const others = PREFERRED.filter((m) => m !== model)
    const onAccount = await listModels(d)
    for (const m of others.filter((x) => onAccount.includes(x))) {
      try { return { res: await call(m), used: m } } catch (x) {
        if (x instanceof Busy) wait = Math.min(wait, x.waitSec)
        else if (!(x instanceof TooBig)) throw x
      }
    }
    // some model was only busy: wait for it; every one refused the size: say so
    if (wait !== Infinity) throw new Busy(wait, e.message)
    throw new TooBig(e.message)
  }
}

async function once(d: Deps, model: string, messages: Msg[], tools: ToolSpec[], onText?: (t: string) => void) {
  return post(d, { model, messages, tools: tools.length ? tools : undefined, tool_choice: tools.length ? 'auto' : undefined, temperature: 0.3, max_tokens: 1500 }, onText)
}

// `onText` receives the reply's words as Groq writes them.
export async function chat(d: Deps, model: string, messages: Msg[], tools: ToolSpec[], onText?: (t: string) => void): Promise<Reply> {
  if (!d.env.GROQ_API_KEY) throw new Error('The model is not connected: GROQ_API_KEY is not set')
  let { res: { r, body }, used } = await standIn(d, model, (m) => once(d, m, messages, tools, onText))
  let switchedFrom: string | undefined
  // the model was retired or is not on this account: use the best one that is
  const gone = r.status === 404 || body.error?.code === 'model_not_found' || body.error?.code === 'model_decommissioned' || /decommissioned|does not exist/i.test(body.error?.message ?? '')
  if (!r.ok && gone) {
    const next = bestOf((await listModels(d)).filter((m) => m !== model))
    if (next) {
      ;({ r, body } = await once(d, next, messages, tools, onText))
      used = next; switchedFrom = model
    }
  }
  // the model wrote a tool call that does not fit the tool: tell it what was wrong and let it try again
  for (let n = 0; n < 2 && r.status === 400 && isBadToolCall(body.error); n++) {
    const fix: Msg = { role: 'user', content: `Your last tool call was rejected: ${body.error?.message ?? 'it did not match the tool'}. Call the tool again with valid arguments. Leave out any optional argument you do not need instead of sending null.` }
    ;({ r, body } = await once(d, used, [...messages, fix], tools, onText))
  }
  if (!r.ok || !body.choices?.[0]) throw new Error(`Groq refused the request (${r.status}): ${body.error?.message ?? 'no reason given'}`)
  return { message: body.choices[0].message, usage: body.usage ?? { prompt_tokens: 0, completion_tokens: 0 }, model: used, switchedFrom }
}

const isBadToolCall = (e?: { message?: string; code?: string }) => e?.code === 'tool_use_failed' || /tool call validation failed|failed to call a function/i.test(e?.message ?? '')

// A short structured answer (a plan, a review): JSON back, read leniently.
export async function think<T>(d: Deps, model: string, system: string, user: string, maxTokens = 900): Promise<{ data: T | null; usage: Reply['usage'] }> {
  if (!d.env.GROQ_API_KEY) return { data: null, usage: { prompt_tokens: 0, completion_tokens: 0 } }
  let models = [model]
  // a plan or a review is a nice-to-have: when every model is busy, go without
  let first
  try { first = await standIn(d, model, (m) => post(d, { model: m, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2, max_tokens: maxTokens, response_format: { type: 'json_object' } })) }
  catch (e) { if (e instanceof Busy || e instanceof TooBig) return { data: null, usage: { prompt_tokens: 0, completion_tokens: 0 } }; throw e }
  const { r, body } = first.res
  let res = { r, body }
  if (!r.ok && r.status === 404) {
    const next = bestOf((await listModels(d)).filter((m) => !models.includes(m)))
    if (next) { models = [next]; res = await post(d, { model: next, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2, max_tokens: maxTokens, response_format: { type: 'json_object' } }) }
  }
  const usage = res.body.usage ?? { prompt_tokens: 0, completion_tokens: 0 }
  const text = res.body.choices?.[0]?.message?.content ?? ''
  if (!res.r.ok || !text) return { data: null, usage }
  try { return { data: JSON.parse(text) as T, usage } } catch { /* fall through */ }
  const m = /\{[\s\S]*\}/.exec(text)
  try { return { data: m ? (JSON.parse(m[0]) as T) : null, usage } } catch { return { data: null, usage } }
}
