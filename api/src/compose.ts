import type { Deps } from './env'
import { send, appUrl } from './mailer'
import { brandedHtml } from './brand'
import { STOP_LINE } from './approvals'
import { EMAIL_RE } from './util'

// Mail the person writes themselves, from FROM_ADDRESS, with the same reply
// address as the agents' mail so answers come back into the conversation.

export const COMPOSE_PER_DAY = 100

export type Draft = { to: string; subject: string; body: string; replyTo?: number | null }
export type Sent = { ok: true; id: number } | { ok: false; status: 400 | 409 | 429 | 502; error: string }

export async function compose(d: Deps, ws: string, m: Draft): Promise<Sent> {
  const to = String(m.to ?? '').trim().toLowerCase()
  const subject = String(m.subject ?? '').trim().slice(0, 200)
  const text = String(m.body ?? '').trim().slice(0, 20000)
  if (!EMAIL_RE.test(to)) return { ok: false, status: 400, error: 'That email address does not look right.' }
  if (!subject) return { ok: false, status: 400, error: 'Add a subject.' }
  if (!text) return { ok: false, status: 400, error: 'Write the email first.' }

  const [dnc] = await d.sql(`select 1 from do_not_contact where workspace_id = $1 and email = $2`, [ws, to])
  if (dnc) return { ok: false, status: 409, error: `${to} asked not to be contacted, so nothing was sent.` }
  const since = new Date(d.now().getTime() - 86_400_000)
  const [n] = await d.sql<{ n: string }>(`select count(*) n from messages where workspace_id = $1 and direction = 'out' and mailbox = 'manual' and created_at >= $2`, [ws, since])
  if (Number(n.n) >= COMPOSE_PER_DAY) return { ok: false, status: 429, error: `That is ${COMPOSE_PER_DAY} emails in a day, the most Bilnions sends by hand. Try again tomorrow.` }

  // the conversation it belongs to, and whether they have ever written to us
  let replyOf: { id: number; contact_id: number | null } | undefined
  if (m.replyTo) [replyOf] = await d.sql<{ id: number; contact_id: number | null }>(`select id, contact_id from messages where workspace_id = $1 and id = $2`, [ws, Number(m.replyTo)])
  const [ct] = await d.sql<{ id: number }>(`select id from contacts where workspace_id = $1 and lower(email) = $2`, [ws, to])
  const contactId = replyOf?.contact_id ?? ct?.id ?? null
  const [heard] = await d.sql(`select 1 from messages where workspace_id = $1 and direction = 'in' and lower(from_addr) = $2 limit 1`, [ws, to])
  const body = heard ? text : `${text}\n\n${STOP_LINE}`

  const [row] = await d.sql<{ id: number }>(
    `insert into messages (workspace_id, mailbox, direction, contact_id, reply_to_id, from_addr, to_addr, subject, body, created_at)
     values ($1, 'manual', 'out', $2, $3, $4, $5, $6, $7, $8) returning id`,
    [ws, contactId, replyOf?.id ?? null, d.env.FROM_ADDRESS, to, subject, body, d.now()])
  const replyAddr = `replies+${row.id}@${d.env.REPLY_DOMAIN}`
  try {
    const providerId = await send(d, { from: d.env.FROM_ADDRESS, to, subject, text: body, html: brandedHtml({ subject, body: text, footer: heard ? undefined : STOP_LINE, appUrl: appUrl(d.env) }), replyTo: replyAddr, headers: { 'List-Unsubscribe': `<mailto:${replyAddr}?subject=stop>` } })
    await d.sql(`update messages set provider_id = $2 where id = $1`, [row.id, providerId])
  } catch (e) {
    await d.sql(`delete from messages where id = $1`, [row.id])
    return { ok: false, status: 502, error: (e as Error).message }
  }
  if (contactId) await d.sql(`update contacts set stage = case when stage = 'New' then 'Contacted' else stage end, last_touch_at = $3 where workspace_id = $1 and id = $2`, [ws, contactId, d.now()])
  return { ok: true, id: Number(row.id) }
}
