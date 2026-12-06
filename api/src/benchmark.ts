// Provider-independent benchmark scorer. It runs fixed tasks against any Provider
// and scores them with deterministic checks (never the model's own opinion).
// CI uses a mock Provider; live numbers come only from running this against a real
// provider by hand, and none are recorded here.
import { estimateCostUsd, type Provider, type TaskCategory } from './model-registry'

export type BenchTask = { id: string; task: TaskCategory; system: string; user: string; check: (text: string) => { ok: boolean; why?: string }; json?: boolean }

const parse = (t: string): any => { try { return JSON.parse(t) } catch { return undefined } }
export const BENCH_TASKS: BenchTask[] = [
  { id: 'extract-listing', task: 'extraction', json: true,
    system: 'Reply with JSON only: {"name": string|null, "phone": string|null}. Copy values exactly; use null if absent.',
    user: 'Listing: "Admiralty Clinic, Lekki Phase 1. Tel: +234 803 123 4567."',
    check: (t) => { const j = parse(t); return j?.name === 'Admiralty Clinic' && j?.phone === '+234 803 123 4567' ? { ok: true } : { ok: false, why: 'wrong or invented fields' } } },
  { id: 'classify-reply', task: 'classification', json: true,
    system: 'Reply with JSON only: {"label": "interested"|"not_interested"|"unsubscribe"|"other"}.',
    user: 'Email reply: "Please remove me from your list."',
    check: (t) => parse(t)?.label === 'unsubscribe' ? { ok: true } : { ok: false, why: 'wrong label' } },
  { id: 'plan-shape', task: 'planning', json: true,
    system: 'Reply with JSON only: {"goal": string, "done_when": string, "steps": string[]} with 2 to 6 steps.',
    user: 'Task: find clinics in Lekki and save their contact details.',
    check: (t) => { const j = parse(t); const n = Array.isArray(j?.steps) ? j.steps.length : 0; return j?.goal && j?.done_when && n >= 2 && n <= 6 ? { ok: true } : { ok: false, why: 'bad plan shape' } } },
]

export type BenchRow = { model: string; tasks: number; successRate: number; jsonValidity: number | null; failureRate: number; latencyMsMedian: number; tokensIn: number; tokensOut: number; costUsd: number | null; failures: { id: string; why: string }[] }

const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

export async function runBenchmark(provider: Provider, models: string[], tasks: BenchTask[] = BENCH_TASKS): Promise<BenchRow[]> {
  const out: BenchRow[] = []
  for (const model of models) {
    let ok = 0, errs = 0, jsonOk = 0, jsonN = 0, tin = 0, tout = 0
    const lat: number[] = [], failures: { id: string; why: string }[] = []
    for (const t of tasks) {
      const r = await provider.complete(model, { task: t.task, system: t.system, user: t.user }).catch((e: Error) => ({ ok: false as const, text: '', model, usage: { tokensIn: 0, tokensOut: 0 }, latencyMs: 0, errorCode: 'unavailable' as const, err: e.message }))
      tin += r.usage.tokensIn; tout += r.usage.tokensOut
      if (!r.ok) { errs++; failures.push({ id: t.id, why: `provider error ${r.errorCode ?? ''}`.trim() }); continue }
      lat.push(r.latencyMs)
      if (t.json) { jsonN++; if (parse(r.text) !== undefined) jsonOk++ }
      const c = t.check(r.text)
      if (c.ok) ok++; else failures.push({ id: t.id, why: c.why ?? 'check failed' })
    }
    out.push({ model, tasks: tasks.length, successRate: ok / tasks.length, jsonValidity: jsonN ? jsonOk / jsonN : null, failureRate: errs / tasks.length,
      latencyMsMedian: median(lat), tokensIn: tin, tokensOut: tout, costUsd: estimateCostUsd(model, { tokensIn: tin, tokensOut: tout }), failures })
  }
  return out
}
