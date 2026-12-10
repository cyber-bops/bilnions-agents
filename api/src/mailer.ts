import type { Deps } from './env'

// Sends through Resend's HTTP API. Returns Resend's id.
export type Mail = { from: string; to: string; cc?: string[]; bcc?: string[]; subject: string; text: string; html?: string; replyTo?: string; headers?: Record<string, string> }

// A send failure. `ambiguous` means the request may have reached the provider
// but no clear answer came back: the caller must not retry blindly.
export class MailError extends Error {
  constructor(message: string, public ambiguous = false) { super(message) }
}

// where the dashboard is served: emails load the Zome mark from there
export const appUrl = (env: { APP_URL?: string }) => (env.APP_URL || 'https://agents.usezome.com').replace(/\/$/, '')

export async function send(d: Deps, m: Mail, idempotencyKey?: string | null): Promise<string> {
  if (!d.env.RESEND_API_KEY) throw new MailError('Mail is not connected: RESEND_API_KEY is not set')
  const headers: Record<string, string> = { authorization: `Bearer ${d.env.RESEND_API_KEY}`, 'content-type': 'application/json', ...(m.headers ?? {}) }
  // Resend honours an Idempotency-Key for a repeated request. It is a provider
  // aid, not a guarantee: the database delivery state remains authoritative.
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  let r: Response
  try {
    r = await d.fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers,
      body: JSON.stringify({ from: m.from, to: [m.to], ...(m.cc?.length && { cc: m.cc }), ...(m.bcc?.length && { bcc: m.bcc }), subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo, headers: m.headers }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (e) {
    // no answer at all: the provider may still have accepted the message
    throw new MailError(`Resend did not answer: ${(e as Error).message}`, true)
  }
  const body = (await r.json().catch(() => ({}))) as { id?: string; message?: string }
  if (!r.ok || !body.id) throw new MailError(`Resend refused the email (${r.status}): ${body.message ?? 'no reason given'}`, false)
  return body.id
}
