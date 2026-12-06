import type { Deps } from './env'
import { EMAIL_RE } from './util'
import { safeFetch } from './safe-fetch'

// Deterministic contact normalisation and verification.
//
// The vocabulary is deliberately explicit. A value is never "verified" because
// a model found it, because a domain has an MX record, or because a website is
// online. `verified` means a deterministic mailbox or endpoint check confirmed
// it; where no such check is configured, the value stays at the lower level.

export const EMAIL_STATUS = ['unknown', 'found', 'syntax_valid', 'domain_verified', 'verified', 'bounced', 'invalid'] as const
export const PHONE_STATUS = ['unknown', 'found', 'syntax_valid', 'verified'] as const
export const WEBSITE_STATUS = ['unknown', 'found', 'reachable', 'verified'] as const

export type EmailStatus = (typeof EMAIL_STATUS)[number]
export type PhoneStatus = (typeof PHONE_STATUS)[number]
export type WebsiteStatus = (typeof WEBSITE_STATUS)[number]

export function normaliseName(name: string | null | undefined): string | null {
  const s = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
  return s || null
}

export function normaliseEmail(email: string | null | undefined): string | null {
  const s = String(email ?? '').trim().toLowerCase()
  return s && EMAIL_RE.test(s) ? s : null
}

export function normaliseDomain(value: string | null | undefined): string | null {
  let s = String(value ?? '').trim().toLowerCase()
  if (!s) return null
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '')
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : null
}

// Hosts and mailbox providers that many unrelated businesses share. A match on
// one of these says nothing about two records being the same business, so they
// must never be used as a deduplication key.
const SHARED_HOSTS = new Set([
  'facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com', 'youtube.com', 'youtu.be',
  'linktr.ee', 'wa.me', 'whatsapp.com', 'google.com', 'goo.gl', 'business.site', 'sites.google.com', 'wixsite.com', 'wix.com',
  'blogspot.com', 'wordpress.com', 'weebly.com', 'godaddysites.com', 'squarespace.com', 'carrd.co', 'yellowpages.com.ng',
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com',
])
export function isSharedHost(domain: string | null | undefined): boolean {
  const d = String(domain ?? '').toLowerCase()
  if (!d) return false
  for (const h of SHARED_HOSTS) if (d === h || d.endsWith(`.${h}`)) return true
  return false
}
// A domain that identifies one business, or null.
export function businessDomain(value: string | null | undefined): string | null {
  const d = normaliseDomain(value)
  return d && !isSharedHost(d) ? d : null
}

// Nigerian numbers are the common case; keep an international number's digits
// rather than guessing a country code when it is not Nigerian.
export function normalisePhone(phone: string | null | undefined): string | null {
  const raw = String(phone ?? '').trim()
  if (!raw) return null
  let d = raw.replace(/[^\d+]/g, '')
  if (d.startsWith('+234')) d = `0${d.slice(4)}`
  else if (d.startsWith('234') && d.length >= 13) d = `0${d.slice(3)}`
  else if (d.startsWith('+')) return `+${d.replace(/\D/g, '')}`
  d = d.replace(/\D/g, '')
  return d.length >= 7 ? d : null
}

export function phoneSyntax(phone: string | null | undefined): boolean {
  const n = normalisePhone(phone)
  if (!n) return false
  if (n.startsWith('+')) return n.length >= 10 && n.length <= 16
  return /^0\d{9,10}$/.test(n)
}

export function emailSyntax(email: string | null | undefined): boolean {
  return !!normaliseEmail(email)
}

// DNS over HTTPS, so the Worker does not need a TCP resolver. Returns null when
// the check itself could not run, which is different from "no MX record".
export async function domainHasMx(d: Deps, domain: string | null): Promise<boolean | null> {
  if (!domain) return null
  try {
    const r = await d.fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5_000),
    })
    if (!r.ok) return null
    const body = (await r.json().catch(() => ({}))) as { Answer?: { type?: number }[] }
    if (!Array.isArray(body.Answer)) return null
    return body.Answer.some((a) => a.type === 15)
  } catch {
    return null
  }
}

export async function websiteReachable(d: Deps, website: string | null): Promise<boolean | null> {
  if (!website) return null
  const s = website.trim()
  // the address came from a model or a listing: the safe fetcher refuses private
  // networks, bounds redirects and size, and never follows a redirect blindly
  const r = await safeFetch(d, /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`, { timeoutMs: 8_000, maxBytes: 4_096, accept: [''] })
  if (r.ok) return true
  // a refused address is not "down": the check did not run
  if (r.code === 'http_error') return (r.status ?? 500) < 500
  if (r.code === 'network' || r.code === 'timeout' || r.code === 'too_many_redirects') return false
  return null
}

// What can be established without a mailbox provider. This is intentionally
// conservative: a domain check is not a mailbox check.
export async function emailVerification(d: Deps, email: string | null): Promise<{ status: EmailStatus; domain: string | null; checked: boolean }> {
  const normalised = normaliseEmail(email)
  if (!normalised) return { status: email ? 'invalid' : 'unknown', domain: null, checked: false }
  const domain = normalised.split('@')[1] ?? null
  const mx = await domainHasMx(d, domain)
  if (mx === true) return { status: 'domain_verified', domain, checked: true }
  return { status: 'syntax_valid', domain, checked: mx === false }
}

// A verified mailbox requires a provider that can confirm the mailbox. No such
// provider is configured, so this returns false and leaves the status alone.
// Keeping the function explicit prevents a future change from silently
// promoting a domain check to a mailbox verification.
export function mailboxVerificationConfigured(d: Deps): boolean {
  return !!d.env.EMAIL_VERIFY_API_KEY
}
