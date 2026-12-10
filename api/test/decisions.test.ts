import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, signIn, chats } from './helpers'
import { advance, execute } from '../src/runner'
import { questionKey } from '../src/decisions'

// Ask once, remember: a judgment call the person answers is kept and given to
// the agent on every later run, and the same question is never asked again.

beforeEach(fresh)
afterAll(() => pool.end())

const ASK = { question: 'Should first emails mention the Care Fund?', options: ['No, claims only', 'Yes, briefly'], recommendation: 'No, claims only', why: 'It may not be live for merchants yet.' }

describe('decisions', () => {
  it('normalises questions so a rephrase with the same words matches', () => {
    expect(questionKey('Should first emails mention the Care Fund?')).toBe(questionKey('first emails: mention the care fund'))
  })

  it('asks, shows the question on the run, and delivers the answer to the working run', async () => {
    const net = fakeNet({ model: [
      { calls: [{ name: 'ask_owner', args: ASK }] },
      { calls: [{ name: 'note', args: { text: 'Carrying on' } }] },
      { content: 'Done, without the Care Fund.' },
    ] })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const id = (await c.req('POST', '/api/agents/dome/runs', { ask: 'Draft first emails' })).body.id
    expect(await advance(d, 'zome', id)).toBe('running')
    const run = (await c.req('GET', `/api/runs/${id}`)).body.runs[0]
    expect(run.questions).toHaveLength(1)
    expect(run.questions[0]).toMatchObject({ question: ASK.question, recommendation: 'No, claims only', answer: null })
    expect((await sql<{ text: string }>(`select text from steps where run_id = $1`, [id])).map((s) => s.text)).toContain(`Asked you: ${ASK.question}`)

    const a = await c.req('POST', `/api/decisions/${run.questions[0].id}/answer`, { answer: 'No, claims only' })
    expect(a.body).toEqual({ ok: true, delivered: 'note' })
    await execute(d, 'zome', id)
    const msgs = chats(net)[1].body.messages
    expect(msgs.at(-1).content).toContain('My answer to your question "Should first emails mention the Care Fund?": No, claims only')
  })

  it('never asks the same question twice once answered, and every later run is told the answer', async () => {
    const net = fakeNet({ model: [
      { calls: [{ name: 'ask_owner', args: ASK }] }, { content: 'Asked.' },
      { calls: [{ name: 'ask_owner', args: { ...ASK, question: 'first emails — mention the care fund?' } }] }, { content: 'Followed it.' },
    ] })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const first = (await c.req('POST', '/api/agents/dome/runs', { ask: 'Draft first emails' })).body.id
    await execute(d, 'zome', first)
    const [q] = await sql<{ id: number }>(`select id from decisions`)
    // the run has finished: the answer starts the next run in the same conversation
    const a = await c.req('POST', `/api/decisions/${q.id}/answer`, { answer: 'No, claims only' })
    expect(a.body.delivered).toBe('new_run')
    const [next] = await sql<{ id: number; ask: string; thread_id: number }>(`select id, ask, thread_id from runs where id <> $1`, [first])
    expect(next.ask).toContain('No, claims only')
    await execute(d, 'zome', next.id)
    expect(await sql(`select 1 from decisions`)).toHaveLength(1) // not asked again
    const toolResult = chats(net).at(-1)!.body.messages.find((m: any) => m.role === 'tool')
    expect(toolResult.content).toContain('already decided this: No, claims only')
    const sys = chats(net).at(-1)!.body.messages[0].content
    expect(sys).toContain('Decisions the person has already made')
    expect(sys).toContain('→ No, claims only')
  })

  it('retired decisions are no longer followed; answers are scoped to the agent unless meant for everyone', async () => {
    const net = fakeNet()
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const [run] = await sql<{ id: number }>(`insert into runs (workspace_id, kind, trigger, ask, model, status, started_at, touched_at) values ('zome', 'dome', 'ask', 'x', 'm', 'done', now(), now()) returning id`)
    const mk = (q: string) => sql<{ id: number }>(`insert into decisions (workspace_id, kind, question, question_key, run_id) values ('zome', 'dome', $1, $2, $3) returning id`, [q, questionKey(q), run.id])
    const [a] = await mk('Tone for pharmacies: formal or casual?')
    const [b] = await mk('Include prices in emails?')
    await sql(`update runs set status = 'running' where id = $1`, [run.id]) // keeps the answer from starting a run
    await c.req('POST', `/api/decisions/${a.id}/answer`, { answer: 'Casual' })
    await c.req('POST', `/api/decisions/${b.id}/answer`, { answer: 'Never', everyone: true })
    const { decisionsFor } = await import('../src/decisions')
    expect(await decisionsFor(d, 'zome', 'dome')).toContain('Casual')
    expect(await decisionsFor(d, 'zome', 'capsule')).not.toContain('Casual')
    expect(await decisionsFor(d, 'zome', 'capsule')).toContain('Never')
    expect((await c.req('POST', `/api/decisions/${a.id}/retire`)).status).toBe(200)
    expect(await decisionsFor(d, 'zome', 'dome')).not.toContain('Casual')
    expect((await c.req('POST', `/api/decisions/${a.id}/answer`, { answer: '' })).status).toBe(400)
    expect((await c.req('GET', '/api/decisions')).body).toHaveLength(1)
  })
})
