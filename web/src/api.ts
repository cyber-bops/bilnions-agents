import { useCallback, useEffect, useRef, useState } from 'react'
import type { Kind } from './Bilnion'

// Talks to the Worker on the same domain (/api), so the session cookie is
// first-party. In development Vite forwards /api to `wrangler dev`.

export class ApiError extends Error { constructor(public status: number, message: string) { super(message) } }

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; csv?: string } = {}): Promise<T> {
  // a weak connection can leave a request hanging: give up after 30 seconds
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30_000)
  const r = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body !== undefined || opts.csv !== undefined ? 'POST' : 'GET'),
    credentials: 'same-origin', signal: ctl.signal,
    headers: { 'content-type': opts.csv !== undefined ? 'text/csv' : 'application/json' },
    body: opts.csv ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
  }).catch(() => { throw new ApiError(0, ctl.signal.aborted ? 'The server did not answer in time. Check your connection.' : 'Could not reach the server. Check your connection.') })
    .finally(() => clearTimeout(timer))
  const body = await r.json().catch(() => null)
  if (r.status === 401 && !path.startsWith('/auth')) signedOut()
  if (!r.ok) throw new ApiError(r.status, body?.error ?? `The server answered ${r.status}.`)
  return body as T
}

// A GET that reloads on demand, and every `every` ms if given.
export function useApi<T>(path: string | null, every?: number) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const load = useCallback(async () => {
    if (!path) return
    const n = ++seq.current
    try { const d = await api<T>(path); if (n === seq.current) { setData(d); setError(null) } }
    catch (e) { if (n === seq.current) setError((e as Error).message) }
  }, [path])
  useEffect(() => { setData(null); load() }, [load])
  useEffect(() => {
    if (!every) return
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') load() }, every)
    // A hidden tab pauses its timers, so a run that finished while you were away stayed
    // on "Working" until the next tick. Look again the moment you are back or online.
    const back = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', back); window.addEventListener('online', back); window.addEventListener('focus', back)
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', back); window.removeEventListener('online', back); window.removeEventListener('focus', back) }
  }, [load, every])
  return { data, error, loading: data === null && error === null, reload: load }
}

// --- signed-in state -------------------------------------------------------
let onSignedOut: (() => void) | null = null
export const whenSignedOut = (f: () => void) => { onSignedOut = f }
function signedOut() { onSignedOut?.() }

// --- what needs the person, shared by the header, sidebar and pages --------
export type Home = {
  goals: Goal[]
  stats: { waiting: number; runsToday: number; sentWeek: number; repliesWeek: number }
  attention: Record<Kind, { approvals: number; failed: number; failedRun: number | null }>
  recent: RunRow[]
}
let home: Home | null = null
const subs = new Set<(h: Home | null) => void>()
export async function refreshHome() {
  try { home = await api<Home>('/home'); subs.forEach((f) => f(home)) } catch { /* shown by the page that asked */ }
}
export function useHome() {
  const [h, setH] = useState(home)
  useEffect(() => {
    subs.add(setH)
    if (!home) refreshHome()
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') refreshHome() }, 30_000)
    return () => { subs.delete(setH); window.clearInterval(t) }
  }, [])
  return h
}
// clears a failed run from the badges: it stays in the history
export async function dismissRun(id: number) { await api(`/runs/${id}/dismiss`, { body: {} }); await refreshHome() }
export const needs = (h: Home | null, k: Kind) => (h?.attention[k]?.approvals ?? 0) + (h?.attention[k]?.failed ?? 0)

