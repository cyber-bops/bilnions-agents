import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, signIn, chats } from './helpers'
import { startRun, execute, advance } from '../src/runner'
import { chat } from '../src/groq'
import { Cancelled } from '../src/cancel'

// What the audit fixed: fewer tokens per turn, no lost answers, no hangs.
beforeEach(fresh)
afterAll(() => pool.end())

const PLAN = { goal: 'g', done_when: 'd', steps: ['look', 'report'] }

describe('tokens', () => {
  it('reserves less room for the reply on a tool turn than on a plain answer', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'x' } }] }, { content: 'Done.' }] })
    const d = makeDeps(net)
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'hi', 'ask'))
    // the agent always has tools, so every one of its calls reserves the tool-turn amount
    expect(chats(net).map((c) => c.body.max_tokens)).toEqual([1200, 1200])
  })

  it('does not run a second model over a plain answer, only over drafts (or when REVIEW_ALL is on)', async () => {
    const plain = fakeNet({ plan: PLAN, model: [{ content: 'Here is what I found.' }] })
    const d1 = makeDeps(plain)
    await execute(d1, 'zome', await startRun(d1, 'zome', 'dome', 'look around', 'ask'))
    expect(plain.calls.some((c) => String(c.body?.messages?.[0]?.content).startsWith('[[review]]'))).toBe(false)

    await fresh()
    const all = fakeNet({ plan: PLAN, model: [{ content: 'Here is what I found.' }] })
    const d2 = makeDeps(all, undefined, { REVIEW_ALL: '1' })
    await execute(d2, 'zome', await startRun(d2, 'zome', 'dome', 'look around', 'ask'))
    expect(all.calls.some((c) => String(c.body?.messages?.[0]?.content).startsWith('[[review]]'))).toBe(true)
  })

  it('builds the agent instructions once per run, not on every turn', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'a' } }] }, { calls: [{ name: 'note', args: { text: 'b' } }] }, { content: 'Done.' }] })
    const d = makeDeps(net)
    let skillReads = 0
    const orig = d.sql
    d.sql = ((t: string, p?: unknown[]) => { if (/from skills where workspace_id/.test(t)) skillReads++; return orig(t, p) }) as typeof d.sql
    await execute(d, 'zome', await startRun(d, 'zome', 'block', 'hi', 'ask'))
    expect(skillReads).toBe(1)
  })

  it('re-sends at most three earlier runs, each answer cut short', async () => {
    const long = 'word '.repeat(600) // 3,000 characters
    const net = fakeNet({ model: Array.from({ length: 5 }, () => ({ content: long })) })
    const d = makeDeps(net)
    let thread: number | null = null
    for (let i = 1; i <= 5; i++) {
      const id = await startRun(d, 'zome', 'block', `question ${i}`, 'ask', thread)
      thread ??= id
      await execute(d, 'zome', id)
    }
    const last = chats(net).at(-1)!.body.messages as { role: string; content: string }[]
    const earlier = last.filter((m) => m.role === 'user' && /^question \d/.test(m.content) && m.content !== 'question 5')
    expect(earlier.map((m) => m.content)).toEqual(['question 2', 'question 3', 'question 4'])
    const answers = last.filter((m) => m.role === 'assistant' && String(m.content).startsWith('word'))
    expect(answers.length).toBe(3)
    expect(Math.max(...answers.map((m) => m.content.length))).toBeLessThanOrEqual(701)
  })
})

describe('answers are not lost', () => {
  it('saves the answer before the checking step starts', async () => {
    const net = fakeNet({ plan: PLAN, model: [{ content: 'The finished answer.' }] })
    const d = makeDeps(net, undefined, { REVIEW_ALL: '1' })
    const id = await startRun(d, 'zome', 'dome', 'look around', 'ask')
    let seenDuringReview: string | null = 'not checked'
    const orig = d.fetch
    d.fetch = (async (u: any, i: any) => {
      if (String(i?.body ?? '').includes('[[review]]')) seenDuringReview = (await sql<{ answer: string | null }>('select answer from runs where id = $1', [id]))[0].answer
      return orig(u, i)
    }) as typeof fetch
    expect(await execute(d, 'zome', id)).toBe('done')
    expect(seenDuringReview).toBe('The finished answer.')
  })

  it('shows the answer on a run the person stopped while it was being checked', async () => {
    const net = fakeNet({ plan: PLAN, model: [{ content: 'The finished answer.' }] })
    const d = makeDeps(net, undefined, { REVIEW_ALL: '1' })
    const c = await signIn(d, net)
    const r = await c.req('POST', '/api/agents/dome/runs', { ask: 'look around' })
    const orig = d.fetch
    d.fetch = (async (u: any, i: any) => {
      // the person presses Stop while the second model is checking
      if (String(i?.body ?? '').includes('[[review]]')) await c.req('POST', `/api/runs/${r.body.id}/stop`)
      return orig(u, i)
    }) as typeof fetch
    await advance(d, 'zome', r.body.id)
    const run = (await c.req('GET', `/api/runs/${r.body.id}`)).body.runs[0]
    expect(run.status).toBe('stopped')
    expect(run.answer).toBe('The finished answer.')
  })
})

describe('a turn that is no longer wanted stops spending tokens', () => {
  it('does not call Groq at all once the turn is aborted', async () => {
    const net = fakeNet({ model: [{ content: 'never asked' }] })
    const d = makeDeps(net)
    const ctl = new AbortController()
    ctl.abort()
    await expect(chat(d, 'openai/gpt-oss-120b', [{ role: 'user', content: 'hi' }], [], undefined, { signal: ctl.signal })).rejects.toBeInstanceOf(Cancelled)
    expect(net.calls.some((c) => c.url.endsWith('/chat/completions'))).toBe(false)
  })
})

describe('the thread the dashboard polls', () => {
  it('returns each run its own steps and drafts from two queries', async () => {
    const net = fakeNet({ model: [{ calls: [{ name: 'note', args: { text: 'first' } }] }, { content: 'One.' }, { content: 'Two.' }] })
    const d = makeDeps(net), c = await signIn(d, net)
    const a = await c.req('POST', '/api/agents/block/runs', { ask: 'one' })
    await execute(d, 'zome', a.body.id)
    const b = await c.req('POST', '/api/agents/block/runs', { ask: 'two', thread: a.body.id })
    await execute(d, 'zome', b.body.id)
    const runs = (await c.req('GET', `/api/runs/${a.body.id}`)).body.runs
    expect(runs.map((r: any) => r.answer)).toEqual(['One.', 'Two.'])
    expect(runs[0].steps.some((s: any) => s.text.includes('first'))).toBe(true)
    expect(runs[1].steps.some((s: any) => s.text.includes('first'))).toBe(false)
    expect(runs[0].steps[0]).not.toHaveProperty('run_id')
  })
})
