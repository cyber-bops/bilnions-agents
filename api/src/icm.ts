import type { Deps } from './env'
import { ICM_MANIFESTS, ICM_FILES, type IcmManifest } from './icm-registry'

// Runtime ICM loader.
//
// The registry is generated from the ICM workspace (see
// api/scripts/generate-icm-registry.mjs) and checked into the Worker, so no
// request reads the filesystem. The loader selects only the files a manifest
// declares, enforces a role-aware budget, and never truncates mandatory
// governance or the workflow contract: if they do not fit, it fails explicitly.

export type IcmRole = 'plan' | 'act' | 'review' | 'extract'

export type LoadedFile = { path: string; role: string; tokens: number; hash: string }
export type TrimmedFile = { path: string; reason: string }
export type Context = { text: string; workflow: string; role: IcmRole; model: string; tokens: number; loaded: LoadedFile[]; trimmed: TrimmedFile[] }

export class ContextBudgetExceeded extends Error {
  readonly code = 'context_budget_exceeded'
  constructor(readonly workflow: string, readonly role: IcmRole, readonly needed: number, readonly budget: number) {
    super(`Mandatory context for ${workflow} needs about ${needed} tokens but the ${role} budget is ${budget}.`)
  }
}

const estimate = (text: string) => Math.ceil(text.length / 4)