// --- runs carry on in the background ---------------------------------------
// A running run is advanced one turn at a time from here, not from a screen, so
// it keeps going while you look at another agent. Screens listen for ticks.
const drivingRuns = new Set<number>()
const tickSubs = new Set<(id: number, done: boolean) => void>()
export function onRunTick(f: (id: number, done: boolean) => void) { tickSubs.add(f); return () => { tickSubs.delete(f) } }
// the words of the reply being written right now, per run
const liveText = new Map<number, string>()
const textSubs = new Set<(id: number, text: string) => void>()
export function onRunText(f: (id: number, text: string) => void) { textSubs.add(f); return () => { textSubs.delete(f) } }
export const runText = (id: number) => liveText.get(id) ?? ''
const setText = (id: number, t: string) => { liveText.set(id, t); textSubs.forEach((f) => f(id, t)) }

// One turn, streamed: the reply's words arrive as server-sent events.
// The server pings every 10s while a turn works, so 60s of silence means the connection is dead.
const IDLE_MS = 60_000
async function turn(id: number): Promise<{ status: string; wait?: number }> {
  const ctl = new AbortController()
  let idle = window.setTimeout(() => ctl.abort(), IDLE_MS)
  const alive = () => { window.clearTimeout(idle); idle = window.setTimeout(() => ctl.abort(), IDLE_MS) }
  try {
    const r = await fetch(`/api/runs/${id}/advance?stream=1`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}', signal: ctl.signal })
    if (r.status === 401) { signedOut(); return { status: 'signedout' } }
    if (!r.ok || !r.body || !(r.headers.get('content-type') ?? '').includes('event-stream')) return await r.json().catch(() => ({ status: 'lost' }))
    return await readTurn(id, r.body, alive)
  } finally { window.clearTimeout(idle) }
}

// 'lost' means the stream ended without the server's result (a dropped connection, a proxy
// timeout, a closed laptop). The turn itself may well have finished: the caller asks the server.
async function readTurn(id: number, body: ReadableStream<Uint8Array>, alive: () => void): Promise<{ status: string; wait?: number }> {
  const reader = body.getReader(), dec = new TextDecoder()
  let buf = '', text = '', done: { status: string; wait?: number } = { status: 'lost' }
  setText(id, '')
  for (;;) {
    const { value, done: end } = await reader.read()
    alive()
    if (end) break
    buf += dec.decode(value, { stream: true })
    let cut
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, cut); buf = buf.slice(cut + 2)
      const ev = /^event: (\w+)/m.exec(chunk)?.[1], data = /^data: (.*)$/m.exec(chunk)?.[1]
      if (!ev || data === undefined) continue
      try {
        if (ev === 'text') { text += JSON.parse(data); setText(id, text) }
        if (ev === 'done') done = JSON.parse(data)
        // a step was recorded: show it now, not at the end of the turn
        if (ev === 'step') tickSubs.forEach((f) => f(id, false))
      } catch { /* a broken event: skip it */ }
    }
  }
  return done
}

// A message for an agent that is working: it reads it before its next step.
// false: the run has finished, so send it as a new message instead.
export async function sendNote(runId: number, text: string): Promise<boolean> {
  const r = await api<{ queued: boolean }>(`/runs/${runId}/note`, { body: { text } })
  return r.queued
}

// What to call a run in a list: a scheduled run's ask is the agent's standing
// instructions, so it is named for what it is; an asked run by its first line.
export function runTitle(r: { ask: string; trigger?: string }): string {
  if (r.trigger === 'schedule') return 'Scheduled run'
  return r.ask.split('\n\n<<file ')[0].split('\n')[0].trim()
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))
// What the server says the run is doing now (used when a stream breaks mid-turn).
async function statusOf(id: number): Promise<string> {
  try { const t = await api<{ runs: { id: number; status: string }[] }>(`/runs/${id}`); return t.runs.find((x) => x.id === id)?.status ?? 'missing' }
  catch { return 'unknown' }
}

