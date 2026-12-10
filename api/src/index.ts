import { Pool } from '@neondatabase/serverless'
import type { Context } from 'hono'
import type { Deps, Env, Sql } from './env'
import { makeApi } from './api'
import { runDueAgents, resumeRuns } from './schedule'
import { runDueBriefings } from './briefing'
import { resumeDiscoveryJobs } from './discovery'
import { receive, threadId } from './inbound'

// The Worker: the dashboard API on /api, a cron every 2 minutes for
// schedules and briefings, and an email handler for replies.

export function deps(env: Env): Deps {
  // a WebSocket pool instead of one HTTP fetch per query: queries on an open socket do not count as subrequests
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 4, idleTimeoutMillis: 5000 })
  pool.on('error', (e) => console.error('db pool error', e))
  const sql: Sql = async (text, params = []) => (await pool.query(text, params as any[])).rows as any
  return { env, sql, fetch: (...a) => fetch(...a), now: () => new Date(), close: () => pool.end() }
}

const app = makeApi({ deps, later: (c: Context, p) => c.executionCtx.waitUntil(p) })

export default {
  fetch: app.fetch,

  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) {
    const d = deps(env)
    ctx.waitUntil((async () => {
      try {
      await resumeRuns(d, env.WORKSPACE)
      // finish discovery jobs that nobody is advancing; a failure here must not stop the rest
      await resumeDiscoveryJobs(d, env.WORKSPACE).catch((e) => console.error('discovery resume failed', e))
      await runDueBriefings(d, env.WORKSPACE)
      await runDueAgents(d, env.WORKSPACE)
      } finally { await d.close?.() }
    })())
  },

  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext) {
    // a copy of every email always reaches a person, whatever happens below
    await message.forward(env.FORWARD_TO)
    if (threadId(message.to) === null) return
    const raw = await new Response(message.raw).arrayBuffer()
    try { await receive(deps(env), env.WORKSPACE, message.to, raw) } catch (e) { console.error('reply not stored', e) }
  },
} satisfies ExportedHandler<Env>
