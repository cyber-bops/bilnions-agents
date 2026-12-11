import type { Deps } from './env'
import { send, appUrl, MailError } from './mailer'
import { brandedHtml, footerLinks, footerText } from './brand'
import { recordEvent } from './events'

// What happens when the person decides on a draft. An approved email is
// recorded first and then sent, with a reply address that brings the answer
// back to this thread. An approved post is marked ready to publish by hand.
//
// Delivery is at-least-once, not exactly-once: Resend may accept a message
// before this Worker records the result. The idempotency key and the explicit
// `delivery_state` make an ambiguous send visible instead of retrying it
// blindly.

type Approval = { id: number; run_id: number | null; kind: string; type: string; status: string; payload: any; idempotency_key: string | null }

export type Decision = { ok: true; status: string } | { ok: false; error: string }

const HOLD = 'Not sent automatically: approve this one yourself.'
const AMBIGUOUS = 'The email provider did not answer clearly. It may have been sent; check the provider before retrying.'
// Emails carry no unsubscribe line or header (the owner's choice, 5 Dec 2026):
// a reply saying "stop" still puts the sender on the do-not-contact list.

export async function decide(d: Deps, ws: string, id: number, userId: number | null, approve: boolean): Promise<Decision> {
  // Claim it, so two clicks cannot send twice. The claim also allocates a
  // stable idempotency key and records the attempt count.
  const [a] = await d.sql<Approval>(
    `update approvals
        set status = 'sending', decided_by = $3, decided_at = $4, sending_since = $4,
            attempts = attempts + 1, last_attempt_at = $4,
            idempotency_key = coalesce(idempotency_key, 'approval:' || id),
            delivery_state = case when delivery_state is null or delivery_state = 'failed' then 'unknown' else delivery_state end
      where workspace_id = $1 and id = $2 and status = 'pending'
      returning id, run_id, kind, type, status, payload, idempotency_key`,
    [ws, id, userId, d.now()])
  if (!a) return { ok: false, error: 'This draft was already decided, or does not exist.' }

  let status = 'declined'
  let error: string | null = null
  let deliveryState: string | null = null
  let providerId: string | null = null
  if (approve && a.type === 'email') {
    const r = await sendEmail(d, ws, a, userId === null, a.idempotency_key)
    if (r.ok) {
      status = 'approved'; deliveryState = 'sent'; providerId = r.providerId
    } else if (r.error === HOLD) {
      status = 'pending'
    } else {
      status = 'failed'
      deliveryState = r.ambiguous ? 'ambiguous' : 'failed'
      error = r.error
    }
  } else if (approve) {
    status = 'approved'
  }

  await d.sql(
    `update approvals
        set status = $2, error = $3, delivery_state = $4, provider_message_id = coalesce($5, provider_message_id),
            sending_since = null${status === 'pending' ? ', decided_at = null, decided_by = null' : ''}
      where workspace_id = $6 and id = $1`,
    [a.id, status, error, deliveryState, providerId, ws])
  if (a.run_id) {
    await recordEvent(d, ws, Number(a.run_id), 'approval', { approval_id: a.id, status, delivery_state: deliveryState, error }, { attempt: null })
    await settleRun(d, ws, Number(a.run_id))
  }
  if (status === 'pending') return { ok: false, error: HOLD }
  return status === 'failed' ? { ok: false, error: error ?? 'Sending failed' } : { ok: true, status }
}