export function driveRun(id: number) {
  if (drivingRuns.has(id)) return
  drivingRuns.add(id)
  ;(async () => {
    try {
      let lost = 0
      for (let i = 0; i < 80; i++) {
        const r = await turn(id).catch(() => ({ status: 'lost', wait: 0 }))
        if (r.status === 'signedout') break
        if (r.status === 'lost' || r.status === 'error') {
          // The connection broke, but the turn is saved by the server whether or not we heard
          // back. This used to end the loop for good: the run stayed on "Working" with its
          // answer already written. Ask what happened, and carry on if it is still going.
          tickSubs.forEach((f) => f(id, false))
          const st = await statusOf(id)
          if (st !== 'running' && st !== 'unknown') break
          if (++lost > 8) break
          await sleep(Math.min(2000 * lost, 15_000))
          continue
        }
        lost = 0
        if (r.status !== 'running') break
        tickSubs.forEach((f) => f(id, false))
        // Groq asked us to wait: pause, then carry on
        if (r.wait) await new Promise((res) => setTimeout(res, Math.min(r.wait!, 120) * 1000 + 300))
      }
    } finally {
      drivingRuns.delete(id)
      tickSubs.forEach((f) => f(id, true))
      refreshHome()
    }
  })()
}

// --- shapes ----------------------------------------------------------------
export type AgentRow = { monthly_budget: number; used_this_month: number; kind: Kind; name: string; role: string; about: string; model: string; instructions: string; standing_task: string; schedule: string; daily_limit: number; approvals: boolean; enabled: boolean; last_scheduled_at: string | null }
export type RunRow = { id: number; kind: Kind; trigger: 'ask' | 'schedule'; ask: string; thread_id?: number; status: 'running' | 'waiting' | 'done' | 'failed' | 'stopped'; model?: string; tokens_in?: number; tokens_out?: number; started_at: string; finished_at: string | null }
export type Approval = { id: number; run_id: number | null; kind: Kind; type: 'email' | 'post'; title: string; detail: string; payload: any; status: string; error: string | null; created_at?: string }
export type ThreadRow = { id: number; kind: Kind; trigger: string; ask: string; status: RunRow['status']; started_at: string; last_at: string; n: number }
export type Memory = { id: number; kind: Kind | null; text: string; run_id: number | null; created_at: string }
export type PlanStep = { text: string; status: 'todo' | 'doing' | 'done' | 'skipped'; note?: string }
export type Goal = { id: number; kind: Kind | null; title: string; metric: string; target: number; progress: number; due: string | null; done: boolean; current: number }
export type RunNote = { id: number; text: string; created_at: string; taken_at: string | null }
export type Question = { id: number; kind: Kind | null; question: string; options: string[]; recommendation: string | null; why: string | null; answer: string | null; answered_at: string | null; run_id?: number | null; created_at?: string }
export type RunDetail = RunRow & { notes?: RunNote[]; questions?: Question[]; plan: { goal: string; done_when: string; steps: PlanStep[] } | null; review: { verdict: string; notes: string[]; fixed: number } | null; rating: number | null; rating_note: string | null; ran_out?: boolean; answer: string | null; error: string | null; steps: { icon: string; text: string; state: string; created_at: string }[]; approvals: Approval[] }
export type Contact = { id: number; name: string | null; business: string; email: string | null; phone: string | null; area: string | null; website: string | null; stage: string; source: string; last_touch_at: string | null; created_at: string }
export type Message = { id: number; direction: 'in' | 'out'; contact_id: number | null; business: string | null; from_addr: string; to_addr: string; cc?: string[]; bcc?: string[]; subject: string; body: string; created_at: string }
export type Meeting = { id: number; contact_id: number | null; business: string | null; email: string | null; title: string; starts_at: string; minutes: number; location: string | null; notes: string; prep: string | null; status: 'scheduled' | 'done' | 'cancelled' | 'no_show'; source: string; reminder_approval_id: number | null; followup_approval_id: number | null; created_at: string }
export type SkillRow = { id: number; kind: Kind | null; name: string; instructions: string }
export type ConnectorRow = { id: string; name: string; connected: boolean }

// --- time ------------------------------------------------------------------
export function ago(iso: string | null): string {
  if (!iso) return '—'
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
export function took(a: string, b: string | null): string {
  if (!b) return '—'
  const s = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}
