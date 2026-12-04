import PostalMime from 'postal-mime'
import type { Deps } from './env'

// A reply to an outreach email arrives at replies+<message id>@REPLY_DOMAIN.
// It is stored against the thread, the contact moves to Replied, and a "stop"
// puts the sender on the do-not-contact list for good.

const STOP_RE = /^\s*(stop|unsubscribe|remove me|please remove me|take me off)\b/i

export type Inbound = { kind: 'reply' | 'stop' | 'unknown'; messageId?: number }

export function threadId(to: string): number | null {
  const m = /^replies\+(\d+)@/i.exec(to.trim())
  return m ? Number(m[1]) : null
}

// the reply itself, without the quoted email under it
export function freshText(text: string): string {
  const out: string[] = []
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^On .+wrote:\s*$/.test(line) || /^-{2,}\s*Original Message/i.test(line) || /^From: /.test(line)) break
    if (line.startsWith('>')) continue
    out.push(line)
  }
  return out.join('\n').trim()
}

export async function receive(d: Deps, ws: string, to: string, raw: ArrayBuffer | string): Promise<Inbound> {
  const mail = await PostalMime.parse(raw)
  return file(d, ws, { to, from: mail.from?.address ?? '', subject: mail.subject ?? '', text: mail.text ?? '' })
}

// File one reply, however it arrived (Cloudflare Email Routing or Resend).
export async function file(d: Deps, ws: string, mail: { to: string; from: string; subject: string; text: string }): Promise<Inbound> {
  const to = mail.to
  const from = mail.from.toLowerCase()
  const subject = mail.subject || '(no subject)'
  const text = freshText(mail.text)
  const tid = threadId(to)
  const [orig] = tid
    ? await d.sql<{ id: number; contact_id: number | null }>(`select id, contact_id from messages where workspace_id = $1 and id = $2 and direction = 'out'`, [ws, tid])
    : []

  const [m] = await d.sql<{ id: number }>(
    `insert into messages (workspace_id, mailbox, direction, contact_id, reply_to_id, from_addr, to_addr, subject, body)
     values ($1, 'outreach', 'in', $2, $3, $4, $5, $6, $7) returning id`,
    [ws, orig?.contact_id ?? null, orig?.id ?? null, from, to, subject.slice(0, 300), text.slice(0, 20000) || '(empty)'])

  // "stop" in the subject (the unsubscribe link) or as the first words of the reply
  const stop = STOP_RE.test(text) || /^\s*(re:\s*)?stop\s*$/i.test(subject)
  if (stop && from) {
    await d.sql(`insert into do_not_contact (workspace_id, email, reason) values ($1, $2, 'Replied stop') on conflict do nothing`, [ws, from])
    await d.sql(`update approvals set status = 'declined', error = 'Asked not to be contacted' where workspace_id = $1 and status = 'pending' and type = 'email' and lower(payload->>'to') = $2`, [ws, from])
  }
  if (orig?.contact_id) {
    // a reply never undoes a sign-up; a stop always wins
    await d.sql(`update contacts set stage = case when stage = 'Signed up' and $3 = 'Replied' then stage else $3 end, last_touch_at = $4 where workspace_id = $1 and id = $2`,
      [ws, orig.contact_id, stop ? 'Not interested' : 'Replied', d.now()])
  }
  return { kind: stop ? 'stop' : orig ? 'reply' : 'unknown', messageId: m.id }
}