async function sendEmail(d: Deps, ws: string, a: Approval, auto: boolean, idempotencyKey: string | null): Promise<{ ok: true; providerId: string | null } | { ok: false; error: string; ambiguous?: boolean }> {
  const p = a.payload as { contact_id: number | null; to: string; cc?: string[]; bcc?: string[]; subject: string; body: string; internal?: boolean }
  const to = String(p.to).toLowerCase()
  const cc = (p.cc ?? []).map((x) => String(x).toLowerCase()).filter((x) => x !== to)
  const bcc = (p.bcc ?? []).map((x) => String(x).toLowerCase()).filter((x) => x !== to)
  // to the team's own address: no stop line, no contact to update
  if (p.internal) {
    const team = [d.env.FORWARD_TO, ...d.env.ALLOWED_EMAILS.split(',')].map((x) => (x ?? '').trim().toLowerCase()).filter(Boolean)
    if (!team.includes(to)) return { ok: false, error: `${to} is not the team's address, so this was not sent.` }
    try {
      const providerId = await send(d, { from: d.env.FROM_ADDRESS, to, subject: p.subject, text: p.body.trim(), html: brandedHtml({ subject: p.subject, body: p.body, appUrl: appUrl(d.env), links: footerLinks(d.env) }) }, idempotencyKey)
      return { ok: true, providerId }
    } catch (e) {
      return { ok: false, error: (e as Error).message, ambiguous: e instanceof MailError && e.ambiguous }
    }
  }
  // sent without a person looking: only a deterministically verified address,
  // still on the contact the draft was written for. A syntax or domain check
  // is not enough.
  if (auto) {
    // fail closed: unattended external sending is a deployment decision, not a database setting
    if (d.env.AUTO_SEND_ENABLED !== 'true') return { ok: false, error: HOLD }
    const [ct] = await d.sql<{ email: string | null; email_source: string | null; email_status: string | null }>(
      `select email, email_source, email_status from contacts where workspace_id = $1 and id = $2`, [ws, p.contact_id])
    if (!ct || !ct.email_source || ct.email_status !== 'verified' || (ct.email ?? '').toLowerCase() !== to) return { ok: false, error: HOLD }
  }
  const blocked = await d.sql<{ email: string }>(`select email from do_not_contact where workspace_id = $1 and email = any($2::text[])`, [ws, [to, ...cc, ...bcc]])
  if (blocked.length) return { ok: false, error: `${blocked[0].email} asked not to be contacted.` }

  const links = footerLinks(d.env)
  const body = `${p.body.trim()}\n\n${footerText(links)}`
  const dedupe = idempotencyKey ?? `approval:${a.id}`
  const [inserted] = await d.sql<{ id: number }>(
    `insert into messages (workspace_id, mailbox, direction, contact_id, from_addr, to_addr, subject, body, dedupe_key, delivery_state, cc, bcc)
     values ($1, 'outreach', 'out', $2, $3, $4, $5, $6, $7, 'unknown', $8, $9)
     on conflict (workspace_id, dedupe_key) where dedupe_key is not null do nothing
     returning id`,
    [ws, p.contact_id, d.env.FROM_ADDRESS, to, p.subject, p.body.trim(), dedupe, cc, bcc])
  let messageId: number
  if (inserted) messageId = Number(inserted.id)
  else {
    const [existing] = await d.sql<{ id: number; provider_id: string | null }>(
      `select id, provider_id from messages where workspace_id = $1 and dedupe_key = $2`, [ws, dedupe])
    if (!existing) return { ok: false, error: 'The outgoing message record could not be created.' }
    // already sent under this key: return success without sending again
    if (existing.provider_id) return { ok: true, providerId: existing.provider_id }
    messageId = Number(existing.id)
  }
  const replyTo = `replies+${messageId}@${d.env.REPLY_DOMAIN}`
  try {
    const providerId = await send(d, {
      from: d.env.FROM_ADDRESS, to, cc, bcc, subject: p.subject, text: body, replyTo,
      html: brandedHtml({ subject: p.subject, body: p.body, appUrl: appUrl(d.env), links }),
    }, idempotencyKey)
    await d.sql(`update messages set provider_id = $2, delivery_state = 'sent', provider_status = 'accepted' where workspace_id = $3 and id = $1`, [messageId, providerId, ws])
    await d.sql(`update contacts set stage = case when stage = 'Sourced' then 'Contacted' else stage end, last_touch_at = $3 where workspace_id = $1 and id = $2`, [ws, p.contact_id, d.now()])
    return { ok: true, providerId }
  } catch (e) {
    const ambiguous = e instanceof MailError && e.ambiguous
    if (ambiguous) {
      // The provider may have accepted it. Keep the record and say so; do not
      // delete the message and do not retry automatically.
      await d.sql(`update messages set delivery_state = 'ambiguous', provider_status = $2 where workspace_id = $3 and id = $1`, [messageId, (e as Error).message.slice(0, 300), ws])
      return { ok: false, error: AMBIGUOUS, ambiguous: true }
    }
    await d.sql(`delete from messages where workspace_id = $1 and id = $2`, [ws, messageId])
    return { ok: false, error: (e as Error).message }
  }
}

// A run waiting on approvals is done once none are left pending or sending.
async function settleRun(d: Deps, ws: string, runId: number) {
  const [left] = await d.sql<{ n: string }>(`select count(*) n from approvals where workspace_id = $1 and run_id = $2 and status in ('pending', 'sending')`, [ws, runId])
  if (Number(left.n) > 0) return
  const rows = await d.sql(`update runs set status = 'done', heartbeat_at = null where workspace_id = $1 and id = $2 and status = 'waiting' returning id`, [ws, runId])
  if (!rows.length) return
  await d.sql(`update steps set state = 'done', text = 'Approvals decided' where run_id = $1 and state = 'waiting'`, [runId])
  await recordEvent(d, ws, runId, 'status', { from: 'waiting', to: 'done', actor: 'approval' }, { attempt: null })
}

// A send that was claimed but never finished (the Worker died, or the provider
// did not answer) is marked ambiguous. It is not retried automatically: a
// person must check the provider first.
export async function recoverSending(d: Deps, ws: string): Promise<number> {
  const rows = await d.sql<{ id: number; run_id: number | null }>(
    `update approvals
        set status = 'failed', delivery_state = 'ambiguous', error = $3, sending_since = null
      where workspace_id = $1 and status = 'sending' and sending_since is not null and sending_since < $2
      returning id, run_id`,
    [ws, new Date(d.now().getTime() - 5 * 60_000), AMBIGUOUS])
  for (const r of rows) if (r.run_id) await settleRun(d, ws, Number(r.run_id))
  return rows.length
}
