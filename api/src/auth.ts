import type { Deps } from './env'
import { sha256, randomToken, sixDigits, EMAIL_RE } from './util'
import { send } from './mailer'
import { recipients } from './briefing'

// Sign-in: a six-digit code to an allowed address, then a session cookie.
// Codes and session tokens are stored only as hashes.

export const COOKIE = 'za_session'
const CODE_MIN = 10
const MAX_TRIES = 5
export const SESSION_DAYS = 30

export type User = { id: number; email: string; name: string | null; workspace_id: string }

// Limits on asking for codes, the same for every address so they reveal
// nothing: one a minute and five an hour per address, twenty an hour per IP.
// With five wrong tries per code, that is at most 25 guesses an hour.
async function limited(d: Deps, email: string, ip: string | null): Promise<string | null> {
  const now = d.now().getTime()
  const [e] = await d.sql<{ minute: string; hour: string }>(
    `select count(*) filter (where at > $2) as minute, count(*) as hour from code_requests where email = $1 and at > $3`,
    [email, new Date(now - 60_000), new Date(now - 3_600_000)])
  if (Number(e.minute) >= 1) return 'A code was sent a moment ago. Wait a minute before asking again.'
  if (Number(e.hour) >= 5) return 'Too many codes asked for. Try again in an hour.'
  if (ip) {
    const [i] = await d.sql<{ n: string }>(`select count(*) n from code_requests where ip = $1 and at > $2`, [ip, new Date(now - 3_600_000)])
    if (Number(i.n) >= 20) return 'Too many codes asked for. Try again in an hour.'
  }
  await d.sql(`insert into code_requests (email, ip, at) values ($1, $2, $3)`, [email, ip, d.now()])
  await d.sql(`delete from code_requests where at < $1`, [new Date(now - 86_400_000)])
  return null
}

export async function requestCode(d: Deps, emailIn: string, ip: string | null = null): Promise<{ ok: boolean; error?: string }> {
  const email = emailIn.trim().toLowerCase()
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'Enter a valid email address.' }
  const wait = await limited(d, email, ip)
  if (wait) return { ok: false, error: wait }
  // the same answer either way, so the form does not reveal who may sign in
  if (!recipients(d).includes(email)) return { ok: true }
  const code = sixDigits()
  await d.sql(`insert into login_codes (email, code_hash, tries, expires_at) values ($1, $2, 0, $3)
               on conflict (email) do update set code_hash = excluded.code_hash, tries = 0, expires_at = excluded.expires_at`,
    [email, await sha256(`${email}:${code}`), new Date(d.now().getTime() + CODE_MIN * 60_000)])
  await send(d, { from: d.env.LOGIN_FROM, to: email, subject: `Your Bilnions code: ${code}`, text: `Your sign-in code is ${code}. It works for ${CODE_MIN} minutes.\n\nIf you did not ask for it, ignore this email.` })
  return { ok: true }
}

export async function verifyCode(d: Deps, emailIn: string, code: string): Promise<{ token: string } | { error: string }> {
  const email = emailIn.trim().toLowerCase()
  const bad = { error: 'That code is wrong or has expired.' }
  const [row] = await d.sql<{ code_hash: string; tries: number; expires_at: Date }>(`select code_hash, tries, expires_at from login_codes where email = $1`, [email])
  if (!row || new Date(row.expires_at) < d.now() || row.tries >= MAX_TRIES) return bad
  if (row.code_hash !== (await sha256(`${email}:${String(code).trim()}`))) {
    await d.sql(`update login_codes set tries = tries + 1 where email = $1`, [email])
    return bad
  }
  await d.sql(`delete from login_codes where email = $1`, [email])
  const [u] = await d.sql<{ id: number }>(`insert into users (workspace_id, email) values ($1, $2) on conflict (email) do update set email = excluded.email returning id`, [d.env.WORKSPACE, email])
  const token = randomToken()
  await d.sql(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)`, [await sha256(token), u.id, new Date(d.now().getTime() + SESSION_DAYS * 86_400_000)])
  return { token }
}

export async function userFor(d: Deps, token: string | undefined): Promise<User | null> {
  if (!token) return null
  const [u] = await d.sql<User>(
    `select u.id, u.email, u.name, u.workspace_id from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > $2`,
    [await sha256(token), d.now()])
  // someone removed from ALLOWED_EMAILS loses access at once
  if (!u || !recipients(d).includes(u.email.toLowerCase())) return null
  return { ...u, id: Number(u.id) }
}

export async function endSession(d: Deps, token: string | undefined) {
  if (token) await d.sql(`delete from sessions where token_hash = $1`, [await sha256(token)])
}
