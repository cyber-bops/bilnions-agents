import type { Deps } from './env'
import { lagos, LAGOS_OFFSET_MIN } from './util'
import { isDue } from './schedule'
import { send } from './mailer'
import { meetingsBetween, fmtLagos } from './meetings'

// Briefings are counted, not written by a model: what the agents did, what
// is waiting on you, and who replied. Daily on weekdays at 07:30 (the
// previous day); weekly on Mondays at 08:00 (the previous seven days).

export const BRIEFINGS = { daily: 'Weekdays at 07:30', weekly: 'Mondays at 08:00' } as const
type Kind = keyof typeof BRIEFINGS

// Start of today in Lagos, as a UTC instant.
function lagosMidnight(now: Date): Date {
  const l = lagos(now)
  return new Date(Date.parse(`${l.date}T00:00:00Z`) - LAGOS_OFFSET_MIN * 60_000)
}

export async function writeBriefing(d: Deps, ws: string, kind: Kind): Promise<string> {
  const end = lagosMidnight(d.now())
  const start = new Date(end.getTime() - (kind === 'daily' ? 1 : 7) * 86_400_000)
  const p = [ws, start, end]
  const one = async (q: string, params = p) => Number((await d.sql<{ n: string }>(q, params))[0].n)

  const runs = await d.sql<{ name: string; done: string; failed: string; total: string }>(
    `select a.name, count(r.id) total, count(r.id) filter (where r.status in ('done', 'waiting')) done, count(r.id) filter (where r.status = 'failed') failed
       from agents a left join runs r on r.workspace_id = a.workspace_id and r.kind = a.kind and r.started_at >= $2 and r.started_at < $3
      where a.workspace_id = $1 group by a.name, a.kind order by a.kind`, p)
  const sent = await one(`select count(*) n from messages where workspace_id = $1 and direction = 'out' and created_at >= $2 and created_at < $3`)
  const replies = await d.sql<{ from_addr: string; business: string | null; subject: string }>(
    `select m.from_addr, c.business, m.subject from messages m left join contacts c on c.id = m.contact_id
      where m.workspace_id = $1 and m.direction = 'in' and m.created_at >= $2 and m.created_at < $3 order by m.created_at`, p)
  const added = await one(`select count(*) n from contacts where workspace_id = $1 and created_at >= $2 and created_at < $3`)
  const stops = await one(`select count(*) n from do_not_contact where workspace_id = $1 and created_at >= $2 and created_at < $3`)
  const pending = await one(`select count(*) n from approvals where workspace_id = $1 and status = 'pending'`, [ws])
  const failedSends = await one(`select count(*) n from approvals where workspace_id = $1 and status = 'failed' and decided_at >= $2 and decided_at < $3`)

  const period = kind === 'daily' ? `Yesterday (${lagos(start).date})` : `The week of ${lagos(start).date} to ${lagos(new Date(end.getTime() - 1)).date}`
  const lines = [period, '']
  lines.push('Agents')
  for (const r of runs) {
    const t = Number(r.total)
    lines.push(`- ${r.name}: ${t === 0 ? 'no runs' : `${t} ${t === 1 ? 'run' : 'runs'}${Number(r.failed) ? `, ${r.failed} failed` : ''}`}`)
  }
  lines.push('', 'Outreach')
  lines.push(`- ${sent} ${sent === 1 ? 'email' : 'emails'} sent, ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}, ${added} new ${added === 1 ? 'contact' : 'contacts'}`)
  if (stops) lines.push(`- ${stops} asked not to be contacted again`)
  for (const r of replies.slice(0, 10)) lines.push(`- Reply from ${r.business ?? r.from_addr}: ${r.subject}`)
  // the agenda: today and tomorrow (Tempo's morning list)
  if (kind === 'daily') {
    const agenda = await meetingsBetween(d, ws, end, new Date(end.getTime() + 2 * 86_400_000), 30)
    const live = agenda.filter((m) => m.status === 'scheduled')
    lines.push('', 'Meetings today and tomorrow')
    if (!live.length) lines.push('- None')
    for (const m of live) lines.push(`- ${fmtLagos(m.starts_at)}: ${m.title}${m.business ? ` with ${m.business}` : ''}${m.location ? `, ${m.location}` : ''}${m.prep ? ' (prep notes ready)' : ''}`)
  }
  lines.push('', 'Waiting on you')
  lines.push(pending ? `- ${pending} ${pending === 1 ? 'draft needs' : 'drafts need'} your approval` : '- Nothing')
  if (failedSends) lines.push(`- ${failedSends} approved ${failedSends === 1 ? 'email' : 'emails'} failed to send`)
  return lines.join('\n')
}

// Store and email any briefing that is due. Returns the kinds sent.
export async function runDueBriefings(d: Deps, ws: string): Promise<Kind[]> {
  const now = d.now()
  const today = lagos(now).date
  const out: Kind[] = []
  for (const kind of Object.keys(BRIEFINGS) as Kind[]) {
    if (!isDue(BRIEFINGS[kind], now, null)) continue
    const body = await writeBriefing(d, ws, kind)
    const ins = await d.sql(`insert into briefings (workspace_id, type, for_day, body) values ($1, $2, $3, $4) on conflict do nothing returning id`, [ws, kind, today, body])
    if (!ins.length) continue // already written today
    out.push(kind)
    const subject = kind === 'daily' ? `Daily briefing, ${today}` : `Weekly briefing, ${today}`
    for (const to of recipients(d)) {
      try { await send(d, { from: d.env.LOGIN_FROM, to, subject, text: body }) } catch { /* stored either way; the dashboard shows it */ }
    }
  }
  return out
}

export function recipients(d: Deps): string[] {
  return d.env.ALLOWED_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
}
