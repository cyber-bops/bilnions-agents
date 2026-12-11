// Authoritative policy metadata for every executable tool.
//
// tools.ts owns each tool's spec and handler; this file owns what each tool is
// ALLOWED to be: its risk class, whether it changes anything, how long it may
// run and whether it may be retried. The runner reads this before executing, so
// the rule lives in code and not in a prompt. A tool with no entry here cannot run.

export type Risk = 'read' | 'write' | 'external_communication' | 'financial' | 'administrative'
export type ToolPolicy = {
  risk: Risk
  /** changes stored state or the outside world */
  sideEffect: boolean
  /** result is a draft that waits for a person's approval; nothing is sent by the tool */
  approvalGated: boolean
  timeoutMs: number
  /** safe to run again after a transient failure with the same arguments */
  retryable: boolean
}

const READ = (timeoutMs = 20_000): ToolPolicy => ({ risk: 'read', sideEffect: false, approvalGated: false, timeoutMs, retryable: true })
const WRITE = (timeoutMs = 10_000): ToolPolicy => ({ risk: 'write', sideEffect: true, approvalGated: false, timeoutMs, retryable: false })
const DRAFT = (): ToolPolicy => ({ risk: 'external_communication', sideEffect: true, approvalGated: true, timeoutMs: 15_000, retryable: false })

export const TOOL_POLICY: Readonly<Record<string, ToolPolicy>> = {
  search_places: READ(30_000), search_web: READ(), search_socials: READ(), find_email: READ(), read_website: READ(30_000),
  list_contacts: READ(10_000), fill_missing_details: { ...WRITE(60_000), retryable: false }, list_meetings: READ(10_000), read_messages: READ(10_000), read_skill: READ(5_000), read_workflow: READ(5_000),
  // a discovery step asks OpenStreetMap, which can take 25s a query: these were cut off at 10-15s, so the
  // job ran on in the background while the model was told it had timed out, and the scout found "nothing".
  // Never retried: it advances stored work, and the job's own lease already prevents a double run.
  check_discovery: { ...READ(60_000), retryable: false }, zome_businesses: READ(), zome_overview: READ(), zome_money: READ(), zome_money_checks: READ(),
  save_contact: WRITE(), set_stage: WRITE(5_000), verify_contact: WRITE(30_000), add_meeting: WRITE(), update_meeting: WRITE(), save_prep: WRITE(),
  update_plan: WRITE(5_000), remember: WRITE(5_000), ask_owner: WRITE(5_000), note: WRITE(5_000), start_discovery: WRITE(60_000),
  draft_email: DRAFT(), draft_team_email: DRAFT(), draft_post: DRAFT(), draft_meeting_email: DRAFT(),
}

export type Gate = { ok: true; policy: ToolPolicy } | { ok: false; code: 'unregistered' | 'not_allowed' | 'forbidden_risk'; error: string }

/**
 * Decide, outside the model, whether a call may run.
 * `allowed` is the agent's tool names. Financial and administrative tools are
 * refused outright: the platform has no financial-execution capability.
 */
export function gateTool(name: string, allowed: readonly string[]): Gate {
  const policy = TOOL_POLICY[name]
  if (!policy) return { ok: false, code: 'unregistered', error: `${name} is not a registered tool.` }
  if (!allowed.includes(name)) return { ok: false, code: 'not_allowed', error: `${name} is not available to this agent.` }
  if (policy.risk === 'financial' || policy.risk === 'administrative') return { ok: false, code: 'forbidden_risk', error: `${name} is ${policy.risk} and cannot be run by an agent.` }
  return { ok: true, policy }
}

export class ToolTimeout extends Error {
  tool: string
  ms: number
  /** true when the attempt was confirmed to have stopped; false means it may still be running */
  settled: boolean
  constructor(tool: string, ms: number, settled: boolean) {
    super(`${tool} timed out after ${ms}ms`)
    this.tool = tool; this.ms = ms; this.settled = settled
  }
}

export const SETTLE_GRACE_MS = 250

const merge = (a: AbortSignal | undefined, b: AbortSignal): AbortSignal => {
  if (!a) return b
  const c = new AbortController()
  const go = () => c.abort()
  if (a.aborted || b.aborted) c.abort()
  a.addEventListener('abort', go, { once: true }); b.addEventListener('abort', go, { once: true })
  return c.signal
}

/**
 * One bounded attempt. A timeout does NOT prove the work stopped, so on timeout the
 * attempt's signal is aborted, we wait a short grace for it to settle, and the result
 * says whether it did. Anything the attempt returns after the deadline is discarded.
 */
async function attemptOnce<T>(name: string, ms: number, outer: AbortSignal | undefined, fn: (signal: AbortSignal) => Promise<T>, grace: number): Promise<T> {
  const ac = new AbortController()
  const signal = merge(outer, ac.signal)
  let finished = false
  const work = fn(signal).finally(() => { finished = true })
  work.catch(() => {}) // a late failure after the deadline must not surface as unhandled
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), ms) })
  try {
    const r = await Promise.race([work, deadline])
    if (r !== 'timeout') return r as T
  } finally { clearTimeout(timer) }
  ac.abort()
  await Promise.race([work.then(() => {}, () => {}), new Promise<void>((r) => setTimeout(r, grace))])
  throw new ToolTimeout(name, ms, finished)
}

/**
 * Run a tool under its policy.
 * - A side-effect tool gets exactly one attempt: a timeout means the outcome is unknown,
 *   and the caller must tell the model to check state, never to repeat it.
 * - A read tool is retried only if the timed-out attempt is confirmed stopped, so two
 *   attempts never run at once and nothing is left running in the background.
 */
export async function runPolicy<T>(name: string, policy: ToolPolicy, fn: (signal: AbortSignal) => Promise<T>, opts: { retries?: number; signal?: AbortSignal; graceMs?: number } = {}): Promise<T> {
  const retries = opts.retries ?? 1
  for (let attempt = 0; ; attempt++) {
    try { return await attemptOnce(name, policy.timeoutMs, opts.signal, fn, opts.graceMs ?? SETTLE_GRACE_MS) }
    catch (e) {
      const safe = e instanceof ToolTimeout && e.settled && policy.retryable && !policy.sideEffect && !opts.signal?.aborted
      if (safe && attempt < retries) continue
      throw e
    }
  }
}
