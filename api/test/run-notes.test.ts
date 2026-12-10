import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, fakeNet, makeDeps, signIn, chats } from './helpers'
import { advance, execute } from '../src/runner'

// Talking to an agent while it works: a message sent mid-run is read before the
// agent's next step; one sent after its last step starts the next run.

beforeEach(fresh)
afterAll(() => pool.end())

describe('messages sent while an agent works', () => {
  it('reaches the model at the next step, shows as a step, and is read once', async () => {
    const net = fakeNet({
      places: [],
      model: [
        { calls: [{ name: 'search_places', args: { what: 'clinic', area: 'Lekki, Lagos' } }] },
        { calls: [{ name: 'search_places', args: { what: 'pharmacy', area: 'Ikoyi, Lagos' } }] },
        { content: 'Looked in Ikoyi as you asked.' },
      ],
    })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const start = await c.req('POST', '/api/agents/dome/runs', { ask: 'Find clinics in Lekki' })
    const id = start.body.id
    expect(await advance(d, 'zome', id)).toBe('running') // first step done

    const n = await c.req('POST', `/api/runs/${id}/note`, { text: 'Also look in Ikoyi please' })
    expect(n.body).toMatchObject({ queued: true })
    // a new message while it works is refused as a new run, so the screen sends notes instead
    expect((await c.req('POST', '/api/agents/dome/runs', { ask: 'another' })).status).toBe(409)

    await execute(d, 'zome', id)
    const turns = chats(net)
    const second = turns[1].body.messages
    expect(second.at(-1)).toMatchObject({ role: 'user' })
    expect(second.at(-1).content).toContain('Also look in Ikoyi please')
    // read once: the third call carries it once, in the same place
    expect(turns[2].body.messages.filter((m: any) => String(m.content ?? '').includes('Also look in Ikoyi')).length).toBe(1)

    const steps = await sql<{ text: string }>(`select text from steps where run_id = $1 order by id`, [id])
    expect(steps.map((s) => s.text)).toContain('Read your message: "Also look in Ikoyi please"')
    const thread = await c.req('GET', `/api/runs/${id}`)
    expect(thread.body.runs[0].notes).toHaveLength(1)
    expect(thread.body.runs[0].notes[0].taken_at).not.toBeNull()
    // only one run: the note was answered inside it
    expect(thread.body.runs).toHaveLength(1)
  })

  it('a note that arrives after the last step starts the next run in the same conversation', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }, { content: 'Here is the follow-up.' }] })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const id = (await c.req('POST', '/api/agents/dome/runs', { ask: 'Say hello' })).body.id
    // simulate arrival during the final turn: inserted untaken just before the run closes
    const origFetch = d.fetch
    d.fetch = (async (url: any, init: any) => {
      const r = await origFetch(url, init)
      if (String(url).endsWith('/chat/completions') && !String(JSON.parse(init.body).messages[0].content).startsWith('[[')) {
        const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from run_notes where run_id = $1 and taken_at is null`, [id])
        if (n === 0 && !(await sql(`select 1 from run_notes where text = 'And in Yaba?'`)).length) await sql(`insert into run_notes (workspace_id, run_id, text) values ('zome', $1, 'And in Yaba?')`, [id])
      }
      return r
    }) as typeof fetch
    await execute(d, 'zome', id)
    const runs = await sql<{ id: number; ask: string; thread_id: number; status: string }>(`select id, ask, thread_id, status from runs order by id`)
    expect(runs).toHaveLength(2)
    expect(runs[1]).toMatchObject({ ask: 'And in Yaba?', thread_id: runs[0].thread_id, status: 'running' })
  })

  it('is not queued when the run has finished, so the screen sends it as a new message', async () => {
    const net = fakeNet({ model: [{ content: 'Done.' }] })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    const id = (await c.req('POST', '/api/agents/dome/runs', { ask: 'Say hello' })).body.id
    await execute(d, 'zome', id)
    expect((await c.req('POST', `/api/runs/${id}/note`, { text: 'thanks' })).body).toEqual({ queued: false })
    expect((await c.req('POST', `/api/runs/${id}/note`, { text: '   ' })).status).toBe(400)
  })

  it("cannot reach another workspace's run", async () => {
    const net = fakeNet({ model: [] })
    const d = makeDeps(net)
    const c = await signIn(d, net)
    await sql(`insert into workspaces (id, name) values ('other', 'Other') on conflict do nothing`)
    const [{ id }] = await sql<{ id: number }>(`insert into runs (workspace_id, kind, trigger, ask, model, started_at, touched_at) values ('other', 'dome', 'ask', 'x', 'm', now(), now()) returning id`)
    expect((await c.req('POST', `/api/runs/${id}/note`, { text: 'hi' })).body).toEqual({ queued: false })
  })
})
