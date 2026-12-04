import type { Deps } from './env'

// Groq speaks the OpenAI chat-completions format, tools included.
export type Msg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ToolSpec = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }

export type Reply = { message: { content: string | null; tool_calls?: ToolCall[] }; usage: { prompt_tokens: number; completion_tokens: number } }

export async function chat(d: Deps, model: string, messages: Msg[], tools: ToolSpec[]): Promise<Reply> {
  if (!d.env.GROQ_API_KEY) throw new Error('The model is not connected: GROQ_API_KEY is not set')
  const r = await d.fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${d.env.GROQ_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, tools: tools.length ? tools : undefined, tool_choice: tools.length ? 'auto' : undefined, temperature: 0.3, max_tokens: 1500 }),
  })
  const body = (await r.json().catch(() => ({}))) as { choices?: { message: Reply['message'] }[]; usage?: Reply['usage']; error?: { message?: string } }
  if (!r.ok || !body.choices?.[0]) throw new Error(`Groq refused the request (${r.status}): ${body.error?.message ?? 'no reason given'}`)
  return { message: body.choices[0].message, usage: body.usage ?? { prompt_tokens: 0, completion_tokens: 0 } }
}
