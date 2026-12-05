import { useEffect, useMemo, useState } from 'react'
import { Bilnion, BILNIONS } from './Bilnion'
import { api, useApi, type Contact, type Meeting } from './api'
import { Icon } from './icons'
import { Md } from './Md'
import { Page, Empty, Loading } from './pages'
import { toast } from './ui'

// Meetings and appointments. Tempo adds the ones agreed by email, writes prep
// notes, and drafts reminders and follow-ups; the person can add and change
// them here. Everything is shown in Lagos time.

const TZ = 'Africa/Lagos'
const tempo = BILNIONS.find((b) => b.kind === 'clock')!
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }) // 2026-12-09
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const longDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' })
function dayLabel(key: string): string {
  const today = dayKey(new Date().toISOString())
  const tomorrow = dayKey(new Date(Date.now() + 86_400_000).toISOString())
  if (key === today) return 'Today'
  if (key === tomorrow) return 'Tomorrow'
  return new Date(`${key}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })
}
const STATUS: Record<Meeting['status'], string> = { scheduled: 'Scheduled', done: 'Done', cancelled: 'Cancelled', no_show: 'No-show' }
const LENGTHS = [15, 30, 45, 60, 90, 120]

export function Meetings() {
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming')
  const q = useApi<Meeting[]>(tab === 'upcoming' ? '/meetings' : '/meetings?past=1', 30_000)
  const [openId, setOpenId] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const now = Date.now()
  const list = useMemo(() => {
    const all = q.data ?? []
    return tab === 'upcoming'
      ? all.filter((m) => new Date(m.starts_at).getTime() + m.minutes * 60_000 >= now - 3600_000)
      : all.filter((m) => new Date(m.starts_at).getTime() < now).reverse()
  }, [q.data, tab, now])
  const groups = useMemo(() => {
    const g = new Map<string, Meeting[]>()
    for (const m of list) { const k = dayKey(m.starts_at); g.set(k, [...(g.get(k) ?? []), m]) }
    return [...g.entries()]
  }, [list])
  const open = list.find((m) => m.id === openId) ?? null
  const upcomingCount = tab === 'upcoming' ? list.filter((m) => m.status === 'scheduled').length : undefined

  return (
    <Page title="Meetings" count={upcomingCount}
      actions={<button className="btn primary" onClick={() => { setOpenId(null); setAdding(true) }}><Icon name="plus" />Add meeting</button>}>
      <div className="filters">
        {(['upcoming', 'past'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={`chip-f${tab === t ? ' on' : ''}`} onClick={() => { setTab(t); setOpenId(null) }}>{t === 'upcoming' ? 'Upcoming' : 'Past'}</button>)}
      </div>
      {!q.data ? <Loading error={q.error} /> : !list.length ? (
        <Empty icon="calendar" title={tab === 'upcoming' ? 'No meetings coming up' : 'No past meetings'}
          text={tab === 'upcoming' ? 'Add one here, or Tempo adds it when a clinic agrees a time by email. Tempo then writes prep notes and drafts a reminder the day before.' : 'Meetings that have happened show up here, with how they went.'}
          action={tab === 'upcoming' ? <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" />Add meeting</button> : undefined} />
      ) : (
        <div className="agenda">
          {groups.map(([key, ms]) => (
            <section key={key} className="agenda-day">
              <h2 className="group-name">{dayLabel(key)}</h2>
              <ul className="agenda-list">
                {ms.map((m) => (
                  <li key={m.id}>
                    <button className={`meeting-row s-${m.status}${openId === m.id ? ' on' : ''}`} onClick={() => { setAdding(false); setOpenId(m.id) }}>
                      <span className="m-time"><b>{time(m.starts_at)}</b><span className="mute small">{m.minutes} min</span></span>
                      <span className="m-main">
                        <b>{m.title}</b>
                        <span className="mute small">{[m.business, m.location].filter(Boolean).join(' · ') || 'No place set'}</span>
                      </span>
                      <span className="m-tags">
                        {m.status !== 'scheduled' && <span className={`tag ${m.status === 'done' ? 'approved' : 'off'}`}>{STATUS[m.status]}</span>}
                        {m.status === 'scheduled' && m.prep && <span className="tag soft"><Icon name="file" />Prep ready</span>}
                        {m.status === 'scheduled' && m.reminder_approval_id && <span className="tag soft"><Icon name="mail" />Reminder</span>}
                        {m.source.startsWith('agent:') && <Bilnion agent={tempo} size={18} mood="calm" look={{ x: 0, y: 0 }} />}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {open && !adding && <MeetingPanel m={open} onClose={() => setOpenId(null)} onChange={() => q.reload()} />}
      {adding && <MeetingForm onClose={() => setAdding(false)} onSaved={(m) => { setAdding(false); q.reload(); setOpenId(m.id) }} />}
    </Page>
  )
}

function MeetingPanel({ m, onClose, onChange }: { m: Meeting; onClose: () => void; onChange: () => void }) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setEditing(false) }, [m.id])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (editing) setEditing(false); else onClose() } }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, editing])
  const set = async (body: Partial<Meeting>, msg: string) => {
    setBusy(true)
    try { await api(`/meetings/${m.id}`, { method: 'PATCH', body }); toast(msg); onChange() } catch (e) { toast((e as Error).message, 'err') }
    setBusy(false)
  }
  const remove = async () => {
    if (!confirm(`Delete "${m.title}"?`)) return
    try { await api(`/meetings/${m.id}`, { method: 'DELETE' }); toast('Deleted'); onClose(); onChange() } catch (e) { toast((e as Error).message, 'err') }
  }
  // hand the job to Tempo, then open the conversation
  const ask = async (text: string) => {
    try { const r = await api<{ id: number }>('/agents/clock/runs', { body: { ask: text } }); location.hash = `#/agent/tempo/${r.id}` } catch (e) { toast((e as Error).message, 'err') }
  }
  const past = new Date(m.starts_at).getTime() < Date.now()
  if (editing) return <MeetingForm m={m} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChange() }} />
  return (
    <aside className="sheet" role="dialog" aria-label={m.title}>
      <header className="sheet-head">
        <span className="mute small">Meeting</span><span className="grow" />
        <button className="btn ghost icon" onClick={() => setEditing(true)} aria-label="Edit"><Icon name="edit" /></button>
        <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
      </header>
      <div className="sheet-body">
        <div>
          <h2 className="m-title">{m.title}</h2>
          <p className="m-when"><Icon name="calendar" />{longDay(m.starts_at)}, {time(m.starts_at)} · {m.minutes} min</p>
          {m.status !== 'scheduled' && <span className={`tag ${m.status === 'done' ? 'approved' : 'off'}`}>{STATUS[m.status]}</span>}
        </div>

        <div className="sheet-actions">
          {m.status === 'scheduled' && past && <>
            <button className="btn primary" disabled={busy} onClick={() => set({ status: 'done' }, 'Marked done')}><Icon name="check" />It happened</button>
            <button className="btn" disabled={busy} onClick={() => set({ status: 'no_show' }, 'Marked no-show')}>No-show</button>
          </>}
          {m.status === 'scheduled' && !past && <button className="btn" onClick={() => ask(`Write prep notes for meeting #${m.id} (${m.title}${m.business ? ` with ${m.business}` : ''}).`)}><Bilnion agent={tempo} size={16} mood="happy" look={{ x: 0, y: 0 }} />{m.prep ? 'Refresh prep' : 'Ask Tempo to prep'}</button>}
          {m.status === 'done' && m.email && !m.followup_approval_id && <button className="btn" onClick={() => ask(`Draft a follow-up for meeting #${m.id} (${m.title} with ${m.business}).`)}><Icon name="mail" />Draft follow-up</button>}
          {m.status === 'scheduled' && <button className="btn ghost" disabled={busy} onClick={() => set({ status: 'cancelled' }, 'Cancelled')}>Cancel meeting</button>}
          {m.status !== 'scheduled' && <button className="btn ghost" disabled={busy} onClick={() => set({ status: 'scheduled' }, 'Back on the list')}>Undo</button>}
        </div>

        {m.prep && (
          <section className="sheet-card prep">
            <span className="prep-head"><Bilnion agent={tempo} size={18} mood="calm" look={{ x: 0, y: 0 }} /><b>Prep notes</b><span className="mute small">from Tempo</span></span>
            <Md text={m.prep.replace(/\n+/g, "\n\n")} />
          </section>
        )}

        <dl className="kv">
          <dt>With</dt><dd>{m.business ? <a href="#/contacts">{m.business}</a> : <span className="mute">No contact</span>}</dd>
          <dt>Where</dt><dd>{m.location ? (/^https?:\/\//.test(m.location) ? <a href={m.location} target="_blank" rel="noreferrer">{m.location.replace(/^https?:\/\//, '')}</a> : m.location) : <span className="mute">Not set</span>}</dd>
          <dt>Reminder</dt><dd>{m.reminder_approval_id ? <a href="#/inbox">Drafted, in Inbox</a> : <span className="mute">{past ? '—' : 'Tempo drafts one the day before'}</span>}</dd>
          {(m.status === 'done' || m.followup_approval_id) && <><dt>Follow-up</dt><dd>{m.followup_approval_id ? <a href="#/inbox">Drafted, in Inbox</a> : <span className="mute">Not yet</span>}</dd></>}
          <dt>Added by</dt><dd>{m.source.startsWith('agent:') ? 'Tempo' : 'You'}</dd>
        </dl>
        {m.notes && <section><p className="sheet-label">Notes</p><p className="m-notes">{m.notes}</p></section>}
        <button className="btn ghost danger-text" onClick={remove}>Delete meeting</button>
      </div>
    </aside>
  )
}

// "2026-12-09T13:00:00Z" -> date and time inputs in Lagos time
const toInputs = (iso?: string) => {
  if (!iso) return { date: '', time: '10:00' }
  return { date: dayKey(iso), time: time(iso) }
}

function MeetingForm({ m, onClose, onSaved }: { m?: Meeting; onClose: () => void; onSaved: (m: Meeting) => void }) {
  const contacts = useApi<Contact[]>('/contacts?limit=1000').data ?? []
  const start = toInputs(m?.starts_at)
  const [f, setF] = useState({ title: m?.title ?? '', contact_id: m?.contact_id ? String(m.contact_id) : '', date: start.date, time: start.time, minutes: String(m?.minutes ?? 30), location: m?.location ?? '', notes: m?.notes ?? '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true)
    const body = { title: f.title, contact_id: f.contact_id ? Number(f.contact_id) : null, starts_at: f.date && f.time ? `${f.date} ${f.time}` : '', minutes: Number(f.minutes), location: f.location, notes: f.notes }
    try {
      const saved = await api<Meeting>(m ? `/meetings/${m.id}` : '/meetings', { method: m ? 'PATCH' : 'POST', body })
      toast(m ? 'Saved' : 'Meeting added'); onSaved(saved)
    } catch (x) { setErr((x as Error).message) }
    setBusy(false)
  }
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value })
  return (
    <aside className="sheet" role="dialog" aria-label={m ? 'Edit meeting' : 'Add a meeting'}>
      <header className="sheet-head">
        <b className="sheet-head-title">{m ? 'Edit meeting' : 'Add a meeting'}</b><span className="grow" />
        <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
      </header>
      <form className="sheet-body meeting-form" onSubmit={save}>
        <label className="field"><span>Title</span><input autoFocus required value={f.title} onChange={up('title')} placeholder="Intro call" /></label>
        <label className="field"><span>With</span>
          <select value={f.contact_id} onChange={up('contact_id')}>
            <option value="">No contact</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.business}</option>)}
          </select>
        </label>
        <div className="field-row">
          <label className="field"><span>Date</span><input type="date" required value={f.date} onChange={up('date')} /></label>
          <label className="field"><span>Time (Lagos)</span><input type="time" required value={f.time} onChange={up('time')} /></label>
          <label className="field"><span>Length</span>
            <select value={f.minutes} onChange={up('minutes')}>{LENGTHS.map((n) => <option key={n} value={n}>{n < 60 ? `${n} min` : `${n / 60} h`}</option>)}</select>
          </label>
        </div>
        <label className="field"><span>Where</span><input value={f.location} onChange={up('location')} placeholder="Address, or a call link" /></label>
        <label className="field"><span>Notes</span><textarea rows={3} value={f.notes} onChange={up('notes')} placeholder="What it is about" /></label>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row-actions">
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : m ? 'Save' : 'Add meeting'}</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
        {!m && <p className="note">Tempo writes prep notes and drafts a reminder the day before for meetings with a contact who has an email address.</p>}
      </form>
    </aside>
  )
}
