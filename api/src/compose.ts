import type { Deps } from './env'
import { send, appUrl } from './mailer'
import { brandedHtml, footerLinks, footerText } from './brand'
import { EMAIL_RE, addressList } from './util'

// Mail the person writes themselves, from FROM_ADDRESS, with the same reply
// address as the agents' mail so answers come back into the conversation.

export const COMPOSE_PER_DAY = 100

export type Draft = { to: string; cc?: unknown; bcc?: unknown; subject: string; body: string; replyTo?: number | null }
export type Sent = { ok: true; id: number } | { ok: false; status: 400 | 409 | 429 | 502; error: string }

export async function compose(d: Deps, ws: string, m: Draft): Promise<Sent> {
  const to = String(m.to ?? '').trim().toLowerCase()
  const subject = String(m.subject ?? '').trim().slice(0, 200)
  const text = String(m.body ?? '').trim().slice(0, 20000)
  if (!EMAIL_RE.test(to)) return { ok: false, status: 400, error: 'That email address does not look right.' }
  if (!subject) return { ok: false, status: 400, error: 'Add a subject.' }
  if (!text) return { ok: false, status: 400, error: 'Write the email first.' }
  const cc = addressList(m.cc), bcc = addressList(m.bcc)
  if (!cc.ok) return { ok: false, status: 400, error: `${cc.bad} in Cc does not look like an email address.` }
  if (!bcc.ok) return { ok: false, status: 400, error: `${bcc.bad} in Bcc does not look like an email address.` }
  const copies = [...cc.list, ...bcc.list].filter((x) => x !== to)

  const blocked = await d.sql<{ email: string }>(`select email from do_not_contact where workspace_id = $1 and email = any($2::text[])`, [ws, [to, ...copies]])
  if (blocked.length) return { ok: false, status: 409, error: `${blocked[0].email} asked not to be contacted, so nothing was sent.` }
  const since = new Date(d.now().getTime() - 86_400_000)
  const [n] = await d.sql<{ n: string }>(`select count(*) n from messages where workspace_id = $1 and direction = 'out' and mailbox = 'manual' and created_at >= $2`, [ws, since])
  if (Number(n.n) >= COMPOSE_PER_DAY) return { ok: false, status: 429, error: `That is ${COMPOSE_PER_DAY} emails in a day, the most Bilnions sends by hand. Try again tomorrow.` }

  // the conversation it belongs to
  let replyOf: { id: number; contact_id: number | null } | undefined
  if (m.replyTo) [replyOf] = await d.sql<{ id: number; contact_id: number | null }>(`select id, contact_id from messages where workspace_id = $1 and id = $2`, [ws, Number(m.replyTo)])
  const [ct] = await d.sql<{ id: number }>(`select id from contacts where workspace_id = $1 and lower(email) = $2`, [ws, to])
  const contactId = replyOf?.contact_id ?? ct?.id ?? null
  const links = footerLinks(d.env)
  const body = `${text}\n\n${footerText(links)}`

  const [row] = await d.sql<{ id: number }>(
    `insert into messages (workspace_id, mailbox, direction, contact_id, reply_to_id, from_addr, to_addr, cc, bcc, subject, body, created_at)
     values ($1, 'manual', 'out', $2, $3, $4, $5, $9, $10, $6, $7, $8) returning id`,
    [ws, contactId, replyOf?.id ?? null, d.env.FROM_ADDRESS, to, subject, text, d.now(), cc.list.filter((x) => x !== to), bcc.list.filter((x) => x !== to)])
  const replyAddr = `replies+${row.id}@${d.env.REPLY_DOMAIN}`
  try {
    const providerId = await send(d, { from: d.env.FROM_ADDRESS, to, cc: cc.list.filter((x) => x !== to), bcc: bcc.list.filter((x) => x !== to), subject, text: body, html: brandedHtml({ subject, body: text, appUrl: appUrl(d.env), links }), replyTo: replyAddr })
    await d.sql(`update messages set provider_id = $2 where id = $1`, [row.id, providerId])
  } catch (e) {
    await d.sql(`delete from messages where id = $1`, [row.id])
    return { ok: false, status: 502, error: (e as Error).message }
  }
  if (contactId) await d.sql(`update contacts set stage = case when stage = 'Sourced' then 'Contacted' else stage end, last_touch_at = $3 where workspace_id = $1 and id = $2`, [ws, contactId, d.now()])
  return { ok: true, id: Number(row.id) }
}
