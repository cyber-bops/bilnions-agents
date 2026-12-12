import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, pool, sql, makeDeps, fakeNet } from './helpers'
import { startRun, execute } from '../src/runner'
import { workflowPlan, advanceSteps, selectWorkflow } from '../src/icm'

beforeEach(fresh)
afterAll(() => pool.end())

const bbox = ['6.48', '6.52', '3.33', '3.38']
async function seed() {
  await sql(`insert into places (id, release, name, category, phone, lat, lng) select 'p' || g, 'r', 'Surulere Clinic ' || g, 'clinic', '0803' || lpad(g::text, 7, '0'), 6.49 + g * 0.0001, 3.35 from generate_series(1, 30) g`)
}
const ASK = 'Find private labs, pharmacies, clinics and hospitals in Surulere, then fill in missing details'

describe('discovery as an ICM workflow', () => {
  it('the stages are the run steps; the planner is not called', () => {
    const p = workflowPlan('10_merchant_discovery', ASK)!
    expect(p.steps.map((s) => s.stage)).toEqual(['01_scope', '02_find', '03_finish', '04_fill', '05_report'])
    expect(selectWorkflow('dome', ASK)).toBe('10_merchant_discovery')
  })

  it('ticks stages off from tool results', () => {
    const p = workflowPlan('10_merchant_discovery', ASK)!
    advanceSteps(p.steps, [{ tool: 'start_discovery', ok: true, out: 'Surulere: 30 saved\n1 job is still running: call check_discovery again.' }])
    expect(p.steps.map((s) => s.status)).toEqual(['done', 'done', 'doing', 'todo', 'todo'])
    advanceSteps(p.steps, [{ tool: 'check_discovery', ok: true, out: 'Every job is finished.' }])
    expect(p.steps[2].status).toBe('done')
    advanceSteps(p.steps, [{ tool: 'fill_missing_details', ok: false, out: 'failed' }])
    expect(p.steps[3].status).toBe('todo') // a failed call does not count
  })

  it('a Scout run follows the stages end to end with the workflow context', async () => {
    await seed()
    const net = fakeNet({
      osm: { bbox, elements: [] }, overpassDown: true,
      model: [
        { calls: [{ name: 'start_discovery', args: { area: 'Surulere, Lagos', categories: 'clinic,hospital,pharmacy,laboratory' } }] },
        { calls: [{ name: 'fill_missing_details', args: { area: 'Surulere' } }] },
        { content: 'Saved 30 businesses in Surulere, 30 with a phone. Nothing was sent.' },
      ],
    })
    const d = makeDeps(net, undefined, { ICM_ENABLED: '1' })
    const id = await startRun(d, 'zome', 'dome', ASK, 'ask', null, { workflow: selectWorkflow('dome', ASK) })
    await execute(d, 'zome', id)
    const [run] = await sql<{ status: string; workflow: string; plan: { steps: { stage: string; status: string }[] } }>(`select status, workflow, plan from runs where id = $1`, [id])
    expect(run.status).toBe('done')
    expect(run.workflow).toBe('10_merchant_discovery')
    expect(run.plan.steps.map((s) => `${s.stage}:${s.status}`)).toEqual(['01_scope:done', '02_find:done', '03_finish:done', '04_fill:done', '05_report:done'])
    // no planning call, and the contract was in the system prompt
    const chats = net.calls.filter((x) => x.url.endsWith('/chat/completions'))
    expect(chats.some((x) => String(x.body?.messages?.[0]?.content ?? '').startsWith('[[plan]]'))).toBe(false)
    expect(String(chats[0].body.messages[0].content)).toContain('02_find')
    expect((await sql<{ n: number }>(`select count(*)::int n from contacts`))[0].n).toBe(30)
  })
})

describe('area lookup', () => {
  it('Lagos districts and their neighbourhoods resolve without asking OpenStreetMap', async () => {
    const { resolveAreaBox, knownLagosArea } = await import('../src/discovery')
    const net = fakeNet({ nominatimDown: true, overpassDown: true })
    const d = makeDeps(net)
    for (const a of ['Surulere, Lagos', 'Yaba', 'Akoka, Lagos', 'Bode Thomas', 'Lekki Phase 1']) {
      const r = await resolveAreaBox(d, a)
      expect('box' in r && r.provider, a).toBe('lagos_areas')
    }
    expect(knownLagosArea('Atlantis')).toBeNull()
    expect(net.calls.some((x) => /nominatim|photon/.test(x.url))).toBe(false)
  })
})
