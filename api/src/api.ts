import * as decisions from './decisions'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import type { Deps, Env } from './env'
import { COOKIE, SESSION_DAYS, requestCode, verifyCode, userFor, endSession, type User } from './auth'
import { startRun, advance, stopRun, resumeRun, FOLLOW_ON, withFiles, FILE_MAX, MAX_TURNS } from './runner'
import { streamSSE } from 'hono/streaming'
import { learnFromEdit } from './learn'
import { MEETING_STATUS, MEETING_COLS, parseLagos, lagosMidnight, meetingsBetween } from './meetings'
import { decide } from './approvals'
import { parseSchedule } from './schedule'
import { contactsFromCsv, type ContactIn } from './csv'
import { EMAIL_RE, addressList } from './util'
import { listModels } from './groq'
import { DASHBOARD_MODEL_IDS } from './model-registry'
import { compose } from './compose'
import { activeGoals, withProgress, usedThisMonth, METRICS, type Goal } from './goals'
import { verifySvix, handleResendEvent } from './resend-inbound'
import { cleanBudgetInput } from './budget'
import * as discovery from './discovery'
import { catalogue, icmEnabled, selectWorkflow, manifest } from './icm'

// The dashboard's API, all under /api. Everything but sign-in needs a session.

export const MODELS = DASHBOARD_MODEL_IDS // from the registry, src/model-registry.ts
export const STAGES = ['Sourced', 'Contacted', 'Conversation', 'Signed up', 'Verified', 'First payment', 'Active', 'Treasury', 'Not interested']
const KINDS = ['dome', 'bean', 'block', 'capsule', 'clock']

// `later` runs work after the response (waitUntil in the Worker; awaited in tests)
export type Wiring = { deps: (env: Env) => Deps; later: (c: Context, p: Promise<unknown>) => void | Promise<void> }
type V = { Bindings: Env; Variables: { d: Deps; user: User } }

const num = (v: unknown, def: number, max: number) => Math.max(1, Math.min(Number(v) || def, max))

