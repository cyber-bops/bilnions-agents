import { describe, it, expect } from 'vitest'
import { TOOLS } from '../src/tools'
import { TOOL_POLICY, gateTool, runPolicy, ToolTimeout } from '../src/tool-registry'

describe('tool registry', () => {
  const names = new Set(Object.values(TOOLS).flat().map((t) => t.spec.function.name))
  it('every executable tool is registered, and nothing extra is', () => {
    expect([...names].filter((n) => !TOOL_POLICY[n])).toEqual([])
    expect(Object.keys(TOOL_POLICY).filter((n) => !names.has(n))).toEqual([])
  })
  it('no registered tool is financial or administrative', () => {
    expect(Object.values(TOOL_POLICY).filter((p) => p.risk === 'financial' || p.risk === 'administrative')).toEqual([])
  })
  it('every email/post tool is approval-gated', () => {
    for (const n of names) if (n.startsWith('draft_')) expect(TOOL_POLICY[n].approvalGated).toBe(true)
  })
  it('gate rejects unregistered and non-allowlisted tools', () => {
    expect(gateTool('send_money', ['send_money'])).toMatchObject({ ok: false, code: 'unregistered' })
    expect(gateTool('draft_email', ['search_web'])).toMatchObject({ ok: false, code: 'not_allowed' })
    expect(gateTool('search_web', ['search_web']).ok).toBe(true)
  })
  it('a timeout aborts the attempt and reports whether it stopped', async () => {
    let sawAbort = false
    const stops = (sig: AbortSignal) => new Promise<string>((_, rej) => sig.addEventListener('abort', () => { sawAbort = true; rej(new Error('aborted')) }))
    const e = await runPolicy('r', { ...TOOL_POLICY.search_web, timeoutMs: 10 }, stops, { retries: 0 }).catch((x) => x)
    expect(e).toBeInstanceOf(ToolTimeout); expect(e.settled).toBe(true); expect(sawAbort).toBe(true)
    const hangs = () => new Promise<string>(() => {})
    const h = await runPolicy('r', { ...TOOL_POLICY.search_web, timeoutMs: 10 }, hangs, { retries: 0, graceMs: 10 }).catch((x) => x)
    expect(h.settled).toBe(false)
  })
  it('retries a read only after the first attempt stopped, never two at once', async () => {
    let running = 0, maxRunning = 0, n = 0
    const fn = (sig: AbortSignal) => { n++; running++; maxRunning = Math.max(maxRunning, running)
      return n === 1 ? new Promise<string>((_, rej) => sig.addEventListener('abort', () => { running--; rej(new Error('x')) })) : Promise.resolve('ok').finally(() => { running-- }) }
    expect(await runPolicy('r', { ...TOOL_POLICY.search_web, timeoutMs: 10 }, fn)).toBe('ok')
    expect(n).toBe(2); expect(maxRunning).toBe(1)
  })
  it('does not retry a read whose attempt ignores the abort (would leave it running)', async () => {
    let n = 0
    const fn = () => { n++; return new Promise<string>(() => {}) }
    await expect(runPolicy('r', { ...TOOL_POLICY.search_web, timeoutMs: 10 }, fn, { graceMs: 10 })).rejects.toBeInstanceOf(ToolTimeout)
    expect(n).toBe(1)
  })
  it('never retries a side-effect tool, even if it stopped', async () => {
    let n = 0
    const fn = (sig: AbortSignal) => { n++; return new Promise<string>((_, rej) => sig.addEventListener('abort', () => rej(new Error('x')))) }
    await expect(runPolicy('w', { ...TOOL_POLICY.save_contact, timeoutMs: 10 }, fn)).rejects.toBeInstanceOf(ToolTimeout)
    expect(n).toBe(1)
  })
  it('a late result after the deadline is discarded', async () => {
    const fn = () => new Promise<string>((r) => setTimeout(() => r('late'), 40))
    await expect(runPolicy('r', { ...TOOL_POLICY.search_web, timeoutMs: 10 }, fn, { retries: 0, graceMs: 5 })).rejects.toBeInstanceOf(ToolTimeout)
  })
  it('an outer cancel stops retries', async () => {
    const outer = new AbortController(); let n = 0
    const fn = (sig: AbortSignal) => { n++; outer.abort(); return new Promise<string>((_, rej) => sig.addEventListener('abort', () => rej(new Error('x')))) }
    await expect(runPolicy('r', { ...TOOL_POLICY.search_web, timeoutMs: 10 }, fn, { signal: outer.signal })).rejects.toBeDefined()
    expect(n).toBe(1)
  })
})
