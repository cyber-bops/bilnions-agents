import type { Deps } from './env'
import { LAGOS_OFFSET_MIN } from './util'

// Meetings and appointments, kept by Tempo and by the person. Times are read
// and shown in Lagos time (UTC+1, no daylight saving) and stored as instants.

export const MEETING_STATUS = ['scheduled', 'done', 'cancelled', 'no_show'] as const

export type Meeting = {
  id: number; contact_id: number | null; business: string | null; email: string | null; title: string; starts_at: string; minutes: number
  location: string | null; notes: string; prep: string | null; status: string; source: string
  reminder_approval_id: number | null; followup_approval_id: number | null; created_at: string
}

// "2026-12-10 14:00" (or "2026-12-10T14:00") in Lagos time -> the instant; null if not a real time
export function parseLagos(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim())
  if (!m) return null
  const [y, mo, d, h, mi] = m.slice(1).map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
  const t = Date.UTC(y, mo - 1, d, h, mi) - LAGOS_OFFSET_MIN * 60_000
  const back = new Date(t + LAGOS_OFFSET_MIN * 60_000)
  if (back.getUTCDate() !== d) return null // 31 November and the like
  return new Date(t)
}

// the instant -> "Wed 10 Dec, 14:00" in Lagos
export function fmtLagos(at: Date | string): string {
  const t = new Date(new Date(at).getTime() + LAGOS_OFFSET_MIN * 60_000)
  const day = t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  return `${day}, ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`
}

// midnight in Lagos, `days` from today
export function lagosMidnight(now: Date, days = 0): Date {
  const t = new Date(now.getTime() + LAGOS_OFFSET_MIN * 60_000)
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + days) - LAGOS_OFFSET_MIN * 60_000)
}

export const MEETING_COLS = `m.id, m.contact_id, c.business, c.email, m.title, m.starts_at, m.minutes, m.location, m.notes, m.prep, m.status, m.source,
  m.reminder_approval_id, m.followup_approval_id, m.created_at`

export async function meetingsBetween(d: Deps, ws: string, from: Date | null, to: Date | null, limit = 200): Promise<Meeting[]> {
  return d.sql<Meeting>(
    `select ${MEETING_COLS} from meetings m left join contacts c on c.id = m.contact_id
      where m.workspace_id = $1 and ($2::timestamptz is null or m.starts_at >= $2) and ($3::timestamptz is null or m.starts_at < $3)
      order by m.starts_at limit $4`, [ws, from, to, limit])
}

// one line per meeting, for an agent or a briefing
export const meetingLine = (m: Meeting) =>
  `#${m.id} ${fmtLagos(m.starts_at)} (${m.minutes} min) · ${m.title}${m.business ? ` with ${m.business}` : ''}${m.location ? ` · ${m.location}` : ''}${m.status !== 'scheduled' ? ` · ${m.status.replace('_', ' ')}` : ''}${m.prep ? ' · prep written' : ''}${m.reminder_approval_id ? ' · reminder drafted' : ''}${m.followup_approval_id ? ' · follow-up drafted' : ''}`
