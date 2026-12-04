import type { Deps } from './env'
import { untrusted } from './tools'

// Zome's read-only window for its agents (Zome ADR-0072): businesses'
// onboarding, the ledger, and the daily checks against Kora and Bachs. Read
// only; the key is ZOME_API_KEY, and Zome keeps only its hash.

const naira = (kobo: number) => `₦${(Number(kobo || 0) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export async function zomeGet(d: Deps, path: string): Promise<any> {
  if (!d.env.ZOME_API_KEY) throw new Error('Zome is not connected (no ZOME_API_KEY).')
  const base = (d.env.ZOME_API_URL || 'https://api.myzome.app').replace(/\/$/, '')
  const r = await d.fetch(`${base}/v1/agents/${path}`, { headers: { authorization: `Bearer ${d.env.ZOME_API_KEY}`, accept: 'application/json' } })
  if (r.status === 401) throw new Error('Zome refused the key. Check ZOME_API_KEY against ZOME_AGENTS_KEY_SHA256 on Zome.')
  if (r.status === 404) throw new Error("Zome's agents window is off (ZOME_AGENTS_KEY_SHA256 is not set on Zome).")
  if (!r.ok) throw new Error(`Zome answered ${r.status}.`)
  return r.json()
}

// what each missing step means, in words a person would use
const STEP: Record<string, string> = {
  registration: 'business registration details', phone: 'owner phone number', identity: "owner's BVN or NIN", selfie: "owner's selfie",
}
const step = (s: string) => STEP[s] ?? (s.startsWith('document:') ? `${s.slice(9).replace(/_/g, ' ')} document` : s.replace(/_/g, ' '))

export async function businesses(d: Deps, status?: string): Promise<string> {
  const q = status ? `?status=${encodeURIComponent(status)}` : ''
  const { businesses: list } = await zomeGet(d, `businesses${q}`) as { businesses: any[] }
  if (!list.length) return status ? `No businesses are ${status.replace('_', ' ')}.` : 'No businesses yet.'
  return untrusted('zome', JSON.stringify(list.map((b) => ({
    name: b.name, kind: b.kind, status: b.status, days_waiting: b.days_waiting,
    still_to_do: (b.missing ?? []).map(step), sent_back: b.sent_back || undefined, to_redo: b.to_redo?.length ? b.to_redo.map(step) : undefined, zome_note: b.note || undefined,
  }))))
}

export async function money(d: Deps): Promise<string> {
  const m = await zomeGet(d, 'money')
  const totals = Object.fromEntries(Object.entries(m.ledger?.totals ?? {}).map(([k, v]) => [k.toLowerCase(), naira(v as number)]))
  const out: Record<string, unknown> = { ledger_totals: totals }
  if (m.kora) out.kora = { available: naira(m.kora.available_kobo), pending: naira(m.kora.pending_kobo), owed_to_businesses: naira(m.kora.merchants_owed_kobo), covers_businesses: m.kora.covers_merchants, covers_everything: m.kora.covers_all }
  if (m.kora_error) out.kora = m.kora_error
  if (m.bachs) out.bachs = { available: naira(m.bachs.available_kobo), pending: naira(m.bachs.pending_kobo), held: naira(m.bachs.held_kobo) }
  if (m.bachs_error) out.bachs = m.bachs_error
  return JSON.stringify(out)
}

export async function moneyChecks(d: Deps, days = 14): Promise<string> {
  const m = await zomeGet(d, `money-checks?days=${days}`)
  if (m.off) return 'The daily money checks are not running on this Zome server.'
  const runs = (m.runs ?? []).map((r: any) => ({ day: r.day, found: r.found, problem: r.problem || undefined, kora_available: naira(r.kora_available_kobo), kora_owed: naira(r.kora_owed_kobo), bachs_available: naira(r.bachs_available_kobo) }))
  const open = (m.items ?? []).filter((i: any) => !i.resolved_at)
  const items = open.slice(0, 40).map((i: any) => ({ day: i.day, kind: i.kind, transaction: i.transaction_id || undefined, amount: i.amount_kobo ? naira(i.amount_kobo) : undefined, detail: i.detail }))
  return untrusted('zome', JSON.stringify({ checks: runs, open_items: items, resolved_items: (m.items ?? []).length - open.length }))
}

export async function overview(d: Deps, days = 7): Promise<string> {
  const m = await zomeGet(d, `overview?days=${days}`)
  const pick = (k: string) => (m[k] === undefined ? undefined : m[k])
  return JSON.stringify({
    days: m.days, users: pick('users'), new_users: pick('new_users'), active_this_week: pick('active_week'),
    purse_holders: pick('purse_holders'), held_in_purses: naira(m.purse_held_kobo), top_ups: m.top_ups, top_up_value: naira(m.top_up_kobo),
    payments: m.payments, payment_value: naira(m.payment_kobo), payouts: m.payouts, payout_value: naira(m.payout_kobo), businesses_paid: m.merchants_paid,
    businesses_by_status: m.merchants, review_queue: m.review ? { waiting: m.review.waiting, approved: m.review.approved, sent_back: m.review.changes_requested, rejected: m.review.rejected } : undefined,
  })
}
