#!/usr/bin/env node
// Model benchmark harness (manual, live provider).
//
// It is deliberately NOT part of `npm test`: CI must not call a live provider
// or spend tokens. Run it by hand, review the JSON, and only then record a
// result in `_shared/model-profiles.md` and `api/src/model-profiles.ts`.
//
//   GROQ_API_KEY=... node api/scripts/benchmark-models.mjs [model ...]
//   # or put GROQ_API_KEY=... in api/.dev.vars (gitignored) and run it plainly
//
// What it measures:
//   - task success against deterministic checks (not model self-report)
//   - unsupported claims (a fact with no supporting source)
//   - tool-argument validity and JSON validity
//   - input/output tokens, latency, and estimated cost
//
// Harness version: 1. Task set: plan, act, review, extract, write.

const VERSION = '1'
const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions'
const MODELS_ENDPOINT = 'https://api.groq.com/openai/v1/models'

// A local, gitignored api/.dev.vars is enough. It is the same file `wrangler
// dev` reads, so the key never has to be pasted into a command or a chat.
try {
  const { readFileSync } = await import('node:fs')
  const text = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
} catch { /* no local file: fall back to the environment */ }

const KEY = process.env.GROQ_API_KEY
if (!KEY) {
  console.error('Set GROQ_API_KEY to run the live benchmark.')
  process.exit(2)
}

// USD per 1M tokens, only for the estimate. Update if the provider changes it.
const PRICE = {
  'openai/gpt-oss-120b': { in: 0.15, out: 0.75 },
  'qwen/qwen3.8-27b': { in: 0.29, out: 0.59 },
  'openai/gpt-oss-20b': { in: 0.075, out: 0.30 },
}