// A cheap, stable content fingerprint. It is not a security hash; it lets a
// reviewer tell which version of a file a run loaded.
export function fingerprint(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function listWorkflows(): { id: string; name: string; status: string; priority: number; agents: string[]; task_types: string[] }[] {
  return Object.values(ICM_MANIFESTS)
    .map((m) => ({ id: String(m.id), name: String(m.name), status: String(m.status), priority: Number(m.priority) || 99, agents: (m.agents ?? []) as string[], task_types: (m.task_types ?? []) as string[] }))
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
}

export function manifest(id: string): IcmManifest | null {
  return ICM_MANIFESTS[id] ?? null
}

// The files a workflow may read: its own declared files and references only.
export function declaredFiles(id: string): string[] {
  const m = manifest(id)
  if (!m) return []
  return [...(m.required_files ?? []), ...(m.optional_references ?? [])].map((f: { path: string }) => f.path)
}

export function readFile(id: string, path: string): string | null {
  if (!declaredFiles(id).includes(path)) return null
  return ICM_FILES[path] ?? null
}

function contractPath(id: string): string | null {
  const m = manifest(id)
  if (!m) return null
  const f = (m.required_files ?? []).find((x: { role: string }) => x.role === 'contract')
  return f?.path ?? null
}

// Assemble the context for one role. Mandatory files (governance and the
// contract) are loaded first and never shortened. Optional references are
// added in manifest order until the role budget is full; the rest are reported
// as trimmed so the run can record why they were left out.
export function assembleContext(id: string, role: IcmRole, model = 'agent model'): Context {
  const m = manifest(id)
  if (!m) throw new Error(`No workflow called ${id}.`)
  const budget = Number(m.context_budget?.role_budgets?.[role] ?? 0) || Number(m.context_budget?.max_input_tokens ?? 24000)
  const maxInput = Number(m.context_budget?.max_input_tokens ?? budget)
  const limit = Math.min(budget, maxInput)

  const required: { path: string; role: string; mandatory: boolean; inject?: string }[] = m.required_files ?? []
  const optional: { path: string; role: string; mandatory: boolean; inject?: string }[] = m.optional_references ?? []
  const mandatory = required.filter((f) => f.mandatory)
  const later = [...required.filter((f) => !f.mandatory), ...optional]

  const loaded: LoadedFile[] = []
  const trimmed: TrimmedFile[] = []
  const parts: string[] = []
  let used = 0

  const add = (f: { path: string; role: string }, text: string) => {
    const tokens = estimate(text)
    parts.push(text)
    used += tokens
    loaded.push({ path: f.path, role: f.role, tokens, hash: fingerprint(text) })
  }

  // mandatory first: overflow is an error, not a truncation
  let mandatoryTokens = 0
  const mandatoryTexts: { f: { path: string; role: string }; text: string }[] = []
  for (const f of mandatory) {
    const text = ICM_FILES[f.path]
    if (!text) continue
    mandatoryTexts.push({ f, text })
    mandatoryTokens += estimate(text)
  }
  if (mandatoryTokens > limit) throw new ContextBudgetExceeded(id, role, mandatoryTokens, limit)
  for (const { f, text } of mandatoryTexts) add(f, text)

  for (const f of later) {
    // A file declared `on_demand` is not auto-loaded: the agent reads it with
    // read_workflow when the active stage needs it.
    if (f.inject === 'on_demand') continue
    const text = ICM_FILES[f.path]
    if (!text) continue
    const tokens = estimate(text)
    if (used + tokens > limit) {
      trimmed.push({ path: f.path, reason: `would exceed the ${role} budget` })
      continue
    }
    add(f, text)
  }

  return { text: parts.join('\n\n---\n\n'), workflow: id, role, model, tokens: used, loaded, trimmed }
}

// A plain summary of a workflow for a catalogue answer.
export function describeWorkflow(id: string): string | null {
  const m = manifest(id)
  if (!m) return null
  return [
    `${m.name} (${m.id}), status ${m.status}, version ${m.version}.`,
    String(m.objective),
    `Agents: ${(m.agents ?? []).join(', ')}.`,
    `Stages: ${(m.stages ?? []).map((s: { id: string; name: string }) => `${s.id} ${s.name}`).join('; ')}.`,
  ].join('\n')
}

// Exposed for tests and the validator: the whole catalogue without file bodies.
export function catalogue(): Record<string, unknown>[] {
  return Object.values(ICM_MANIFESTS).map((m) => ({
    id: m.id, name: m.name, version: m.version, status: m.status, priority: m.priority,
    owner: m.owner, objective: m.objective, agents: m.agents, stages: (m.stages ?? []).map((s: { id: string }) => s.id),
  }))
}

// Whether the feature flag is on. Off by default: existing runs are unchanged.
export function icmEnabled(d: Deps): boolean {
  return /^(1|true|on|yes)$/i.test(String(d.env.ICM_ENABLED ?? ''))
}

// Deterministic workflow selection. It is deliberately narrow: an obvious ask
// maps to one workflow, and anything else stays without one. The model never
// chooses the workflow, and a wrong guess is visible in `runs.workflow`.
export function selectWorkflow(kind: string, ask: string): string | null {
  const id = matchWorkflow(kind, ask)
  // only a workflow the runtime implements is chosen by itself; drafts and
  // contracts stay documentation until they are built
  const status = id ? String(manifest(id)?.status ?? '') : ''
  return id && (status === 'implemented' || status === 'verified') ? id : null
}

function matchWorkflow(kind: string, ask: string): string | null {
  const text = String(ask ?? '').toLowerCase()
  const health = /\b(clinic|clinics|hospital|hospitals|pharmac|dentist|dental|laborator|health)\b/.test(text)
  const find = /\b(find|discover|prospect|prospecting|list|search|cover|build a list)\b/.test(text)
  if (kind === 'dome' && health && find) return '10_merchant_discovery'
  if (kind === 'dome' && /\b(follow[- ]?up|chase|nudge)\b/.test(text)) return '40_follow_up'
  if (kind === 'dome' && /\b(draft|write|rewrite)\b/.test(text) && /\b(email|message)\b/.test(text)) return '30_merchant_outreach'
  if (kind === 'dome' && /\b(research|brief)\b/.test(text) && /\b(merchant|clinic|contact|business)\b/.test(text)) return '20_merchant_research'
  if (kind === 'capsule' && /\b(post|linkedin|instagram|twitter|x)\b/.test(text)) return '50_social_intelligence'
  return null
}

// --- stages as the run's steps ----------------------------------------------
//
// A workflow whose stages declare `runtime` gives the run its steps directly:
// no planning model call, and the steps are the stages the contract defines.
// The runner ticks a step off when one of its tools succeeds (and, where set,
// the result contains `done_when_output`); every earlier step is then done too.
type StepLike = { text: string; status: 'todo' | 'doing' | 'done' | 'skipped'; note?: string; stage?: string; tools?: string[]; done_when?: string }
export function workflowPlan(id: string, goal: string): { goal: string; done_when: string; steps: StepLike[] } | null {
  const m = manifest(id)
  const stages = (m?.stages ?? []) as { id: string; name: string; runtime?: { tools: string[]; step: string; done_when_output?: string } }[]
  if (!stages.length || !stages.every((s) => s.runtime)) return null
  return {
    goal: goal.slice(0, 300),
    done_when: String(m?.objective ?? '').slice(0, 300),
    steps: stages.map((s) => ({ text: s.runtime!.step, status: 'todo' as const, stage: s.id, tools: s.runtime!.tools, ...(s.runtime!.done_when_output ? { done_when: s.runtime!.done_when_output } : {}) })),
  }
}

// After a turn's tool calls: true when any step changed.
export function advanceSteps(steps: StepLike[], results: { tool: string; ok: boolean; out: string }[]): boolean {
  let changed = false
  for (const r of results) {
    if (!r.ok) continue
    steps.forEach((s, i) => {
      if (!s.tools?.includes(r.tool) || s.status === 'done') return
      const done = !s.done_when || r.out.includes(s.done_when)
      const next = done ? 'done' : 'doing'
      if (s.status !== next) { s.status = next; changed = true }
      // a step can only be reached through the ones before it
      for (let j = 0; j < i; j++) if (steps[j].status === 'todo' || steps[j].status === 'doing') { steps[j].status = steps[j].tools?.length ? 'skipped' : 'done'; changed = true }
    })
  }
  return changed
}

// The answer is written: steps without tools (reading the ask, the report) are done.
export function finishSteps(steps: StepLike[]): boolean {
  let changed = false
  for (const s of steps) if (s.stage && !s.tools?.length && s.status !== 'done') { s.status = 'done'; changed = true }
  return changed
}

