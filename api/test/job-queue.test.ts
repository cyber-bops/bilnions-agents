import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { fresh, applyMigrations, pool, sql, fakeNet, makeDeps } from './helpers'
import { startRun } from '../src/runner'
import { processQueue, resumeRuns } from '../src/schedule'
import { enqueue, claimJobs, failJob, completeJob, releaseJob, renewJob, backoffMs } from '../src/queue'

beforeEach(fresh)
afterAll(() => pool.end())

const T0 = new Date('2026-12-07T09:00:00Z')
const jobs = (runId: number) => sql<any>(`select * from job_queue where run_id = $1 order by id`, [runId])
const chats = (net: ReturnType<typeof fakeNet>) => net.calls.filter((c) => c.url.endsWith('/chat/completions'))

describe('Phase C job queue', () => {
  it('migrations stay safe to run twice', async () => {
    await applyMigrations()
    await applyMigrations()
  })

  it('startRun leaves one delayed job, and enqueue never duplicates it', async () => {
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await enqueue(d, 'zome', id)
    await enqueue(d, 'zome', id, { delayMs: 999_999 })
    const j = await jobs(id)
    expect(j).toHaveLength(1)
    // brought forward to now by the second call, never pushed later
    expect(new Date(j[0].available_at).getTime()).toBe(T0.getTime())
  })

  it('a job is claimed by exactly one of two concurrent consumers', async () => {
    const d = makeDeps(fakeNet(), () => T0)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await enqueue(d, 'zome', id)
    const [a, b] = await Promise.all([claimJobs(d, 'zome', 5), claimJobs(d, 'zome', 5)])
    expect(a.length + b.length).toBe(1)
    expect((await jobs(id))[0].attempts).toBe(1)
  })

  it('renews a job lease and rejects renewal using an outdated lease', async () => {
    let t = T0
    const d = makeDeps(fakeNet(), () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    t = new Date(T0.getTime() + 61_000)

    const [job] = await claimJobs(d, 'zome', 1)
    expect(job).toBeDefined()

    t = new Date(t.getTime() + 60_000)
    const renewed = await renewJob(d, 'zome', job.id, job.locked_until)

    expect(renewed).not.toBeNull()
    expect(renewed!.getTime()).toBe(t.getTime() + 5 * 60_000)
    expect(await renewJob(d, 'zome', job.id, job.locked_until)).toBeNull()
  })

  it('prevents a stale worker from changing a job reclaimed by another worker', async () => {
    let t = T0
    const d = makeDeps(fakeNet(), () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')

    t = new Date(T0.getTime() + 61_000)
    const [first] = await claimJobs(d, 'zome', 1, 5_000)
    expect(first).toBeDefined()

    t = new Date(t.getTime() + 6_000)
    const [second] = await claimJobs(d, 'zome', 1)
    expect(second).toBeDefined()

    await completeJob(d, 'zome', first.id, first.locked_until)
    await releaseJob(d, 'zome', first.id, 0, first.locked_until)
    await failJob(d, 'zome', first.id, 'stale worker error', first.locked_until)

    const [row] = await jobs(id)
    expect(row.completed_at).toBeNull()
    expect(row.last_error).toBeNull()
    expect(new Date(row.locked_until).getTime()).toBe(second.locked_until.getTime())

    await completeJob(d, 'zome', second.id, second.locked_until)
    expect((await jobs(id))[0].completed_at).not.toBeNull()
  })

  it('does not claim a job before it is due or while its lease holds', async () => {
    let t = T0
    const d = makeDeps(fakeNet(), () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    expect(await claimJobs(d, 'zome', 5)).toHaveLength(0) // due at +60s
    t = new Date(T0.getTime() + 61_000)
    expect(await claimJobs(d, 'zome', 5, 120_000)).toHaveLength(1)
    expect(await claimJobs(d, 'zome', 5)).toHaveLength(0) // leased
    t = new Date(T0.getTime() + 61_000 + 121_000)
    const again = await claimJobs(d, 'zome', 5)
    expect(again).toHaveLength(1) // lease expired
    expect(again[0].run_id).toBe(id)
  })

  it('retries a failed job with backoff and dead-letters it at max_attempts', async () => {
    let t = T0
    const d = makeDeps(fakeNet(), () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(`update job_queue set max_attempts = 2, available_at = $2 where run_id = $1`, [id, T0])
    const [c1] = await claimJobs(d, 'zome', 1)
    await failJob(d, 'zome', c1.id, 'boom')
    let j = (await jobs(id))[0]
    expect(j.completed_at).toBeNull()
    expect(j.last_error).toBe('boom')
    expect(new Date(j.available_at).getTime()).toBe(T0.getTime() + backoffMs(1))
    expect(await claimJobs(d, 'zome', 1)).toHaveLength(0) // still backing off
    t = new Date(T0.getTime() + backoffMs(1) + 1)
    const [c2] = await claimJobs(d, 'zome', 1)
    await failJob(d, 'zome', c2.id, 'boom again')
    j = (await jobs(id))[0]
    expect(j.completed_at).not.toBeNull() // dead letter, error kept
    expect(j.last_error).toBe('boom again')
    await enqueue(d, 'zome', id) // a new open job is allowed again
    expect((await jobs(id)).filter((x: any) => x.completed_at === null)).toHaveLength(1)
  })

  it('dead-letters a job whose consumer crashed after the last attempt', async () => {
    let t = T0
    const d = makeDeps(fakeNet(), () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(`update job_queue set max_attempts = 1, available_at = $2 where run_id = $1`, [id, T0])
    expect(await claimJobs(d, 'zome', 1, 1000)).toHaveLength(1) // claimed, never finished
    t = new Date(T0.getTime() + 5000)
    expect(await claimJobs(d, 'zome', 1)).toHaveLength(0)
    const j = (await jobs(id))[0]
    expect(j.completed_at).not.toBeNull()
    expect(j.last_error).toMatch(/Gave up/)
  })

  it('completes the job of a finished run without calling the model', async () => {
    const net = fakeNet()
    const d = makeDeps(net, () => T0)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(`update runs set status = 'done' where id = $1`, [id])
    await enqueue(d, 'zome', id)
    expect(await processQueue(d, 'zome')).toBe(0)
    expect((await jobs(id))[0].completed_at).not.toBeNull()
    expect(chats(net)).toHaveLength(0)
  })

  it('leaves a run alone while a Worker holds its lock or its heartbeat is fresh', async () => {
    const net = fakeNet()
    let t = new Date(T0.getTime() + 61_000)
    const d = makeDeps(net, () => t)
    const id = await startRun(d, 'zome', 'dome', 'go', 'ask')
    await sql(`update runs set lock_until = $2 where id = $1`, [id, new Date(t.getTime() + 60_000)])
    await enqueue(d, 'zome', id)
    expect(await processQueue(d, 'zome')).toBe(0)
    let j = (await jobs(id))[0]
    expect(j.completed_at).toBeNull()
    expect(j.attempts).toBe(0) // released, not burned
    expect(new Date(j.available_at).getTime()).toBe(t.getTime() + 60_000)
    expect(chats(net)).toHaveLength(0)

    t = new Date(t.getTime() + 60_000)
    await sql(`update runs set lock_until = null, heartbeat_at = $2 where id = $1`, [id, new Date(t.getTime() - 10_000)])
    expect(await processQueue(d, 'zome')).toBe(0)
    expect(chats(net)).toHaveLength(0)
  })

  it('drives a stale run to completion and completes its job', async () => {
    const net = fakeNet({ model: [{ content: 'finished' }] })
    let t = T0
    const d = makeDeps(net, () => t)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    t = new Date(T0.getTime() + 120_000)
    expect(await processQueue(d, 'zome')).toBe(1)
    expect((await sql<any>('select status, answer from runs where id = $1', [id]))[0]).toEqual({ status: 'done', answer: 'finished' })
    expect((await jobs(id))[0].completed_at).not.toBeNull()
    expect(await processQueue(d, 'zome')).toBe(0) // nothing left to do
  })

  it('a run with no job from before the queue existed is still resumed', async () => {
    const net = fakeNet({ model: [{ content: 'finished' }] })
    let t = T0
    const d = makeDeps(net, () => t)
    const id = await startRun(d, 'zome', 'block', 'go', 'ask')
    await sql(`delete from job_queue where run_id = $1`, [id])
    t = new Date(T0.getTime() + 120_000)
    expect(await resumeRuns(d, 'zome')).toEqual({ resumed: 1, failed: 0 })
    expect((await sql<any>('select status from runs where id = $1', [id]))[0].status).toBe('done')
  })

  it('skips a completed job and still drives the next run', async () => {
    const net = fakeNet({ model: [{ content: 'ok' }] })
    let t = T0
    const d = makeDeps(net, () => t)
    const a = await startRun(d, 'zome', 'block', 'first', 'ask')
    const b = await startRun(d, 'zome', 'block', 'second', 'ask')
    t = new Date(T0.getTime() + 120_000)
    await completeJob(d, 'zome', (await jobs(a))[0].id)
    expect(await processQueue(d, 'zome')).toBe(1)
    expect((await sql<any>('select status from runs where id = $1', [b]))[0].status).toBe('done')
  })
})