export function makeApi(w: Wiring) {
  const later = w.later // `w` is reused below for the workspace id
  const app = new Hono<V>().basePath('/api')

  app.use('*', async (c, next) => { c.set('d', w.deps(c.env)); await next() })
  app.onError((e, c) => { console.error(e); return c.json({ error: 'Something went wrong on our side.' }, 500) })

  // sign-in
  app.post('/auth/code', async (c) => {
    const { email } = await c.req.json().catch(() => ({ email: '' }))
    try {
      const r = await requestCode(c.get('d'), String(email ?? ''), c.req.header('cf-connecting-ip') ?? null)
      return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.error?.startsWith('Enter') ? 400 : 429)
    } catch (e) {
      return c.json({ error: `We could not send the code: ${(e as Error).message}` }, 502)
    }
  })
  app.post('/auth/verify', async (c) => {
    const { email, code } = await c.req.json().catch(() => ({}))
    const r = await verifyCode(c.get('d'), String(email ?? ''), String(code ?? ''))
    if ('error' in r) return c.json({ error: r.error }, 401)
    setCookie(c, COOKIE, r.token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 })
    return c.json({ ok: true })
  })
  app.post('/auth/logout', async (c) => {
    await endSession(c.get('d'), getCookie(c, COOKIE))
    deleteCookie(c, COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  // replies delivered by Resend: signed, no session
  app.post('/inbound/resend', async (c) => {
    const d = c.get('d'), raw = await c.req.text()
    const ok = await verifySvix(d.env.RESEND_WEBHOOK_SECRET ?? '', {
      id: c.req.header('svix-id'), timestamp: c.req.header('svix-timestamp'), signature: c.req.header('svix-signature'),
    }, raw, d.now())
    if (!ok) return c.json({ error: 'Not signed by Resend.' }, 401)
    const r = await handleResendEvent(d, d.env.WORKSPACE, raw)
    return c.json({ ok: r.status === 200, result: r.result ?? null }, r.status as 200 | 400)
  })

  // everything below needs a session
  app.use('*', async (c, next) => {
    const u = await userFor(c.get('d'), getCookie(c, COOKIE))
    if (!u) return c.json({ error: 'Sign in first.' }, 401)
    c.set('user', u)
    await next()
  })
  const ws = (c: Context<V>) => c.get('user').workspace_id

  app.get('/me', (c) => c.json({ email: c.get('user').email, name: c.get('user').name }))

  // Home: counts that matter today, and what each agent needs from you
  app.get('/home', async (c) => {
    const d = c.get('d'), w = ws(c)
    const since = (days: number) => new Date(d.now().getTime() - days * 86_400_000)
    const [s] = await d.sql<Record<string, string>>(
      `select
        (select count(*) from approvals where workspace_id = $1 and status = 'pending') waiting,
        (select count(*) from runs where workspace_id = $1 and started_at >= $2) runs_today,
        (select count(*) from messages where workspace_id = $1 and direction = 'out' and created_at >= $3) sent_week,
        (select count(*) from messages where workspace_id = $1 and direction = 'in' and created_at >= $3) replies_week`,
      [w, since(1), since(7)])
    const attention = await d.sql<{ kind: string; n: string; failed: string; failed_run: string | null }>(
      `select a.kind,
        (select count(*) from approvals p where p.workspace_id = a.workspace_id and p.kind = a.kind and p.status = 'pending') n,
        (select count(*) from runs r where r.workspace_id = a.workspace_id and r.kind = a.kind and r.status = 'failed' and r.started_at >= $2 and not exists (select 1 from runs n where n.thread_id = r.thread_id and n.id > r.id) and not exists (select 1 from steps s where s.run_id = r.id and s.state = 'dismissed')) failed,
        (select r.id from runs r where r.workspace_id = a.workspace_id and r.kind = a.kind and r.status = 'failed' and r.started_at >= $2 and not exists (select 1 from runs n where n.thread_id = r.thread_id and n.id > r.id) and not exists (select 1 from steps s where s.run_id = r.id and s.state = 'dismissed') order by r.id desc limit 1) failed_run
       from agents a where a.workspace_id = $1`, [w, since(1)])
    const recent = await d.sql(`select id, kind, trigger, ask, status, started_at, finished_at from runs where workspace_id = $1 order by started_at desc limit 6`, [w])
    const goals = await activeGoals(d, w)
    return c.json({
      goals,
      stats: { waiting: +s.waiting, runsToday: +s.runs_today, sentWeek: +s.sent_week, repliesWeek: +s.replies_week },
      attention: Object.fromEntries(attention.map((a) => [a.kind, { approvals: +a.n, failed: +a.failed, failedRun: a.failed_run ? Number(a.failed_run) : null }])),
      recent,
    })
  })

  // the chat models this Groq account can use today
  app.get('/models', async (c) => c.json({ models: await listModels(c.get('d')) }))

  // agents
  app.get('/agents', async (c) => {
    const d = c.get('d')
    const rows = await d.sql<Record<string, any>>(`select kind, name, role, about, model, instructions, standing_task, schedule, daily_limit, approvals, enabled, last_scheduled_at, monthly_budget from agents where workspace_id = $1 order by array_position(array['dome','bean','block','capsule','clock'], kind)`, [ws(c)])
    for (const r of rows) r.used_this_month = await usedThisMonth(d, ws(c), r.kind)
    return c.json(rows)
  })
  app.patch('/agents/:kind', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const set: string[] = [], vals: unknown[] = [ws(c), c.req.param('kind')]
    const put = (col: string, v: unknown) => { vals.push(v); set.push(`${col} = $${vals.length}`) }
    if (b.model !== undefined) {
      const ok = MODELS.includes(b.model) || (await listModels(c.get('d'))).includes(b.model)
      if (!ok) return c.json({ error: 'That model is not available on your Groq account.' }, 400)
      put('model', b.model)
    }
    if (b.instructions !== undefined) put('instructions', String(b.instructions).slice(0, 4000))
    if (b.standing_task !== undefined) put('standing_task', String(b.standing_task).slice(0, 2000))
    if (b.schedule !== undefined) {
      if (b.schedule !== 'Only when I ask' && !parseSchedule(String(b.schedule))) return c.json({ error: 'That schedule is not one we understand.' }, 400)
      put('schedule', b.schedule)
    }
    if (b.daily_limit !== undefined) { const n = Number(b.daily_limit); if (!Number.isInteger(n) || n < 0 || n > 500) return c.json({ error: 'The daily limit must be 0 to 500.' }, 400); put('daily_limit', n) }
    if (b.monthly_budget !== undefined) { const n = Number(b.monthly_budget); if (!Number.isInteger(n) || n < 0 || n > 100_000_000) return c.json({ error: 'The budget must be 0 (no limit) to 100,000,000 tokens.' }, 400); put('monthly_budget', n) }
    if (b.approvals !== undefined) put('approvals', !!b.approvals)
    if (b.enabled !== undefined) put('enabled', !!b.enabled)
    if (!set.length) return c.json({ error: 'Nothing to change.' }, 400)
    const [row] = await c.get('d').sql(`update agents set ${set.join(', ')} where workspace_id = $1 and kind = $2 returning *`, vals)
    return row ? c.json(row) : c.json({ error: 'No such agent.' }, 404)
  })
  // Start a run; the dashboard then asks for one turn at a time with /advance.
  // `thread` continues an earlier conversation.
  app.post('/agents/:kind/runs', async (c) => {
    const d = c.get('d'), wid = ws(c), kind = c.req.param('kind')
    const b = await c.req.json().catch(() => ({}))
    const text = String(b.ask ?? '').trim()
    if (!text) return c.json({ error: 'Say what you want done.' }, 400)
    if (!KINDS.includes(kind)) return c.json({ error: 'No such agent.' }, 404)
    const [busy] = await d.sql(`select 1 from runs where workspace_id = $1 and kind = $2 and status = 'running'`, [wid, kind])
    if (busy) return c.json({ error: 'This agent is already working. Wait for it to finish.' }, 409)
    try {
      // attached text files: a few, each kept small enough for the model's limits
      const files = (Array.isArray(b.files) ? b.files : []).slice(0, 3)
        .map((f: any) => ({ name: String(f?.name ?? 'file').slice(0, 80), text: String(f?.text ?? '') }))
      const tooBig = files.find((f: { text: string }) => f.text.length > FILE_MAX)
      if (tooBig) return c.json({ error: `${tooBig.name} is too long for the agent to read in one go (over ${FILE_MAX.toLocaleString()} characters). Send a shorter part, or import contacts from the Contacts page.` }, 400)
      // "try again" / "continue" after a run that failed or was stopped: reopen it
      if (b.thread && !files.length && FOLLOW_ON.test(text)) {
        const [latest] = await d.sql<{ id: number }>(`select id from runs where workspace_id = $1 and kind = $2 and thread_id = (select thread_id from runs where workspace_id = $1 and id = $3) order by id desc limit 1`, [wid, kind, Number(b.thread)])
        if (latest && await resumeRun(d, wid, Number(latest.id))) return c.json({ id: Number(latest.id), resumed: true }, 200)
      }
      // The workflow is chosen by code, not by the model. An explicit id is
      // accepted only if it is a declared workflow; otherwise an obvious ask
      // maps to one deterministic workflow. Anything else has no workflow.
      const asked = b.workflow ? String(b.workflow).slice(0, 120) : null
      const workflow = asked && manifest(asked) ? asked : (icmEnabled(d) ? selectWorkflow(kind, text) : null)
      const id = await startRun(d, wid, kind, withFiles(text.slice(0, 4000), files.filter((f: { text: string }) => f.text.trim())), 'ask', b.thread ? Number(b.thread) : null, {
        budget: cleanBudgetInput(b.budget) ?? undefined,
        workflow,
      })
      return c.json({ id }, 201)
    } catch (e) { return c.json({ error: (e as Error).message }, 400) }
  })
  // ?stream=1 answers as server-sent events: `text` while the model writes,
  // then one `done` with the status and how long to wait.
  app.post('/runs/:id/advance', async (c) => {
    const d = c.get('d'), id = Number(c.req.param('id')), w = ws(c)
    const after = async (status: string) => {
      // paused (Groq busy, or another caller has the turn): say how long to wait
      const [r] = await d.sql<{ lock_until: Date | null }>(`select lock_until from runs where id = $1`, [id])
      const wait = status === 'running' && r?.lock_until ? Math.max(0, Math.ceil((new Date(r.lock_until).getTime() - d.now().getTime()) / 1000)) : 0
      return { status, wait }
    }
    if (c.req.query('stream') !== '1') {
      const status = await advance(d, w, id)
      if (status === 'missing') return c.json({ error: 'No such run.' }, 404)
      return c.json(await after(status))
    }
    return streamSSE(c, async (s) => {
      // A write to a client that has gone must never take the turn down with it: the turn
      // is saved by the run itself, and the dashboard finds it by polling.
      let chain = Promise.resolve()
      const send = (event: string, data: string) => { chain = chain.then(() => s.writeSSE({ event, data })).catch(() => {}) }
      // Words only flow while the model writes. A turn spends most of its time in tools or
      // waiting on Groq, with nothing sent, and proxies close a connection that stays silent
      // for about 100s: the dashboard then lost the turn's result. A ping every 10s keeps it open.
      const ping = setInterval(() => send('ping', '1'), 10_000)
      try {
        // the turn is registered with the Worker so it finishes even if the tab closes mid-way
        const turn = advance(d, w, id, (t) => send('text', JSON.stringify(t)), () => send('step', '1'))
        void later(c, turn.catch(() => {}))
        const status = await turn
        await chain
        const result = await after(status)
        send('done', JSON.stringify(result))
        await chain
      } finally { clearInterval(ping) }
    })
  })

  // A message sent while the agent is working: it reads it before its next step.
  // queued: false means the run is no longer working, so the screen sends it as a new message.
  app.post('/runs/:id/note', async (c) => {
    const d = c.get('d'), w = ws(c), id = Number(c.req.param('id'))
    const b = await c.req.json().catch(() => ({}))
    const text = String(b.text ?? '').trim().slice(0, 2000)
    if (!text) return c.json({ error: 'Say something first.' }, 400)
    const [n] = await d.sql<{ id: number }>(
      `insert into run_notes (workspace_id, run_id, text, created_at)
       select $1, $2, $3, $4 where exists (select 1 from runs where workspace_id = $1 and id = $2 and status = 'running')
       returning id`, [w, id, text, d.now()])
    return c.json(n ? { queued: true, id: Number(n.id) } : { queued: false })
  })

  // Judgment calls the agents asked, and the answers they keep
  app.get('/decisions', async (c) => c.json(await c.get('d').sql(
    `select id, kind, question, options, recommendation, why, answer, run_id, created_at, answered_at from decisions
      where workspace_id = $1 and retired_at is null order by (answer is null) desc, coalesce(answered_at, created_at) desc limit 200`, [ws(c)])))
  app.post('/decisions/:id/answer', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const r = await decisions.answer(c.get('d'), ws(c), Number(c.req.param('id')), String(b.answer ?? ''), { everyone: !!b.everyone })
    if ('error' in r) return c.json({ error: r.error }, r.status as 400 | 404)
    return c.json({ ok: true, delivered: r.delivered })
  })
  // no longer applies: the agents stop following it (kept for the record)
  app.post('/decisions/:id/retire', async (c) => {
    const d = c.get('d')
    const [r] = await d.sql(`update decisions set retired_at = $3 where workspace_id = $1 and id = $2 and retired_at is null returning id`, [ws(c), Number(c.req.param('id')), d.now()])
    return r ? c.json({ ok: true }) : c.json({ error: 'No such decision.' }, 404)
  })

  // A failed run stays on the agent's badge until it is tried again, answered
  // in the same conversation, or dismissed here (kept as a step, so the run
  // itself is unchanged).
  app.post('/runs/:id/dismiss', async (c) => {
    const d = c.get('d'), id = Number(c.req.param('id'))
    const [r] = await d.sql(`select 1 from runs where workspace_id = $1 and id = $2 and status = 'failed'`, [ws(c), id])
    if (!r) return c.json({ error: 'Only a failed run can be dismissed.' }, 400)
    await d.sql(`insert into steps (run_id, icon, text, state) select $1, 'check', 'Dismissed', 'dismissed' where not exists (select 1 from steps where run_id = $1 and state = 'dismissed')`, [id])
    return c.json({ ok: true })
  })

  app.post('/runs/:id/resume', async (c) => {
    const ok = await resumeRun(c.get('d'), ws(c), Number(c.req.param('id')))
    return ok ? c.json({ status: 'running' }) : c.json({ error: 'This run cannot pick up where it stopped. Ask again instead.' }, 409)
  })

  app.post('/runs/:id/stop', async (c) => {
    const ok = await stopRun(c.get('d'), ws(c), Number(c.req.param('id')))
    return ok ? c.json({ status: 'stopped' }) : c.json({ error: 'This run already finished.' }, 409)
  })

  // runs
  app.get('/runs', async (c) => {
    const kind = c.req.query('kind') ?? null
    // threads=1: one row per conversation, its first ask, newest activity first
    const rows = c.req.query('threads')
      ? await c.get('d').sql(
        `select t.id, t.kind, t.trigger, t.ask, l.status, t.started_at, l.started_at last_at, l.n
           from runs t join lateral (select status, started_at, count(*) over () n from runs r where r.thread_id = t.id order by r.id desc limit 1) l on true
          where t.workspace_id = $1 and t.id = t.thread_id and ($2::text is null or t.kind = $2) order by l.started_at desc limit $3`,
        [ws(c), kind, num(c.req.query('limit'), 50, 200)])
      : await c.get('d').sql(
        `select id, kind, trigger, ask, status, model, thread_id, tokens_in, tokens_out, started_at, finished_at from runs
          where workspace_id = $1 and ($2::text is null or kind = $2) order by started_at desc limit $3`,
        [ws(c), kind, num(c.req.query('limit'), 50, 200)])
    return c.json(rows)
  })
  app.get('/runs/:id', async (c) => {
    const d = c.get('d'), id = Number(c.req.param('id'))
    const [one] = await d.sql<{ thread_id: number }>(`select thread_id from runs where workspace_id = $1 and id = $2`, [ws(c), id])
    if (!one) return c.json({ error: 'No such run.' }, 404)
    // the whole conversation this run belongs to
    const runs = await d.sql<Record<string, any>>(
      `select id, kind, trigger, ask, status, model, answer, error, thread_id, tokens_in, tokens_out, started_at, finished_at,
              plan, review, rating, rating_note, workflow, attempt, turns >= ${MAX_TURNS} as ran_out
         from runs where thread_id = $1 order by id`, [one.thread_id])
    // The dashboard asks for this every 3s while a run works. Two queries per run in the
    // conversation meant 13+ database round trips a poll for a six-run thread.
    const ids = runs.map((r) => Number(r.id))
    const [steps, approvals, notes, questions] = await Promise.all([
      d.sql<Record<string, any>>(`select run_id, icon, text, state, created_at from steps where run_id = any($1::bigint[]) order by id`, [ids]),
      d.sql<Record<string, any>>(`select id, run_id, kind, type, title, detail, payload, status, error, delivery_state, provider_message_id from approvals where run_id = any($1::bigint[]) order by id`, [ids]),
      d.sql<Record<string, any>>(`select id, run_id, text, created_at, taken_at from run_notes where workspace_id = $2 and run_id = any($1::bigint[]) order by id`, [ids, ws(c)]),
      d.sql<Record<string, any>>(`select id, run_id, kind, question, options, recommendation, why, answer, answered_at from decisions where workspace_id = $2 and run_id = any($1::bigint[]) and retired_at is null order by id`, [ids, ws(c)]),
    ])
    for (const r of runs) {
      r.steps = steps.filter((x) => Number(x.run_id) === Number(r.id)).map(({ run_id: _r, ...rest }) => rest)
      r.approvals = approvals.filter((x) => Number(x.run_id) === Number(r.id))
      r.notes = notes.filter((x) => Number(x.run_id) === Number(r.id)).map(({ run_id: _r, ...rest }) => ({ ...rest, id: Number(rest.id) }))
      r.questions = questions.filter((x) => Number(x.run_id) === Number(r.id)).map(({ run_id: _r, ...rest }) => ({ ...rest, id: Number(rest.id) }))
    }
    return c.json({ thread_id: Number(one.thread_id), runs })
  })
  // Ordered, replayable activity: a reconnecting client can ask for everything
  // after the last sequence number it saw. The SSE stream itself is unchanged.
  app.get('/runs/:id/events', async (c) => {
    const d = c.get('d'), id = Number(c.req.param('id'))
    const [one] = await d.sql(`select 1 from runs where workspace_id = $1 and id = $2`, [ws(c), id])
    if (!one) return c.json({ error: 'No such run.' }, 404)
    const after = Math.max(0, Number(c.req.query('after') ?? 0) || 0)
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 200) || 200, 1), 500)
    const events = await d.sql(
      `select id, seq, turn, type, payload, created_at from run_events
        where workspace_id = $1 and run_id = $2 and seq > $3 order by seq limit $4`,
      [ws(c), id, after, limit])
    return c.json({ run_id: id, after, events })
  })

  // approvals
  app.get('/approvals', async (c) => {
    const status = c.req.query('status') ?? 'pending'
    const rows = await c.get('d').sql(
      `select id, run_id, kind, type, title, detail, payload, status, error, created_at, decided_at from approvals
        where workspace_id = $1 and status = $2 order by created_at ${status === 'pending' ? 'asc' : 'desc'} limit 200`, [ws(c), status])
    return c.json(rows)
  })
  app.post('/approvals/approve-all', async (c) => {
    const d = c.get('d'), w = ws(c)
    const { kind } = await c.req.json().catch(() => ({}))
    const ids = await d.sql<{ id: number }>(`select id from approvals where workspace_id = $1 and status = 'pending' and ($2::text is null or kind = $2) order by id`, [w, kind ?? null])
    let sent = 0, failed = 0
    for (const r of ids) { const x = await decide(d, w, Number(r.id), c.get('user').id, true); x.ok ? sent++ : failed++ }
    return c.json({ approved: sent, failed })
  })
  app.post('/approvals/:id/:action{approve|decline}', async (c) => {
    const d = c.get('d')
    // an edited draft can be approved as edited
    const b = await c.req.json().catch(() => ({}))
    const id = Number(c.req.param('id'))
    let edited = false
    // copies on an email draft (cc, bcc): checked like the main address, not a change to learn from
    if (c.req.param('action') === 'approve' && (b.cc !== undefined || b.bcc !== undefined)) {
      const cc = addressList(b.cc), bcc = addressList(b.bcc)
      if (!cc.ok) return c.json({ error: `${cc.bad} in Cc does not look like an email address.` }, 400)
      if (!bcc.ok) return c.json({ error: `${bcc.bad} in Bcc does not look like an email address.` }, 400)
      await d.sql(`update approvals set payload = payload || $3::jsonb where workspace_id = $1 and id = $2 and status = 'pending' and type = 'email'`,
        [ws(c), id, JSON.stringify({ cc: cc.list, bcc: bcc.list })])
    }
    if (c.req.param('action') === 'approve' && (b.subject || b.body || b.text)) {
      const [a] = await d.sql<{ payload: any; type: string }>(`select payload, type from approvals where workspace_id = $1 and id = $2 and status = 'pending'`, [ws(c), id])
      if (a) {
        const p = { ...a.payload }
        // keep the draft as written, so the agent can learn from what was changed
        if (!p.original) p.original = a.type === 'email' ? { subject: a.payload.subject, body: a.payload.body } : { text: a.payload.text }
        if (a.type === 'email') { if (b.subject) p.subject = String(b.subject).slice(0, 200); if (b.body) p.body = String(b.body).slice(0, 5000) }
        else if (b.text) p.text = String(b.text).slice(0, 3000)
        await d.sql(`update approvals set payload = $2 where id = $1`, [id, JSON.stringify(p)])
        edited = true
      }
    }
    const r = await decide(d, ws(c), id, c.get('user').id, c.req.param('action') === 'approve')
    // approved with changes: learn from them after answering
    if (r.ok && edited) await w.later(c, learnFromEdit(d, ws(c), id).catch(() => []))
    return r.ok ? c.json(r) : c.json({ error: r.error }, 409)
  })

  // contacts
  app.get('/contacts', async (c) => {
    const q = c.req.query('q')?.trim()
    const rows = await c.get('d').sql(
      `select id, name, business, email, phone, area, website, stage, source, last_touch_at, created_at from contacts
        where workspace_id = $1 and ($2::text is null or stage = $2)
          and ($3::text is null or business ilike '%' || $3 || '%' or email ilike '%' || $3 || '%' or area ilike '%' || $3 || '%')
        order by created_at desc limit $4`,
      [ws(c), c.req.query('stage') ?? null, q || null, num(c.req.query('limit'), 200, 1000)])
    return c.json(rows)
  })
  const insertContact = async (d: Deps, w: string, x: ContactIn, source: string) => {
    const email = x.email && EMAIL_RE.test(x.email) ? x.email.toLowerCase() : null
    const rows = await d.sql<{ id: number }>(
      `insert into contacts (workspace_id, business, name, email, email_source, phone, area, website, source) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id`,
      [w, x.business.slice(0, 200), x.name ?? null, email, email ? source : null, x.phone ?? null, x.area ?? null, x.website ?? null, source])
    return rows[0]?.id ?? null
  }
  app.post('/contacts', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!b.business?.trim()) return c.json({ error: 'Add the business name.' }, 400)
    if (b.email && !EMAIL_RE.test(b.email)) return c.json({ error: 'That email address does not look right.' }, 400)
    const id = await insertContact(c.get('d'), ws(c), { ...b, business: b.business.trim() }, 'manual')
    return id ? c.json({ id }, 201) : c.json({ error: 'That contact is already saved.' }, 409)
  })
  app.post('/contacts/import', async (c) => {
    const text = await c.req.text()
    if (text.length > 2_000_000) return c.json({ error: 'The file is too large (2 MB at most).' }, 413)
    const { rows, error } = contactsFromCsv(text)
    if (error) return c.json({ error }, 400)
    let added = 0
    for (const r of rows.slice(0, 5000)) if (await insertContact(c.get('d'), ws(c), r, 'import')) added++
    return c.json({ added, skipped: rows.length - added })
  })
  // Delete contacts (one or many). Their emails stay in Mail; drafts still
  // waiting for them are declined, and meetings keep their time without them.
  app.post('/contacts/delete', async (c) => {
    const d = c.get('d'), b = await c.req.json().catch(() => ({}))
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter((x: number) => Number.isInteger(x) && x > 0).slice(0, 1000)
    if (!ids.length) return c.json({ error: 'Pick the contacts to delete.' }, 400)
    await d.sql(`update approvals set status = 'declined', decided_at = $3 where workspace_id = $1 and status = 'pending' and type = 'email' and (payload->>'contact_id')::bigint = any($2::bigint[])`, [ws(c), ids, d.now()])
    const gone = await d.sql(`delete from contacts where workspace_id = $1 and id = any($2::bigint[]) returning id`, [ws(c), ids])
    return c.json({ deleted: gone.length })
  })

  // Edit a contact. An email the person types in is theirs to vouch for
  // (email_source 'person'), so agents may write to it.
  app.patch('/contacts/:id', async (c) => {
    const d = c.get('d'), b = await c.req.json().catch(() => ({}))
    if (b.stage !== undefined && !STAGES.includes(b.stage)) return c.json({ error: 'Unknown stage.' }, 400)
    const text = (v: unknown, n: number) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, n))
    const business = text(b.business, 200), name = text(b.name, 120), phone = text(b.phone, 40), area = text(b.area, 120), website = text(b.website, 300)
    if (business !== undefined && !business) return c.json({ error: 'A contact needs a business name.' }, 400)
    let email = text(b.email, 254)?.toLowerCase()
    if (email && !EMAIL_RE.test(email)) return c.json({ error: 'That email address does not look right.' }, 400)
    const id = Number(c.req.param('id'))
    if (email) {
      const [taken] = await d.sql<{ business: string }>(`select business from contacts where workspace_id = $1 and lower(email) = $2 and id <> $3`, [ws(c), email, id])
      if (taken) return c.json({ error: `${email} is already saved for ${taken.business}.` }, 409)
    }
    // undefined: leave as it is; '' : clear it
    const set = (v: string | undefined) => (v === undefined ? null : v === '' ? '' : v)
    const [row] = await d.sql(
      `update contacts set
         stage = coalesce($3, stage), business = coalesce($4, business),
         name = case when $5::text is null then name else nullif($5, '') end,
         phone = case when $6::text is null then phone else nullif($6, '') end,
         area = case when $7::text is null then area else nullif($7, '') end,
         website = case when $8::text is null then website else nullif($8, '') end,
         email = case when $9::text is null then email else nullif($9, '') end,
         email_source = case when $9::text is null then email_source when $9 = '' then null when lower(coalesce(email, '')) = $9 then email_source else 'person' end
        where workspace_id = $1 and id = $2
        returning id, name, business, email, phone, area, website, stage, source, last_touch_at, created_at`,
      [ws(c), id, b.stage ?? null, business ?? null, set(name), set(phone), set(area), set(website), set(email)])
    return row ? c.json(row) : c.json({ error: 'No such contact.' }, 404)
  })

  // meetings: ?from=&to= are ISO instants; with neither, from today on
  app.get('/meetings', async (c) => {
    const d = c.get('d'), q = (k: string) => { const v = c.req.query(k); const t = v ? new Date(v) : null; return t && !isNaN(+t) ? t : null }
    const from = c.req.query('past') === '1' ? null : q('from') ?? lagosMidnight(d.now())
    return c.json(await meetingsBetween(d, ws(c), from, q('to'), 500))
  })
  const meetingIn = async (d: Deps, w: string, b: any, partial: boolean): Promise<{ error: string } | Record<string, unknown>> => {
    const out: Record<string, unknown> = {}
    if (!partial || b.title !== undefined) { const t = String(b.title ?? '').trim(); if (!t) return { error: 'Give the meeting a title.' }; out.title = t.slice(0, 160) }
    if (!partial || b.starts_at !== undefined) { const at = parseLagos(b.starts_at); if (!at) return { error: 'Pick a date and time.' }; out.starts_at = at }
    if (b.minutes !== undefined) out.minutes = Math.min(Math.max(Number(b.minutes) || 30, 5), 600)
    if (b.location !== undefined) out.location = String(b.location ?? '').trim().slice(0, 300) || null
    if (b.notes !== undefined) out.notes = String(b.notes ?? '').slice(0, 2000)
    if (b.status !== undefined) { if (!MEETING_STATUS.includes(b.status)) return { error: 'Unknown status.' }; out.status = b.status }
    if (b.contact_id !== undefined) {
      const id = b.contact_id ? Number(b.contact_id) : null
      if (id) { const [ct] = await d.sql(`select 1 from contacts where workspace_id = $1 and id = $2`, [w, id]); if (!ct) return { error: 'No such contact.' } }
      out.contact_id = id
    }
    return out
  }
  app.post('/meetings', async (c) => {
    const d = c.get('d'), v = await meetingIn(d, ws(c), await c.req.json().catch(() => ({})), false)
    if ('error' in v) return c.json(v, 400)
    const cols = Object.keys(v)
    const [row] = await d.sql<{ id: number }>(`insert into meetings (workspace_id, source, ${cols.join(', ')}) values ($1, 'person', ${cols.map((_, i) => `$${i + 2}`).join(', ')}) returning id`, [ws(c), ...cols.map((k) => v[k])])
    const [m] = await d.sql(`select ${MEETING_COLS} from meetings m left join contacts c on c.id = m.contact_id where m.id = $1`, [row.id])
    return c.json(m, 201)
  })
  app.patch('/meetings/:id', async (c) => {
    const d = c.get('d'), v = await meetingIn(d, ws(c), await c.req.json().catch(() => ({})), true)
    if ('error' in v) return c.json(v, 400)
    const cols = Object.keys(v)
    if (cols.length) await d.sql(`update meetings set ${cols.map((k, i) => `${k} = $${i + 3}`).join(', ')} where workspace_id = $1 and id = $2`, [ws(c), Number(c.req.param('id')), ...cols.map((k) => v[k])])
    const [m] = await d.sql(`select ${MEETING_COLS} from meetings m left join contacts c on c.id = m.contact_id where m.workspace_id = $1 and m.id = $2`, [ws(c), Number(c.req.param('id'))])
    return m ? c.json(m) : c.json({ error: 'No such meeting.' }, 404)
  })
  app.delete('/meetings/:id', async (c) => {
    const r = await c.get('d').sql(`delete from meetings where workspace_id = $1 and id = $2 returning id`, [ws(c), Number(c.req.param('id'))])
    return r.length ? c.json({ ok: true }) : c.json({ error: 'No such meeting.' }, 404)
  })

  // mail and briefings
  app.get('/messages', async (c) => {
    const rows = await c.get('d').sql(
      `select m.id, m.direction, m.contact_id, c.business, m.reply_to_id, m.from_addr, m.to_addr, m.cc, m.bcc, m.subject, m.body, m.created_at
         from messages m left join contacts c on c.id = m.contact_id
        where m.workspace_id = $1 and ($2::text is null or m.direction = $2) and ($4::bigint is null or m.contact_id = $4) order by m.created_at desc limit $3`,
      [ws(c), c.req.query('direction') ?? null, num(c.req.query('limit'), 100, 500), c.req.query('contact_id') ? Number(c.req.query('contact_id')) : null])
    return c.json(rows)
  })
  // write and send an email yourself (a new one, or a reply in a conversation)
  app.post('/messages', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const r = await compose(c.get('d'), ws(c), { to: b.to, cc: b.cc, bcc: b.bcc, subject: b.subject, body: b.body, replyTo: b.reply_to_id ?? null })
    return r.ok ? c.json({ id: r.id }, 201) : c.json({ error: r.error }, r.status)
  })
  app.get('/briefings', async (c) => {
    const rows = await c.get('d').sql(`select id, type, for_day, body, created_at from briefings where workspace_id = $1 order by for_day desc, type limit 60`, [ws(c)])
    return c.json(rows)
  })

  // usage: runs and tokens per agent and per day (Lagos days)
  app.get('/usage', async (c) => {
    const d = c.get('d'), days = num(c.req.query('days'), 30, 90)
    const since = new Date(d.now().getTime() - days * 86_400_000)
    const byAgent = await d.sql(
      `select kind, count(*)::int runs, count(*) filter (where status = 'failed')::int failed, coalesce(sum(tokens_in), 0)::int tokens_in, coalesce(sum(tokens_out), 0)::int tokens_out
         from runs where workspace_id = $1 and started_at >= $2 group by kind`, [ws(c), since])
    const byDay = await d.sql(
      `select to_char(started_at at time zone 'Africa/Lagos', 'YYYY-MM-DD') as day, count(*)::int runs, coalesce(sum(tokens_in + tokens_out), 0)::int tokens
         from runs where workspace_id = $1 and started_at >= $2 group by 1 order by 1`, [ws(c), since])
    // How fast agents start: seconds from sending to the first thing the person sees
    // (the first step, or the answer when there were no steps). Asked runs only.
    const speedSql = (by: string) =>
      `select ${by} count(*)::int n,
              round(percentile_cont(0.5) within group (order by secs)::numeric, 1)::float p50,
              round(percentile_cont(0.9) within group (order by secs)::numeric, 1)::float p90,
              round(percentile_cont(0.99) within group (order by secs)::numeric, 1)::float p99
         from (select r.kind, extract(epoch from (coalesce((select min(s.created_at) from steps s where s.run_id = r.id), r.finished_at) - r.started_at)) secs
                 from runs r where r.workspace_id = $1 and r.started_at >= $2 and r.trigger = 'ask') x
        where secs is not null and secs >= 0 ${by ? 'group by kind' : ''}`
    const [speedAll] = await d.sql(speedSql(''), [ws(c), since])
    const speedByAgent = await d.sql(speedSql('kind,'), [ws(c), since])
    // How good the drafts are: what the person did with each one. Sent as written,
    // sent after editing (the original is kept), or declined.
    const drafts = await d.sql(
      `select kind,
              count(*) filter (where status in ('approved', 'sending', 'sent', 'failed') and not (payload ? 'original'))::int as_written,
              count(*) filter (where status in ('approved', 'sending', 'sent', 'failed') and payload ? 'original')::int edited,
              count(*) filter (where status = 'declined')::int declined,
              count(*) filter (where status = 'pending')::int waiting
         from approvals where workspace_id = $1 and created_at >= $2 group by kind`, [ws(c), since])
    return c.json({ days, byAgent, byDay, speed: { all: speedAll?.n ? speedAll : null, byAgent: speedByAgent }, drafts })
  })

  // what is connected, read from which keys are set (never the keys themselves)
  app.get('/connectors', (c) => {
    const e = c.get('d').env
    return c.json([
      { id: 'groq', name: 'Groq (models)', connected: !!e.GROQ_API_KEY },
      { id: 'email', name: 'Email (usezome.com)', connected: !!e.RESEND_API_KEY },
      { id: 'replies', name: 'Replies (reply.usezome.com)', connected: !!e.RESEND_WEBHOOK_SECRET },
      { id: 'places', name: e.PLACES_API_KEY ? 'Google Places' : 'OpenStreetMap', connected: true },
      { id: 'web', name: 'Web search', connected: !!e.TAVILY_API_KEY },
      { id: 'partners', name: 'Zome partners', connected: !!e.ZOME_API_KEY },
      { id: 'ledger', name: 'Zome ledger', connected: !!e.ZOME_API_KEY },
      { id: 'bachs', name: 'Bachs (through Zome)', connected: !!e.ZOME_API_KEY },
      { id: 'kora', name: 'Kora (through Zome)', connected: !!e.ZOME_API_KEY },
      { id: 'x', name: 'X', connected: false },
      { id: 'linkedin', name: 'LinkedIn', connected: false },
      { id: 'instagram', name: 'Instagram', connected: false },
    ])
  })

  // skills: named instructions an agent (or every agent) follows
  app.get('/skills', async (c) => c.json(await c.get('d').sql(`select id, kind, name, instructions, created_at from skills where workspace_id = $1 order by id`, [ws(c)])))
  app.post('/skills', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!b.name?.trim()) return c.json({ error: 'Name the skill.' }, 400)
    if (b.kind && !KINDS.includes(b.kind)) return c.json({ error: 'No such agent.' }, 400)
    const [row] = await c.get('d').sql(`insert into skills (workspace_id, kind, name, instructions) values ($1, $2, $3, $4) returning *`,
      [ws(c), b.kind ?? null, String(b.name).trim().slice(0, 80), String(b.instructions ?? '').slice(0, 4000)])
    return c.json(row, 201)
  })
  app.patch('/skills/:id', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const [row] = await c.get('d').sql(`update skills set name = coalesce($3, name), instructions = coalesce($4, instructions) where workspace_id = $1 and id = $2 returning *`,
      [ws(c), Number(c.req.param('id')), b.name?.trim()?.slice(0, 80) || null, b.instructions === undefined ? null : String(b.instructions).slice(0, 4000)])
    return row ? c.json(row) : c.json({ error: 'No such skill.' }, 404)
  })
  app.delete('/skills/:id', async (c) => {
    const rows = await c.get('d').sql(`delete from skills where workspace_id = $1 and id = $2 returning id`, [ws(c), Number(c.req.param('id'))])
    return rows.length ? c.json({ ok: true }) : c.json({ error: 'No such skill.' }, 404)
  })

  // 👍 / 👎 on a run; a 👎 with a note becomes something the agent remembers
  app.post('/runs/:id/rate', async (c) => {
    const d = c.get('d'), b = await c.req.json().catch(() => ({}))
    const rating = Number(b.rating)
    if (rating !== 1 && rating !== -1) return c.json({ error: 'Rate it good (1) or not good (-1).' }, 400)
    const note = String(b.note ?? '').trim().slice(0, 500)
    const [r] = await d.sql<{ id: number; kind: string }>(`update runs set rating = $3, rating_note = $4 where workspace_id = $1 and id = $2 returning id, kind`, [ws(c), Number(c.req.param('id')), rating, note || null])
    if (!r) return c.json({ error: 'No such run.' }, 404)
    if (note) await d.sql(`insert into memories (workspace_id, kind, text, run_id) values ($1, $2, $3, $4)`, [ws(c), r.kind, `${rating > 0 ? 'The person liked' : 'The person did not like'} a run: ${note}`, r.id])
    return c.json({ ok: true, remembered: !!note })
  })

  // goals: what the company and each agent work towards
  app.get('/goals', async (c) => {
    const d = c.get('d')
    const rows = await d.sql<Goal>(`select id, kind, title, metric, target, progress, to_char(due, 'YYYY-MM-DD') due, done, created_at from goals where workspace_id = $1 order by done, kind nulls first, id`, [ws(c)])
    return c.json(await withProgress(d, ws(c), rows))
  })
  app.post('/goals', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const title = String(b.title ?? '').trim()
    const target = Number(b.target)
    if (!title) return c.json({ error: 'Name the goal.' }, 400)
    if (!Number.isInteger(target) || target < 1) return c.json({ error: 'Set a target of 1 or more.' }, 400)
    if (b.metric && !(b.metric in METRICS)) return c.json({ error: 'Unknown measure.' }, 400)
    if (b.kind && !KINDS.includes(b.kind)) return c.json({ error: 'No such agent.' }, 400)
    const [row] = await c.get('d').sql(`insert into goals (workspace_id, kind, title, metric, target, due) values ($1, $2, $3, $4, $5, $6) returning id`,
      [ws(c), b.kind || null, title.slice(0, 160), b.metric || 'manual', target, b.due || null])
    return c.json(row, 201)
  })
  app.patch('/goals/:id', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const [row] = await c.get('d').sql(`update goals set progress = coalesce($3, progress), done = coalesce($4, done), title = coalesce($5, title), target = coalesce($6, target) where workspace_id = $1 and id = $2 returning id`,
      [ws(c), Number(c.req.param('id')), b.progress === undefined ? null : Math.max(0, Number(b.progress) || 0), b.done === undefined ? null : !!b.done, b.title ? String(b.title).slice(0, 160) : null, b.target ? Math.max(1, Number(b.target) || 1) : null])
    return row ? c.json(row) : c.json({ error: 'No such goal.' }, 404)
  })
  app.delete('/goals/:id', async (c) => {
    const rows = await c.get('d').sql(`delete from goals where workspace_id = $1 and id = $2 returning id`, [ws(c), Number(c.req.param('id'))])
    return rows.length ? c.json({ ok: true }) : c.json({ error: 'No such goal.' }, 404)
  })

  // memory: what agents keep between runs (kind null: every agent)
  app.get('/memories', async (c) => c.json(await c.get('d').sql(
    `select m.id, m.kind, m.text, m.run_id, m.created_at from memories m where m.workspace_id = $1 order by m.created_at desc limit 500`, [ws(c)])))
  app.post('/memories', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const text = String(b.text ?? '').trim()
    if (!text) return c.json({ error: 'Write what to remember.' }, 400)
    if (b.kind && !KINDS.includes(b.kind)) return c.json({ error: 'No such agent.' }, 400)
    const [row] = await c.get('d').sql(`insert into memories (workspace_id, kind, text) values ($1, $2, $3) returning id, kind, text, run_id, created_at`, [ws(c), b.kind || null, text.slice(0, 500)])
    return c.json(row, 201)
  })
  app.patch('/memories/:id', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const text = String(b.text ?? '').trim()
    if (!text) return c.json({ error: 'Write what to remember.' }, 400)
    const [row] = await c.get('d').sql(`update memories set text = $3 where workspace_id = $1 and id = $2 returning id, kind, text, run_id, created_at`, [ws(c), Number(c.req.param('id')), text.slice(0, 500)])
    return row ? c.json(row) : c.json({ error: 'Not found.' }, 404)
  })
  app.delete('/memories/:id', async (c) => {
    const rows = await c.get('d').sql(`delete from memories where workspace_id = $1 and id = $2 returning id`, [ws(c), Number(c.req.param('id'))])
    return rows.length ? c.json({ ok: true }) : c.json({ error: 'Not found.' }, 404)
  })

  // discovery: the deterministic, resumable merchant search
  app.get('/discovery', async (c) => {
    const rows = await discovery.listJobs(c.get('d'), ws(c), num(c.req.query('limit'), 20, 100))
    return c.json(rows.map((j) => ({
      id: j.id, objective: j.objective, area: j.area, categories: j.categories, status: j.status,
      stats: j.stats, error: j.error, created_at: (j as any).created_at, updated_at: (j as any).updated_at,
    })))
  })
  app.post('/discovery', async (c) => {
    const d = c.get('d'), w = ws(c), b = await c.req.json().catch(() => ({}))
    if (!String(b.area ?? '').trim()) return c.json({ error: 'Say which area to search.' }, 400)
    const job = await discovery.createJob(d, w, {
      kind: 'dome', objective: String(b.objective ?? `Find health businesses in ${b.area}`), area: b.area,
      categories: b.categories, max_total: b.max_total, max_queries: b.max_queries, grid: !!b.grid, run_id: null, idempotency_key: b.idempotency_key ?? null,
    })
    if (b.advance !== false) await discovery.advanceJob(d, w, job.id, { maxQueries: num(b.queries, 2, 12) })
    return c.json(await discovery.jobDetail(d, w, job.id))
  })
  app.get('/discovery/:id', async (c) => {
    const detail = await discovery.jobDetail(c.get('d'), ws(c), Number(c.req.param('id')))
    return detail ? c.json(detail) : c.json({ error: 'No such discovery job.' }, 404)
  })
  app.post('/discovery/:id/advance', async (c) => {
    const d = c.get('d'), w = ws(c), id = Number(c.req.param('id'))
    const b = await c.req.json().catch(() => ({}))
    // a person can buy more coverage explicitly; nothing raises the budget on its own
    if (b.max_queries !== undefined) await discovery.extendBudget(d, w, id, b.max_queries)
    const r = await discovery.advanceJob(d, w, id, { maxQueries: num(b.queries, 2, 12), concurrency: num(b.concurrency, 1, 3) })
    return c.json({ ...(await discovery.jobDetail(d, w, id)), result: { queries: r.queries, saved: r.saved, duplicates: r.duplicates, error: r.error ?? null } })
  })
  app.post('/discovery/:id/cancel', async (c) => {
    const ok = await discovery.cancelJob(c.get('d'), ws(c), Number(c.req.param('id')))
    return ok ? c.json({ ok: true }) : c.json({ error: 'No such running job.' }, 404)
  })

  // the ICM catalogue (read only)
  app.get('/workflows', (c) => c.json({ workflows: catalogue(), enabled: /^(1|true|on|yes)$/i.test(String(c.get('d').env.ICM_ENABLED ?? '')) }))

  // workspace settings
  app.get('/settings', async (c) => {
    const [row] = await c.get('d').sql(`select id, name, sending_domain, time_zone, brief from workspaces where id = $1`, [ws(c)])
    const e = c.get('d').env
    return c.json({ ...row, from_address: e.FROM_ADDRESS, reply_domain: e.REPLY_DOMAIN, forward_to: e.FORWARD_TO })
  })
  app.patch('/settings', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (b.name !== undefined && !String(b.name).trim()) return c.json({ error: 'Add a name.' }, 400)
    let tz: string | null = null
    if (b.time_zone !== undefined) {
      tz = String(b.time_zone)
      try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }) } catch { return c.json({ error: 'That is not a time zone we know.' }, 400) }
    }
    const [row] = await c.get('d').sql(`update workspaces set name = coalesce($2, name), brief = coalesce($3, brief), time_zone = coalesce($4, time_zone) where id = $1 returning id, name, brief, time_zone`,
      [ws(c), b.name === undefined ? null : String(b.name).trim().slice(0, 80), b.brief === undefined ? null : String(b.brief).slice(0, 6000), tz])
    return c.json(row)
  })

  return app
}
