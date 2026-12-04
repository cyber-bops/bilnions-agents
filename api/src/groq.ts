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

// How long Groq asks us to wait: the Retry-After header, or "try again in 4.49s".
export function waitFor(r: Response, message = ''): number {
  const h = Number(r.headers.get('retry-after'))
  if (h > 0) return Math.ceil(h)
  const m = /try again in (?:(\d+)m)?([\d.]+)s/i.exec(message)
  return m ? Math.ceil(Number(m[1] ?? 0) * 60 + Number(m[2])) : 10
}

// Short waits happen here; anything longer becomes a pause the run resumes from.
async function post(d: Deps, body: unknown) {
  for (let attempt = 0; ; attempt++) {
    const r = await d.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${d.env.GROQ_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = (await r.json().catch(() => ({}))) as { choices?: { message: Reply['message'] }[]; usage?: Reply['usage']; error?: { message?: string; code?: string } }
    if (r.status === 429 || r.status >= 500) {
      const wait = r.status === 429 ? waitFor(r, json.error?.message) : 2 * (attempt + 1)
      if (attempt < 2 && wait <= 8) { await new Promise((res) => setTimeout(res, (wait + 0.5) * 1000)); continue }
      if (r.status === 429) throw new Busy(Math.min(wait + 1, 120), json.error?.message ?? 'Groq is busy')
    }
    return { r, body: json }
  }
}

async function once(d: Deps, model: string, messages: Msg[], tools: ToolSpec[]) {
  return post(d, { model, messages, tools: tools.length ? tools : undefined, tool_choice: tools.length ? 'auto' : undefined, temperature: 0.3, max_tokens: 1500 })
}

export async function chat(d: Deps, model: string, messages: Msg[], tools: ToolSpec[]): Promise<Reply> {
  if (!d.env.GROQ_API_KEY) throw new Error('The model is not connected: GROQ_API_KEY is not set')
  let { r, body } = await once(d, model, messages, tools)
  let used = model, switchedFrom: string | undefined
  // the model was retired or is not on this account: use the best one that is
  const gone = r.status === 404 || body.error?.code === 'model_not_found' || body.error?.code === 'model_decommissioned' || /decommissioned|does not exist/i.test(body.error?.message ?? '')
  if (!r.ok && gone) {
    const next = bestOf((await listModels(d)).filter((m) => m !== model))
    if (next) {
      ;({ r, body } = await once(d, next, messages, tools))
      used = next; switchedFrom = model
    }
  }
  // the model wrote a tool call that does not fit the tool: tell it what was wrong and let it try again
  for (let n = 0; n < 2 && r.status === 400 && isBadToolCall(body.error); n++) {
    const fix: Msg = { role: 'user', content: `Your last tool call was rejected: ${body.error?.message ?? 'it did not match the tool'}. Call the tool again with valid arguments. Leave out any optional argument you do not need instead of sending null.` }
    ;({ r, body } = await once(d, used, [...messages, fix], tools))
  }
  if (!r.ok || !body.choices?.[0]) throw new Error(`Groq refused the request (${r.status}): ${body.error?.message ?? 'no reason given'}`)
  return { message: body.choices[0].message, usage: body.usage ?? { prompt_tokens: 0, completion_tokens: 0 }, model: used, switchedFrom }
}

const isBadToolCall = (e?: { message?: string; code?: string }) => e?.code === 'tool_use_failed' || /tool call validation failed|failed to call a function/i.test(e?.message ?? '')

// A short structured answer (a plan, a review): JSON back, read leniently.
export async function think<T>(d: Deps, model: string, system: string, user: string, maxTokens = 900): Promise<{ data: T | null; usage: Reply['usage'] }> {
  if (!d.env.GROQ_API_KEY) return { data: null, usage: { prompt_tokens: 0, completion_tokens: 0 } }
  let models = [model]
  const { r, body } = await post(d, { model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.2, max_tokens: maxTokens, response_format: { type: 'json_object' } })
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
