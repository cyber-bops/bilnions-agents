import type { Deps } from './env'

// Sends through Resend's HTTP API. Returns Resend's id.
export type Mail = { from: string; to: string; subject: string; text: string; html?: string; replyTo?: string; headers?: Record<string, string> }

// where the dashboard is served: emails load the Zome mark from there
export const appUrl = (env: { APP_URL?: string }) => (env.APP_URL || 'https://agents.usezome.com').replace(/\/$/, '')

export async function send(d: Deps, m: Mail): Promise<string> {
  if (!d.env.RESEND_API_KEY) throw new Error('Mail is not connected: RESEND_API_KEY is not set')
  const r = await d.fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${d.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo, headers: m.headers }),
  })
  const body = (await r.json().catch(() => ({}))) as { id?: string; message?: string }
  if (!r.ok || !body.id) throw new Error(`Resend refused the email (${r.status}): ${body.message ?? 'no reason given'}`)
  return body.id
}
