import type { Deps } from './env'
import { send, appUrl } from './mailer'
import { brandedHtml, footerLinks, footerText } from './brand'

// What happens when the person decides on a draft. An approved email is
// recorded first and then sent, with a reply address that brings the answer
// back to this thread. An approved post is marked ready to publish by hand.

type Approval = { id: number; run_id: number | null; kind: string; type: string; status: string; payload: any }

export type Decision = { ok: true; status: string } | { ok: false; error: string }

const HOLD = 'Not sent automatically: approve this one yourself.'
// Emails carry no unsubscribe line or header (the owner's choice, 5 Dec 2026):
// a reply saying "stop" still puts the sender on the do-not-contact list.

export async function decide(d: Deps, ws: string, id: number, userId: number | null, approve: boolean): Promise<Decision> {
  // claim it, so two clicks cannot send twice
  const [a] = await d.sql<Approval>(
    `update approvals set status = 'sending', decided_by = $3, decided_at = $4
       where workspace_id = $1 and id = $2 and status = 'pending' returning id, run_id, kind, type, status, payload`,
    [ws, id, userId, d.now()])
  if (!a) return { ok: false, error: 'This draft was already decided, or does not exist.' }

  let status = 'declined'
  let error: string | null = null
  if (approve && a.type === 'email') {
    const r = await sendEmail(d, ws, a, userId === null)
    // an automatic send that is refused waits for the person instead
    status = r.ok ? 'approved' : r.error === HOLD ? 'pending' : 'failed'
    error = r.ok || r.error === HOLD ? null : r.error
  } else if (approve) {
    status = 'approved'
  }
  await d.sql(`update approvals set status = $2, error = $3${status === 'pending' ? ', decided_at = null, decided_by = null' : ''} where id = $1`, [a.id, status, error])
  if (a.run_id) await settleRun(d, a.run_id)
  if (status === 'pending') return { ok: false, error: HOLD }
  return status === 'failed' ? { ok: false, error: error ?? 'Sending failed' } : { ok: true, status }
}

async function sendEmail(d: Deps, ws: string, a: Approval, auto: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = a.payload as { contact_id: number | null; to: string; subject: string; body: string; internal?: boolean }
  const to = String(p.to).toLowerCase()
  // to the team's own address: no stop line, no contact to update
  if (p.internal) {
    const team = [d.env.FORWARD_TO, ...d.env.ALLOWED_EMAILS.split(',')].map((x) => (x ?? '').trim().toLowerCase()).filter(Boolean)
    if (!team.includes(to)) return { ok: false, error: `${to} is not the team's address, so this was not sent.` }
    try {
      await send(d, { from: d.env.FROM_ADDRESS, to, subject: p.subject, text: p.body.trim(), html: brandedHtml({ subject: p.subject, body: p.body, appUrl: appUrl(d.env), links: footerLinks(d.env) }) })
      return { ok: true }
    } catch (e) { return { ok: false, error: (e as Error).message } }
  }
  // sent without a person looking: only to an address with a known source,
  // still on the contact the draft was written for
  if (auto) {
    const [ct] = await d.sql<{ email: string | null; email_source: string | null }>(`select email, email_source from contacts where workspace_id = $1 and id = $2`, [ws, p.contact_id])
    if (!ct || !ct.email_source || (ct.email ?? '').toLowerCase() !== to) return { ok: false, error: HOLD }
  }
  const [dnc] = await d.sql(`select 1 from do_not_contact where workspace_id = $1 and email = $2`, [ws, to])
  if (dnc) return { ok: false, error: `${to} asked not to be contacted.` }

  const links = footerLinks(d.env)
  const body = `${p.body.trim()}\n\n${footerText(links)}`
  const [m] = await d.sql<{ id: number }>(
    `insert into messages (workspace_id, mailbox, direction, contact_id, from_addr, to_addr, subject, body)
     values ($1, 'outreach', 'out', $2, $3, $4, $5, $6) returning id`,
    [ws, p.contact_id, d.env.FROM_ADDRESS, to, p.subject, p.body.trim()])
  const replyTo = `replies+${m.id}@${d.env.REPLY_DOMAIN}`
  try {
    const providerId = await send(d, {
      from: d.env.FROM_ADDRESS, to, subject: p.subject, text: body, replyTo,
      html: brandedHtml({ subject: p.subject, body: p.body, appUrl: appUrl(d.env), links }),
    })
    await d.sql(`update messages set provider_id = $2 where id = $1`, [m.id, providerId])
    await d.sql(`update contacts set stage = case when stage = 'New' then 'Contacted' else stage end, last_touch_at = $3 where workspace_id = $1 and id = $2`, [ws, p.contact_id, d.now()])
    return { ok: true }
  } catch (e) {
    await d.sql(`delete from messages where id = $1`, [m.id])
    return { ok: false, error: (e as Error).message }
  }
}

// A run waiting on approvals is done once none are left pending.
async function settleRun(d: Deps, runId: number) {
  const [left] = await d.sql<{ n: string }>(`select count(*) n from approvals where run_id = $1 and status in ('pending', 'sending')`, [runId])
  if (Number(left.n) > 0) return
  await d.sql(`update runs set status = 'done' where id = $1 and status = 'waiting'`, [runId])
  await d.sql(`update steps set state = 'done', text = 'Approvals decided' where run_id = $1 and state = 'waiting'`, [runId])
}
