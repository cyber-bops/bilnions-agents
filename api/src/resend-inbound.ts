import type { Deps } from './env'
import { file, threadId, type Inbound } from './inbound'
import { send } from './mailer'

// Replies through Resend: Resend receives mail for REPLY_DOMAIN and posts an
// `email.received` event here. The event is signed (Svix); anything unsigned,
// mis-signed or older than five minutes is refused. The body is then fetched
// from Resend, filed against its thread, and a copy is sent to FORWARD_TO.

const TOLERANCE_SEC = 300

function b64(bytes: ArrayBuffer): string {
  let s = ''
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
  return btoa(s)
}
function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

export async function verifySvix(secret: string, headers: { id?: string | null; timestamp?: string | null; signature?: string | null }, body: string, now: Date): Promise<boolean> {
  const { id, timestamp, signature } = headers
  if (!id || !timestamp || !signature || !secret) return false
  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || Math.abs(now.getTime() / 1000 - ts) > TOLERANCE_SEC) return false
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('raw', fromB64(secret.replace(/^whsec_/, '')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  } catch { return false }
  const expected = b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)))
  // the header can carry several signatures: "v1,abc v1,def"
  return signature.split(' ').some((part) => {
    const [ver, sig] = part.split(',')
    if (ver !== 'v1' || !sig || sig.length !== expected.length) return false
    let diff = 0
    for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i)
    return diff === 0
  })
}

type Event = { type?: string; data?: { email_id?: string; id?: string; from?: string; to?: string[] | string; subject?: string; text?: string } }

// "Name <a@b.c>" or "a@b.c" → "a@b.c"
const addr = (s: string) => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim()

export async function handleResendEvent(d: Deps, ws: string, raw: string): Promise<{ status: number; result?: Inbound | 'ignored' }> {
  let ev: Event
  try { ev = JSON.parse(raw) } catch { return { status: 400 } }
  if (ev.type !== 'email.received' || !ev.data) return { status: 200, result: 'ignored' }
  const data = ev.data
  const tos = (Array.isArray(data.to) ? data.to : [data.to ?? '']).map(addr)
  const to = tos.find((t) => threadId(t) !== null) ?? tos.find((t) => t.toLowerCase().endsWith('@' + d.env.REPLY_DOMAIN.toLowerCase()))
  if (!to) return { status: 200, result: 'ignored' }

  // the event carries the envelope; the text is fetched from Resend
  let text = data.text ?? ''
  let why = ''
  const id = data.email_id ?? data.id
  const key = d.env.RESEND_READ_KEY || d.env.RESEND_API_KEY
  if (!text && id && key) {
    const r = await d.fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${key}` } })
    const body = (await r.json().catch(() => ({}))) as { text?: string; html?: string; message?: string }
    if (r.ok) {
      text = body.text ?? (body.html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    } else {
      why = `Resend answered ${r.status}${body.message ? `: ${body.message}` : ''}`
      console.error('could not read reply', id, why)
    }
  } else if (!text) why = id ? 'no Resend key to read it with' : 'the event had no email id'
  const from = addr(data.from ?? '')
  const subject = data.subject ?? ''
  const result = await file(d, ws, { to, from, subject, text: text || `(The reply could not be read${why ? ` (${why})` : ''}. Open it in Resend.)` })

  // a copy to a person, always
  try {
    await send(d, { from: d.env.FROM_ADDRESS, to: d.env.FORWARD_TO, replyTo: from, subject: `Reply from ${from}: ${subject}`.slice(0, 200), text: text || '(no text)' })
  } catch { /* stored either way */ }
  return { status: 200, result }
}