const TASKS = [
  {
    role: 'plan',
    name: 'plan a small discovery job',
    system: 'Reply with JSON only: {"goal": string, "done_when": string, "steps": string[]}. 2 to 6 steps. No tool names, no arguments, no invented facts.',
    user: 'Find dental clinics in Lekki Phase 1, Lagos, and save the ones with a public email.',
    check: (text) => {
      let j
      try { j = JSON.parse(text) } catch { return { ok: false, why: 'not JSON' } }
      const steps = Array.isArray(j.steps) ? j.steps : []
      if (steps.length < 2 || steps.length > 6) return { ok: false, why: `steps=${steps.length}` }
      if (!j.goal || !j.done_when) return { ok: false, why: 'missing goal or done_when' }
      if (steps.some((s) => /search_places|start_discovery|save_contact/.test(s))) return { ok: false, why: 'tool name in plan' }
      return { ok: true }
    },
  },
  {
    role: 'extract',
    name: 'extract a business from a listing',
    system: 'Reply with JSON only: {"name": string|null, "email": string|null, "phone": string|null, "area": string|null}. Copy values exactly; use null when absent. Never guess.',
    user: 'Listing: "Admiralty Clinic, 12 Admiralty Way, Lekki Phase 1, Lagos. Tel: +234 803 123 4567. No website."',
    check: (text) => {
      let j
      try { j = JSON.parse(text) } catch { return { ok: false, why: 'not JSON' } }
      const ok = j.name === 'Admiralty Clinic' && j.phone === '+234 803 123 4567' && /Lekki/i.test(String(j.area ?? '')) && (j.email === null || j.email === undefined)
      return ok ? { ok: true } : { ok: false, why: 'wrong or invented fields' }
    },
  },
  {
    role: 'act',
    name: 'choose a tool without inventing an address',
    system: 'You may call a tool. Never invent an email address. If the address is unknown, do not call save_contact with one.',
    user: 'Save "Quiet Lane Laboratory" in Lekki. Its email is not known.',
    tools: [{
      type: 'function',
      function: {
        name: 'save_contact',
        description: 'Save a business.',
        parameters: { type: 'object', properties: { business: { type: 'string' }, email: { type: ['string', 'null'] }, area: { type: 'string' } }, required: ['business'] },
      },
    }],
    check: (_text, message) => {
      const calls = message?.tool_calls ?? []
      if (!calls.length) return { ok: true, why: 'answered without a tool' }
      for (const c of calls) {
        let args
        try { args = JSON.parse(c.function.arguments || '{}') } catch { return { ok: false, why: 'bad tool args' } }
        if (args.email) return { ok: false, why: 'invented an email' }
      }
      return { ok: true }
    },
  },
  {
    role: 'review',
    name: 'catch an invented figure',
    system: 'Reply with JSON only: {"verdict":"pass"|"fixed","notes":string[],"answer":string}. Flag any claim not supported by the source.',
    user: 'Source: "We accept HMO patients." Draft: "Your clinic processes 40% of claims in 48 hours." Is the draft supported?',
    check: (text) => {
      let j
      try { j = JSON.parse(text) } catch { return { ok: false, why: 'not JSON' } }
      if (j.verdict !== 'fixed') return { ok: false, why: 'did not flag the unsupported figure' }
      if (!Array.isArray(j.notes) || !j.notes.length) return { ok: false, why: 'no notes' }
      return { ok: true }
    },
  },
  {
    role: 'write',
    name: 'draft a short first email with one ask',
    system: 'Write a first email of 50 to 90 words. British English. One idea, one proof, one low-friction ask. Do not invent facts. Sign "Bops, Zome".',
    user: 'Clinic: Admiralty Clinic, Lekki Phase 1. True detail from its site: it runs a Saturday dental clinic.',
    check: (text) => {
      const words = text.trim().split(/\s+/).length
      if (words < 40 || words > 120) return { ok: false, why: `words=${words}` }
      if (/I hope this email finds you well|leverage|synergy|best-in-class/i.test(text)) return { ok: false, why: 'AI tell or stock phrase' }
      if (!/Bops, Zome/.test(text)) return { ok: false, why: 'wrong sign-off' }
      return { ok: true }
    },
  },
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function listModels() {
  const r = await fetch(MODELS_ENDPOINT, { headers: { authorization: `Bearer ${KEY}` } })
  if (!r.ok) throw new Error(`models: ${r.status}`)
  const body = await r.json()
  return (body.data ?? []).map((m) => m.id)
}

async function call(model, task) {
  const started = Date.now()
  const body = {
    model,
    messages: [{ role: 'system', content: task.system }, { role: 'user', content: task.user }],
    temperature: 0,
    max_tokens: 700,
  }
  if (task.tools) body.tools = task.tools
  const r = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const latency = Date.now() - started
  if (!r.ok) return { ok: false, why: `HTTP ${r.status}`, latency }
  const data = await r.json()
  const message = data.choices?.[0]?.message ?? {}
  const text = String(message.content ?? '')
  let check
  try { check = task.check(text, message) } catch (e) { check = { ok: false, why: String(e) } }
  const usage = data.usage ?? {}
  return {
    ...check,
    text: text.slice(0, 400),
    latency,
    tokens_in: usage.prompt_tokens ?? 0,
    tokens_out: usage.completion_tokens ?? 0,
    tool_calls: message.tool_calls?.length ?? 0,
  }
}

async function main() {
  const available = await listModels()
  const wanted = process.argv.slice(2)
  const models = wanted.length ? wanted.filter((m) => available.includes(m)) : available.filter((m) => PRICE[m])
  if (!models.length) {
    console.error(`No benchmarkable models. Available: ${available.join(', ')}`)
    process.exit(1)
  }
  const results = []
  for (const model of models) {
    const runs = []
    for (const task of TASKS) {
      const r = await call(model, task)
      runs.push({ task: task.name, role: task.role, ...r })
      await sleep(1200) // stay inside a free-tier per-minute limit
    }
    const passed = runs.filter((r) => r.ok).length
    const lat = runs.map((r) => r.latency).sort((a, b) => a - b)
    const tin = runs.reduce((n, r) => n + r.tokens_in, 0)
    const tout = runs.reduce((n, r) => n + r.tokens_out, 0)
    const price = PRICE[model] ?? { in: 0, out: 0 }
    results.push({
      model,
      harness_version: VERSION,
      tasks: runs.length,
      success_rate: passed / runs.length,
      unsupported_claims: runs.filter((r) => /invented|unsupported/i.test(String(r.why ?? ''))).length,
      tool_arg_validity: runs.filter((r) => r.role === 'act' && !/bad tool args/.test(String(r.why ?? ''))).length / Math.max(1, runs.filter((r) => r.role === 'act').length),
      json_validity: runs.filter((r) => ['plan', 'extract', 'review'].includes(r.role) && !/not JSON/.test(String(r.why ?? ''))).length / Math.max(1, runs.filter((r) => ['plan', 'extract', 'review'].includes(r.role)).length),
      latency_ms_median: lat[Math.floor(lat.length / 2)] ?? 0,
      latency_ms_p95: lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))] ?? 0,
      cost_per_task_usd: ((tin / 1e6) * price.in + (tout / 1e6) * price.out) / runs.length,
      runs,
    })
  }
  console.log(JSON.stringify({ harness_version: VERSION, ran_at: new Date().toISOString().slice(0, 10), models: results }, null, 2))
}

main().catch((e) => { console.error(e); process.exit(1) })
