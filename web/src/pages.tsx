import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Bilnion, BILNIONS, type Kind } from './Bilnion'
import { CONFIG } from './config'
import { Icon } from './icons'
import { Dot } from './AgentScreen'
import { Usage } from './Usage'
import { ApprovalItem } from './Approval'
import { QuestionCard } from './Question'
import { toast } from './ui'
import { api, runTitle, useApi, dismissRun, useHome, refreshHome, ago, took, type AgentRow, type Approval, type RunRow, type Contact, type Message, type SkillRow, type ConnectorRow, type Memory, type Goal, type Question, type Meeting } from './api'

// Every page but an agent's workspace, each reading the API. Nothing here is
// made up: until something happens, a page says so.

const agent = (k: Kind) => BILNIONS.find((b) => b.kind === k)!
const slug = (k: Kind) => agent(k).name.toLowerCase()

// A page: a large title, its actions, optional tabs, then the content. A page
// shown inside another page's tab gives up its own title and keeps its actions.
const Nested = createContext(false)
export function Page({ title, count, actions, tabs, tab, base, children }: { title: string; desc?: string; count?: number; actions?: React.ReactNode; tabs?: [string, string][]; tab?: string; base?: string; children: React.ReactNode }) {
  const nested = useContext(Nested)
  if (nested) return <>{actions && <div className="sub-actions">{actions}</div>}{children}</>
  const cur = tab ?? tabs?.[0][0]
  return (
    <div className="page">
      <div className="page-in">
        <header className="page-head">
          <h1>{title}{count !== undefined && count > 0 && <span className="pcount">{count}</span>}</h1>
          {actions && <div className="page-actions">{actions}</div>}
        </header>
        {tabs && (
          <nav className="ptabs" aria-label={title}>
            {tabs.map(([id, label]) => <a key={id} href={`#/${base}/${id}`} className={id === cur ? 'on' : ''} aria-current={id === cur ? 'page' : undefined}>{label}</a>)}
          </nav>
        )}
        <div className="page-body"><Nested.Provider value={!!tabs}>{children}</Nested.Provider></div>
      </div>
    </div>
  )
}

export function Activity({ tab = 'runs' }: { tab?: string }) {
  return (
    <Page title="Activity" base="activity" tab={tab} tabs={[['runs', 'Runs'], ['schedules', 'Schedules'], ['briefings', 'Briefings']]}>
      {tab === 'schedules' ? <Schedules /> : tab === 'briefings' ? <Briefings /> : <Runs />}
    </Page>
  )
}

export function Empty({ icon, title, text, action }: { icon: string; title: string; text: string; action?: React.ReactNode }) {
  return (
    <div className="blank">
      <span className="blank-ic"><Icon name={icon} /></span>
      <p className="blank-title">{title}</p>
      {text && <p className="blank-text">{text}</p>}
      {action}
    </div>
  )
}

export function Loading({ error }: { error?: string | null }) {
  return error ? <p className="err" role="alert">{error}</p> : (
    <div className="skel" aria-busy="true" aria-label="Loading">{[0, 1, 2, 3].map((i) => <div key={i} className="skel-row"><span className="skel-dot" /><span className="skel-line" style={{ width: `${62 - i * 9}%` }} /></div>)}</div>
  )
}


const STATUS: Record<string, string> = { running: 'Working', waiting: 'Waiting for you', done: 'Done', failed: 'Failed' }


const greeting = () => {
  const h = Number(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Africa/Lagos' }))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function Home() {
  const home = useHome()
  const drafts = useApi<Approval[]>('/approvals?status=pending', 20_000)
  const contacts = useApi<Contact[]>('/contacts?limit=1000')
  const meetings = useApi<Meeting[]>('/meetings')
  const s = home?.stats
  const failed = BILNIONS.filter((b) => (home?.attention[b.kind]?.failed ?? 0) > 0)
  const fig = (value: number | undefined, label: string, href: string) => <a className="fig" href={href}><b>{value ?? '–'}</b><span>{label}</span></a>
  const empty = drafts.data && !drafts.data.length && !failed.length
  const stages = STAGES.filter((st) => st !== 'Not interested').map((st) => ({ st, n: (contacts.data ?? []).filter((c) => c.stage === st).length }))
  const most = Math.max(1, ...stages.map((x) => x.n))
  const next = (meetings.data ?? []).filter((m) => m.status === 'scheduled' && new Date(m.starts_at).getTime() > Date.now() - 3600e3).sort((a, b) => a.starts_at.localeCompare(b.starts_at)).slice(0, 3)
  const when = (iso: string) => {
    const d = new Date(iso), today = new Date()
    const day = d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === new Date(today.getTime() + 86400e3).toDateString() ? 'Tomorrow' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' })
    return { day, time: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' }) }
  }
  return (
    <Page title={greeting()}>
      <div className="figs">
        {fig(s?.waiting, 'Waiting', '#/inbox')}
        {fig(s?.runsToday, 'Runs today', '#/activity')}
        {fig(s?.sentWeek, 'Sent this week', '#/mail')}
        {fig(s?.repliesWeek, 'Replies this week', '#/mail')}
      </div>

      <div className="home-cols">
        <div className="home-main">
          <section className="sec">
            <div className="block-head"><h2>Needs you</h2>{(drafts.data?.length ?? 0) > 5 && <a href="#/inbox" className="link">All {drafts.data!.length}<Icon name="arrow" /></a>}</div>
            {!drafts.data ? <Loading error={drafts.error} /> : empty ? (
              <div className="clear">
                <span className="clear-crew" aria-hidden="true">{BILNIONS.map((b) => <Bilnion key={b.kind} agent={b} size={30} mood="happy" look={{ x: 0, y: 0 }} />)}</span>
                <b>All clear</b>
                <span className="clear-go">
                  {(['dome', 'capsule', 'clock'] as Kind[]).map((k) => <a key={k} className="btn" href={`#/agent/${slug(k)}/new`}>Ask {agent(k).name}</a>)}
                </span>
              </div>
            ) : (
              <ul className="list inbox">
                {failed.map((b) => (
                  <li key={`f-${b.kind}`} className="failed-row">
                    <Bilnion agent={b} size={26} mood="sad" look={{ x: 0, y: 0 }} />
                    <div className="grow"><b>{home!.attention[b.kind].failed === 1 ? 'A run failed' : `${home!.attention[b.kind].failed} runs failed`}</b><span className="mute">{b.name}</span></div>
                    <a className="btn" href={`#/agent/${slug(b.kind)}${home!.attention[b.kind].failedRun ? `/${home!.attention[b.kind].failedRun}` : ''}`}>Open</a>
                    {home!.attention[b.kind].failedRun && <button className="btn ghost" onClick={() => dismissRun(home!.attention[b.kind].failedRun!).then(() => toast('Dismissed'), (e) => toast(e.message, 'err'))}>Dismiss</button>}
                  </li>
                ))}
                {drafts.data.slice(0, 5).map((a) => <ApprovalItem key={a.id} a={a} onDone={() => drafts.reload()} />)}
              </ul>
            )}
          </section>

          {home && home.recent.length > 0 && (
            <section className="sec">
              <div className="block-head"><h2>Recent</h2><a href="#/activity" className="link">All<Icon name="arrow" /></a></div>
              <ul className="recent">
                {home.recent.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <a className="plain" href={`#/agent/${slug(r.kind)}/${r.id}`}>
                      <Bilnion agent={agent(r.kind)} size={20} mood="calm" look={{ x: 0, y: 0 }} />
                      <span className="who">{agent(r.kind).name}</span>
                      <span className="ell grow">{runTitle(r)}</span>
                      <i className={`sdot ${r.status}`} title={STATUS[r.status]} />
                      <span className="mute small when">{ago(r.started_at)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="home-side">
          <section className="sec">
            <div className="block-head"><h2>Pipeline</h2><a href="#/contacts" className="link">{contacts.data?.length ?? ''}<Icon name="arrow" /></a></div>
            <ul className="funnel">
              {stages.map(({ st, n }) => (
                <li key={st}><span>{st}</span><i>{n > 0 && <b style={{ width: `${(n / most) * 100}%` }} />}</i><em>{n}</em></li>
              ))}
            </ul>
          </section>
          <section className="sec">
            <div className="block-head"><h2>Next meetings</h2><a href="#/meetings" className="link">All<Icon name="arrow" /></a></div>
            {next.length ? (
              <ul className="next-meet">
                {next.map((m) => { const w = when(m.starts_at); return (
                  <li key={m.id}><span className="nm-when"><b>{w.time}</b><span>{w.day}</span></span><span className="nm-what"><b className="ell">{m.title}</b><span className="ell">{m.business ?? m.location ?? ''}</span></span></li>
                ) })}
              </ul>
            ) : <p className="mute small">None booked</p>}
          </section>
          {home && home.goals.length > 0 && (
            <section className="sec">
              <div className="block-head"><h2>Goals</h2><a href="#/knowledge" className="link">Edit<Icon name="arrow" /></a></div>
              <div className="goal-stack">{home.goals.slice(0, 3).map((g) => <GoalBar key={g.id} g={g} />)}</div>
            </section>
          )}
        </aside>
      </div>
    </Page>
  )
}

export function Inbox() {
  const [tab, setTab] = useState<'pending' | 'approved' | 'declined' | 'failed'>('pending')
  const q = useApi<Approval[]>(`/approvals?status=${tab}`, tab === 'pending' ? 20_000 : undefined)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const all = async () => {
    if (!q.data?.length || !confirm(`Approve all ${q.data.length}? Emails are sent straight away.`)) return
    setBusy(true)
    try { const r = await api<{ approved: number; failed: number }>('/approvals/approve-all', { body: {} }); toast(`${r.approved} approved${r.failed ? `, ${r.failed} could not be sent` : ''}`, r.failed ? 'err' : 'ok') }
    catch (e) { setNote((e as Error).message) }
    setBusy(false); q.reload(); refreshHome()
  }
  return (
    <Page title="Inbox" count={tab === 'pending' ? q.data?.length : undefined}
      actions={tab === 'pending' && (q.data?.length ?? 0) > 1 ? <button className="btn" onClick={all} disabled={busy}><Icon name="check" />Approve all</button> : undefined}>
      <div className="seg">{(['pending', 'approved', 'declined', 'failed'] as const).map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{{ pending: 'Waiting', approved: 'Approved', declined: 'Declined', failed: 'Not sent' }[t]}</button>)}</div>
      {note && <p className="note" role="status">{note}</p>}
      {!q.data ? <Loading error={q.error} /> : q.data.length ? (
        <ul className="list inbox">{q.data.map((a) => <ApprovalItem key={`${tab}${a.id}`} a={a} />)}</ul>
      ) : <Empty icon="inbox" title={tab === 'pending' ? 'Nothing waiting for you' : 'Nothing here'} text={tab === 'pending' ? 'Drafts wait here for you.' : ''} />}
    </Page>
  )
}

// Initials on a soft colour picked from the name, so each sender is easy to spot.
const TINTS = [['#FFF1E9', '#C2410C'], ['#E9F8F0', '#08804A'], ['#EEF0FF', '#3B47D9'], ['#FFEDF8', '#B5267F'], ['#F3EFFF', '#6D3FD6'], ['#EAF6FB', '#0B6E99']]
function Avatar({ name }: { name: string }) {
  const n = [...name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7)
  const [bg, fg] = TINTS[n % TINTS.length]
  const ini = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
  return <span className="mavatar" style={{ background: bg, color: fg }} aria-hidden="true">{ini || '?'}</span>
}
const when = (iso: string) => {
  const d = new Date(iso), today = new Date()
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

// Writing an email yourself: a new one, or a reply in the open conversation.
function Composer({ to: to0 = '', subject: subject0 = '', replyTo, inline, onSent, onClose }: { to?: string; subject?: string; replyTo?: number; inline?: boolean; onSent: () => void; onClose?: () => void }) {
  const [to, setTo] = useState(to0)
  const [subject, setSubject] = useState(subject0)
  const [body, setBody] = useState('')
  const [cc, setCc] = useState('')
  const [bcc, setBcc] = useState('')
  const [copies, setCopies] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const sendIt = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try { await api('/messages', { body: { to, cc, bcc, subject, body, reply_to_id: replyTo ?? null } }); setBody(''); setCc(''); setBcc(''); toast(`Sent to ${to}`); onSent() }
    catch (x) { setErr((x as Error).message) }
    setBusy(false)
  }
  return (
    <form className={inline ? 'mreply' : 'mcompose'} onSubmit={sendIt} onKeyDown={(e) => { if (e.key === 'Escape' && onClose) onClose() }}>
      {!inline && <header><b>New email</b><button type="button" className="btn ghost x" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>}
      {!inline && <div className="mfield"><label htmlFor="mc-to">To</label><input id="mc-to" type="email" required autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@clinic.com" />{!copies && <button type="button" className="copies-btn" onClick={() => setCopies(true)}>Cc Bcc</button>}</div>}
      {copies && <label className="mfield"><span>Cc</span><input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Separate with commas" autoFocus /></label>}
      {copies && <label className="mfield"><span>Bcc</span><input value={bcc} onChange={(e) => setBcc(e.target.value)} /></label>}
      {!inline && <label className="mfield"><span>Subject</span><input required value={subject} onChange={(e) => setSubject(e.target.value)} /></label>}
      <textarea required autoFocus={inline ? false : undefined} value={body} onChange={(e) => setBody(e.target.value)} rows={inline ? 4 : 10}
        placeholder={inline ? `Reply to ${to0}…` : 'Write your email…'} aria-label="Email" />
      {err && <p className="err" role="alert">{err}</p>}
      <footer>
        {inline && !copies ? <button type="button" className="copies-btn" onClick={() => setCopies(true)}>Cc Bcc</button> : <span />}
        <button className="btn primary" disabled={busy || !body.trim()}>{busy ? 'Sending…' : 'Send'}<Icon name="up" /></button>
      </footer>
    </form>
  )
}

export function Mail() {
  const q = useApi<Message[]>('/messages?limit=300', 30_000)
  const settings = useApi<{ from_address: string; forward_to: string }>('/settings').data
  const [box, setBox] = useState<'in' | 'out'>('in')
  const [open, setOpen] = useState<number | null>(null)
  const [find, setFind] = useState('')
  const all = q.data ?? []
  const counts = { in: all.filter((m) => m.direction === 'in').length, out: all.filter((m) => m.direction === 'out').length }
  const f = find.trim().toLowerCase()
  const list = all.filter((m) => m.direction === box && (!f || [m.business, m.from_addr, m.to_addr, m.subject, m.body].some((x) => x?.toLowerCase().includes(f))))
  const sel = list.find((m) => m.id === open) ?? list[0] ?? null
  // the whole exchange with that contact (or that address), oldest first
  const other = (m: Message) => (m.direction === 'in' ? m.from_addr : m.to_addr).toLowerCase()
  const convo = sel ? all.filter((m) => (sel.contact_id ? m.contact_id === sel.contact_id : other(m) === other(sel))).sort((x, y) => x.created_at.localeCompare(y.created_at)) : []
  const nameOf = (m: Message) => m.business ?? other(m)
  const us = settings?.from_address.replace(/\s*<.*/, '') ?? 'Zome'
  const [composing, setComposing] = useState(false)

  return (
    <div className="mailx">
      <div className="mbar">
        <button className="btn primary" onClick={() => setComposing(true)}><Icon name="plus" />Compose</button>
        <div className="mtabs" role="tablist">
          {(['in', 'out'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={box === k} className={box === k ? 'on' : ''} onClick={() => { setBox(k); setOpen(null) }}>
              <Icon name={k === 'in' ? 'inbox' : 'mail'} />{k === 'in' ? 'Replies' : 'Sent'}{q.data && <span className="n">{counts[k]}</span>}
            </button>
          ))}
        </div>
        <label className="search"><Icon name="search" /><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search mail" aria-label="Search mail" /></label>
      </div>

      {composing && <Composer onClose={() => setComposing(false)} onSent={() => { setComposing(false); setBox('out'); q.reload() }} />}
      {!q.data ? <Loading error={q.error} /> : !list.length ? (
        <Empty icon={box === 'in' ? 'inbox' : 'mail'} title={f ? 'No matches' : box === 'in' ? 'No replies yet' : 'Nothing sent yet'}
          text={f ? 'Try another word.' : ''} />
      ) : (
        <div className="mpanes">
          <ul className="mlist2">
            {list.map((m) => (
              <li key={m.id}>
                <button className={sel?.id === m.id ? 'on' : ''} onClick={() => setOpen(m.id)}>
                  <Avatar name={nameOf(m)} />
                  <span className="mmeta">
                    <span className="mtop"><b className="ell">{nameOf(m)}</b><time>{when(m.created_at)}</time></span>
                    {m.business && <span className="maddr ell">{other(m)}</span>}
                    <span className="msubj ell">{m.subject}</span>
                    <span className="mprev">{m.body.replace(/\s+/g, ' ').slice(0, 140)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <article className="mread">
            {sel && (
              <>
                <h2>{sel.subject}</h2>
                {convo.map((m) => (
                  <section key={m.id} className={`mmsg${m.id === sel.id ? ' cur' : ''}`}>
                    <header>
                      {m.direction === 'in' ? <Avatar name={nameOf(m)} /> : <span className="mavatar us" aria-hidden="true"><svg viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="18" fill="#0A0A0B" /><rect x="21.5" y="22" width="7" height="16" rx="3.5" fill="#fff" /><rect x="35.5" y="22" width="7" height="16" rx="3.5" fill="#fff" /></svg></span>}
                      <span className="mfrom"><b>{m.direction === 'in' ? nameOf(m) : us}</b>{(m.direction === 'out' || m.business) && <span className="mute">{m.direction === 'in' ? m.from_addr : `to ${m.to_addr}${m.cc?.length ? ` · cc ${m.cc.join(', ')}` : ''}${m.bcc?.length ? ` · bcc ${m.bcc.join(', ')}` : ''}`}</span>}</span>
                      <time className="mute">{new Date(m.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
                    </header>
                    {m.subject !== sel.subject && <p className="msub2">{m.subject}</p>}
                    <pre className="body">{m.body}</pre>
                  </section>
                ))}
                <div className="mact">
                  <Composer key={sel.id} inline to={other(sel)} subject={sel.subject.startsWith('Re:') ? sel.subject : `Re: ${sel.subject}`} replyTo={sel.id} onSent={() => q.reload()} />
                  {sel.contact_id && <a className="btn ghost" href="#/contacts">Open contact</a>}
                </div>
              </>
            )}
          </article>
        </div>
      )}
    </div>
  )
}

function Briefings() {
  const q = useApi<{ id: number; type: 'daily' | 'weekly'; for_day: string; body: string }[]>('/briefings')
  const [open, setOpen] = useState<number | null>(null)
  const daily = q.data?.filter((b) => b.type === 'daily') ?? []
  const weekly = q.data?.filter((b) => b.type === 'weekly') ?? []
  const col = (list: typeof daily, title: string, when: string, empty: string) => (
    <section className="card"><header><h2>{title}</h2><span className="mute">{when}</span></header>
      {!q.data ? <Loading error={q.error} /> : list.length ? (
        <ul className="brief-list">
          {list.map((b, i) => {
            const on = open === b.id || (open === null && i === 0)
            return (
              <li key={b.id}><button className="brief-day" onClick={() => setOpen(on ? -1 : b.id)} aria-expanded={on}>{new Date(b.for_day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}<Icon name="caret" className={`caret${on ? '' : ' shut'}`} /></button>
                {on && <pre className="body">{b.body}</pre>}</li>
            )
          })}
        </ul>
      ) : <Empty icon={title.startsWith('Daily') ? 'sun' : 'file'} title="None yet" text={empty} />}
    </section>
  )
  return (
    <Page title="Briefings">
      <div className="split">
        {col(daily, 'Daily briefing', 'Weekdays · 07:30', 'The first one arrives on the next weekday at 07:30: runs, emails, replies and what needs you.')}
        {col(weekly, 'Weekly report', 'Mondays · 08:00', 'Each Monday at 08:00: the past seven days, agent by agent.')}
      </div>
    </Page>
  )
}

function Runs() {
  const [kind, setKind] = useState<Kind | ''>('')
  const q = useApi<RunRow[]>(`/runs?limit=100${kind ? `&kind=${kind}` : ''}`, 15_000)
  return (
    <Page title="Runs" count={q.data?.length}>
      <div className="filters">
        <button className={`chip-f${!kind ? ' on' : ''}`} onClick={() => setKind('')}>All</button>
        {BILNIONS.map((b) => <button key={b.kind} className={`chip-f${kind === b.kind ? ' on' : ''}`} onClick={() => setKind(b.kind)}>{b.name}</button>)}
      </div>
      <div className="table-card">
        {!q.data ? <Loading error={q.error} /> : q.data.length ? (
          <table className="table">
            <thead><tr><th>Agent</th><th>Task</th><th>Status</th><th>Started</th><th>Took</th><th className="r">Tokens</th></tr></thead>
            <tbody>
              {q.data.map((r) => (
                <tr key={r.id} className="link-row" onClick={() => { location.hash = `#/agent/${slug(r.kind)}/${r.id}` }}>
                  <td><span className="cell-agent"><Bilnion agent={agent(r.kind)} size={22} mood="calm" look={{ x: 0, y: 0 }} /><b>{agent(r.kind).name}</b></span></td>
                  <td className="task"><a className="plain ell" href={`#/agent/${slug(r.kind)}/${r.id}`}>{runTitle(r)}</a></td>
                  <td><span className={`tag ${r.status}`}>{STATUS[r.status]}</span></td>
                  <td className="mute">{ago(r.started_at)}</td>
                  <td className="num">{took(r.started_at, r.finished_at)}</td>
                  <td className="num r">{((r.tokens_in ?? 0) + (r.tokens_out ?? 0)).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty icon="runs" title="No runs yet" text="" />}
      </div>
    </Page>
  )
}

function Schedules() {
  const q = useApi<AgentRow[]>('/agents')
  const [err, setErr] = useState<string | null>(null)
  const patch = async (k: Kind, p: Partial<AgentRow>) => {
    setErr(null)
    try { await api(`/agents/${k}`, { method: 'PATCH', body: p }); q.reload() } catch (e) { setErr((e as Error).message) }
  }
  return (
    <Page title="Schedules">
      {err && <p className="err" role="alert">{err}</p>}
      <div className="table-card">
        {!q.data ? <Loading error={q.error} /> : (
          <table className="table">
            <thead><tr><th>Agent</th><th>Runs</th><th>On each run</th><th>Daily limit</th><th>Approvals</th><th className="r">On</th></tr></thead>
            <tbody>
              {q.data.map((r) => (
                <tr key={r.kind}>
                  <td><a className="cell-agent plain" href={`#/agent/${slug(r.kind)}`}><Bilnion agent={agent(r.kind)} size={22} mood="calm" look={{ x: 0, y: 0 }} /><b>{r.name}</b><span className="mute">{r.role}</span></a></td>
                  <td>{r.schedule}</td>
                  <td className="task mute"><span className="ell">{r.standing_task || (r.schedule === 'Only when I ask' ? '—' : 'Nothing set, so it will not run')}</span></td>
                  <td className="num">{r.daily_limit}</td>
                  <td>{r.approvals ? 'Ask first' : 'Automatic'}</td>
                  <td className="r"><input type="checkbox" className="switch" aria-label={`${r.name} on`} checked={r.enabled} onChange={(e) => patch(r.kind, { enabled: e.target.checked })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Page>
  )
}

const SOURCE: Record<string, string> = { osm: 'Map', tavily: 'Web', social: 'Social', import: 'Import' }
const STAGES = ['Sourced', 'Contacted', 'Conversation', 'Signed up', 'Verified', 'First payment', 'Active', 'Treasury', 'Not interested']

// One contact in a floating panel beside the list: who they are, where they
// stand, every email with them, and a box to write to them. The list stays
// usable; up and down move through it.
function ContactPanel({ c, onClose, onChange, onStep, canUp, canDown, onDelete }: { c: Contact; onClose: () => void; onChange: () => void; onStep: (d: -1 | 1) => void; canUp: boolean; canDown: boolean; onDelete: () => void }) {
  const mail = useApi<Message[]>(`/messages?contact_id=${c.id}&limit=100`)
  const [stage, setStage] = useState(c.stage)
  const [opened, setOpened] = useState<number | null>(null)
  const [writing, setWriting] = useState(false)
  // editing the details (business, email, phone, area, website)
  const [editing, setEditing] = useState<null | 'all' | 'email'>(null)
  const blank = () => ({ business: c.business, email: c.email ?? '', phone: c.phone ?? '', area: c.area ?? '', website: c.website ?? '' })
  const [form, setForm] = useState(blank)
  const [saving, setSaving] = useState(false)
  const [formErr, setFormErr] = useState<string | null>(null)
  useEffect(() => { setStage(c.stage); setOpened(null); setWriting(false); setEditing(null); setFormErr(null) }, [c.id, c.stage])
  const startEdit = (what: 'all' | 'email') => { setForm(blank()); setFormErr(null); setEditing(what) }
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setFormErr(null)
    const was = blank(), changed = Object.fromEntries(Object.entries(form).filter(([k, v]) => v.trim() !== (was as any)[k]).map(([k, v]) => [k, v.trim()]))
    try {
      if (Object.keys(changed).length) { await api(`/contacts/${c.id}`, { method: 'PATCH', body: changed }); toast(changed.email ? `Saved ${changed.email}` : 'Saved'); onChange() }
      setEditing(null)
    } catch (x) { setFormErr((x as Error).message) }
    setSaving(false)
  }
  const field = (k: keyof ReturnType<typeof blank>, label: string, type = 'text', ph = '') => (
    <label className="field"><span>{label}</span>
      <input type={type} value={form[k]} placeholder={ph} autoFocus={editing === 'email' ? k === 'email' : k === 'business'} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </label>
  )
  const site = (w: string) => (/^https?:\/\//i.test(w) ? w : `https://${w}`)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)
      if (e.key === 'Escape') { if (editing) setEditing(null); else onClose() }
      else if (!typing && (e.key === 'ArrowUp' || e.key === 'k')) { e.preventDefault(); onStep(-1) }
      else if (!typing && (e.key === 'ArrowDown' || e.key === 'j')) { e.preventDefault(); onStep(1) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, onStep, editing])
  const setTo = async (s: string) => {
    setStage(s)
    try { await api(`/contacts/${c.id}`, { method: 'PATCH', body: { stage: s } }); toast(`${c.business}: ${s}`); onChange() } catch (e) { toast((e as Error).message, 'err'); setStage(c.stage) }
  }
  const list = [...(mail.data ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at)) // newest first, like a timeline
  const last = list[0]
  const lastIn = list.find((m) => m.direction === 'in')
  const by = c.source.startsWith('agent:') ? agent(c.source.slice(6) as Kind)?.name ?? 'An agent' : c.source === 'import' ? 'Import' : 'You'
  const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const copy = async () => { try { await navigator.clipboard.writeText(c.email!); toast('Email copied') } catch { /* no clipboard */ } }
  return (
    <aside className="sheet" role="dialog" aria-label={c.business}>
      <header className="sheet-head">
        <span className="mute small">Contact</span>
        <span className="grow" />
        <button className="btn ghost icon" onClick={() => onStep(-1)} disabled={!canUp} aria-label="Previous contact"><Icon name="caret" className="ic up" /></button>
        <button className="btn ghost icon" onClick={() => onStep(1)} disabled={!canDown} aria-label="Next contact"><Icon name="caret" /></button>
        <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
      </header>
      <div className="sheet-body">
        <div className="sheet-title">
          <Avatar name={c.business} />
          <div className="grow"><h2>{c.business}</h2>
            <span className="sheet-sub">
              <select className={`stage s-${stage.replace(' ', '-').toLowerCase()}`} value={stage} onChange={(e) => setTo(e.target.value)} aria-label="Stage">{STAGES.map((st) => <option key={st}>{st}</option>)}</select>
              <span className="mute small">added {ago(c.created_at)}</span>
            </span>
          </div>
        </div>

        <div className="sheet-actions">
          {c.email && stage !== 'Not interested' && <button className="btn" onClick={() => setWriting(true)}><Icon name="mail" />{last ? 'Reply' : 'Write email'}</button>}
          {c.email && <button className="btn" onClick={copy}><Icon name="file" />Copy email</button>}
          {c.website && <a className="btn" href={site(c.website)} target="_blank" rel="noreferrer"><Icon name="arrow" />Website</a>}
          {!editing && <button className="btn" onClick={() => startEdit('all')}><Icon name="edit" />Edit</button>}
          {!editing && <button className="btn ghost danger-text" onClick={onDelete}>Delete</button>}
        </div>

        {writing && c.email && (
          <Composer key={`${c.id}-${list.length}`} inline to={c.email}
            subject={last ? (last.subject.startsWith('Re:') ? last.subject : `Re: ${last.subject}`) : `Zome for ${c.business}`}
            replyTo={last?.id} onSent={() => { setWriting(false); mail.reload(); onChange() }} />
        )}

        <section>
          <p className="sheet-label">Timeline</p>
          {!mail.data ? <Loading error={mail.error} /> : (
            <ol className="tline">
              {list.map((m, n) => (
                <li key={m.id} className={`${m.direction}${n === 0 ? ' latest' : ''}`}>
                  <button className="tline-row" onClick={() => setOpened(opened === m.id ? null : m.id)} aria-expanded={opened === m.id}>
                    <span className="tl-dot" aria-hidden="true" />
                    <span className="grow ell">{m.direction === 'in' ? 'Replied' : 'Emailed'}: {m.subject}</span>
                    <time className="mute small">{when(m.created_at)}</time>
                  </button>
                  {opened === m.id && <pre className="body tline-body">{m.body}</pre>}
                </li>
              ))}
              <li className="first"><span className="tline-row static"><span className="tl-dot" aria-hidden="true" /><span className="grow">Added by {by}</span><time className="mute small">{when(c.created_at)}</time></span></li>
            </ol>
          )}
        </section>

        {editing ? (
          <form className="contact-form" onSubmit={save}>
            {editing === 'all' && field('business', 'Business')}
            {field('email', 'Email', 'email', 'name@clinic.com')}
            {editing === 'all' && <>{field('phone', 'Phone', 'tel', '+234…')}{field('area', 'Area', 'text', 'Lekki, Lagos')}{field('website', 'Website', 'text', 'clinic.com')}</>}
            {formErr && <p className="err" role="alert">{formErr}</p>}
            <p className="note">An email you add here is yours to vouch for: agents can draft to it, and you still approve every email.</p>
            <div className="row-actions">
              <button className="btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
            </div>
          </form>
        ) : (
        <dl className="kv">
          <dt>Email</dt><dd>{c.email ?? <button className="link-btn" onClick={() => startEdit('email')}><Icon name="plus" />Add email</button>}</dd>
          <dt>Area</dt><dd>{c.area ?? <span className="mute">—</span>}</dd>
          {c.phone && <><dt>Phone</dt><dd>{c.phone}</dd></>}
          {c.website && <><dt>Website</dt><dd className="ell">{c.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</dd></>}
          <dt>Found by</dt><dd>{by}</dd>
          <dt>Last touch</dt><dd>{ago(c.last_touch_at)}</dd>
        </dl>
        )}

        {lastIn && (
          <div className="sheet-card">
            <span className="mute small">Latest reply · {ago(lastIn.created_at)}</span>
            <p>{lastIn.body.replace(/\s+/g, ' ').slice(0, 180)}{lastIn.body.length > 180 ? '…' : ''}</p>
          </div>
        )}
      </div>
    </aside>
  )
}

export function Contacts() {
  const [stage, setStage] = useState('')
  const [search, setSearch] = useState('')
  const [q2, setQ2] = useState('')
  const q = useApi<Contact[]>(`/contacts?limit=500${stage ? `&stage=${encodeURIComponent(stage)}` : ''}${q2 ? `&q=${encodeURIComponent(q2)}` : ''}`)
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  const openC = q.data?.find((c) => c.id === openId) ?? null
  const [msg, setMsg] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const timer = useRef<number>()
  useEffect(() => { setPicked(new Set()) }, [stage, q2])
  const onSearch = (v: string) => { setSearch(v); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setQ2(v.trim()), 300) }

  const importCsv = async (f: File) => {
    setMsg(null)
    try { const r = await api<{ added: number; skipped: number }>('/contacts/import', { csv: await f.text() }); toast(`${r.added} added${r.skipped ? `, ${r.skipped} already saved` : ''}`); q.reload() }
    catch (e) { setMsg((e as Error).message) }
  }
  const add = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    try { await api('/contacts', { body: f }); setAdding(false); toast(`${f.business} added`); q.reload() } catch (err) { setMsg((err as Error).message) }
  }
  // picking contacts to delete
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const shown = q.data ?? []
  const allPicked = shown.length > 0 && shown.every((c) => picked.has(c.id))
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const pickAll = () => setPicked(allPicked ? new Set() : new Set(shown.map((c) => c.id)))
  const removePicked = async (ids = [...picked]) => {
    if (!ids.length) return
    if (!confirm(ids.length === 1 ? 'Delete this contact? Its emails stay in Mail.' : `Delete ${ids.length} contacts? Their emails stay in Mail.`)) return
    try {
      const r = await api<{ deleted: number }>('/contacts/delete', { body: { ids } })
      toast(r.deleted === 1 ? 'Contact deleted' : `${r.deleted} contacts deleted`)
      setPicked(new Set()); if (openId && ids.includes(openId)) setOpenId(null); q.reload()
    } catch (e) { toast((e as Error).message, 'err') }
  }
  const setStageOf = async (c: Contact, s: string) => {
    try { await api(`/contacts/${c.id}`, { method: 'PATCH', body: { stage: s } }); q.reload() } catch (e) { setMsg((e as Error).message) }
  }

  return (
    <Page title="Contacts" count={q.data?.length}
      actions={<>
        <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) importCsv(f); e.target.value = '' }} />
        <button className="btn" onClick={() => file.current?.click()} title="Columns: business, email, phone, area, website"><Icon name="file" />Import CSV</button>
        <button className="btn primary" onClick={() => setAdding(!adding)}><Icon name="plus" />Add contact</button>
      </>}>
      {adding && (
        <form className="inline-form card" onSubmit={add}>
          <input name="business" placeholder="Business" required autoFocus />
          <input name="email" type="email" placeholder="Email" />
          <input name="phone" placeholder="Phone" />
          <input name="area" placeholder="Area" />
          <button className="btn primary">Save</button>
          <button type="button" className="btn ghost" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      )}
      {msg && <p className="note" role="status">{msg}</p>}
      <div className="filters">
        {['', ...STAGES].map((f) => <button key={f} className={`chip-f${stage === f ? ' on' : ''}`} onClick={() => setStage(f)}>{f || 'All'}</button>)}
        <label className="search"><Icon name="search" /><input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Search" aria-label="Search contacts" /></label>
      </div>
      {picked.size > 0 && (
        <div className="bulk-bar" role="toolbar" aria-label="Selected contacts">
          <b>{picked.size} selected</b>
          <button className="btn danger" onClick={() => removePicked()}><Icon name="x" />Delete</button>
          <button className="btn ghost" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}
      <div className="table-card">
        {!q.data ? <Loading error={q.error} /> : q.data.length ? (
          <table className="table">
            <thead><tr><th className="pick-cell"><input type="checkbox" checked={allPicked} onChange={pickAll} aria-label="Select all contacts" /></th><th>Business</th><th>Email</th><th>Area</th><th>Stage</th><th>Last touch</th><th>Source</th></tr></thead>
            <tbody>
              {q.data.map((c) => (
                <tr key={c.id} className={`link-row${openId === c.id ? ' sel' : ''}${picked.has(c.id) ? ' picked' : ''}`} onClick={(e) => { if (!(e.target as HTMLElement).closest('select, .pick-cell')) setOpenId(c.id) }}>
                  <td className="pick-cell" onClick={(e) => { e.stopPropagation(); toggle(c.id) }}><input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${c.business}`} /></td>
                  <td><span className="cell-c"><Avatar name={c.business} /><b>{c.business}</b></span>{c.name && <span className="mute"> · {c.name}</span>}</td>
                  <td className="mute">{c.email ?? '—'}</td>
                  <td className="mute">{c.area ?? '—'}</td>
                  <td><select className={`stage s-${c.stage.replace(' ', '-').toLowerCase()}`} value={c.stage} onChange={(e) => setStageOf(c, e.target.value)} aria-label={`Stage of ${c.business}`}>{STAGES.map((s) => <option key={s}>{s}</option>)}</select></td>
                  <td className="mute">{ago(c.last_touch_at)}</td>
                  <td className="mute">{SOURCE[c.source] ?? (c.source.startsWith('agent:') ? agent(c.source.slice(6) as Kind)?.name ?? 'Agent' : 'You')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty icon="users" title={stage || q2 ? 'No matches' : 'No contacts yet'} text={stage || q2 ? 'Try another filter.' : 'Scout adds what it finds, or import a list.'} />}
      </div>
      {openC && q.data && (() => {
        const i = q.data.findIndex((x) => x.id === openC.id)
        return <ContactPanel c={openC} onClose={() => setOpenId(null)} onChange={() => q.reload()} onDelete={() => removePicked([openC.id])}
          canUp={i > 0} canDown={i < q.data.length - 1}
          onStep={(d) => { const next = q.data![i + d]; if (next) setOpenId(next.id) }} />
      })()}
    </Page>
  )
}

function Skills() {
  const q = useApi<SkillRow[]>('/skills')
  const [edit, setEdit] = useState<Partial<SkillRow> | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const save = async () => {
    if (!edit) return
    setErr(null)
    try {
      if (edit.id) await api(`/skills/${edit.id}`, { method: 'PATCH', body: { name: edit.name, instructions: edit.instructions } })
      else await api('/skills', { body: edit })
      setEdit(null); q.reload(); toast('Skill saved')
    } catch (e) { setErr((e as Error).message) }
  }
  const remove = async (s: SkillRow) => { if (confirm(`Delete “${s.name}”?`)) { await api(`/skills/${s.id}`, { method: 'DELETE' }).catch(() => {}); setEdit(null); q.reload() } }
  return (
    <Page title="Skills" actions={<button className="btn primary" onClick={() => setEdit({ name: '', instructions: '', kind: null })}><Icon name="plus" />New skill</button>}>
      {edit && (
        <div className="card skill-edit">
          <div className="inline-form">
            <input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Name, e.g. Clinic email style" autoFocus />
            <select value={edit.kind ?? ''} disabled={!!edit.id} onChange={(e) => setEdit({ ...edit, kind: (e.target.value || null) as Kind | null })} aria-label="Agent">
              <option value="">All agents</option>{BILNIONS.map((b) => <option key={b.kind} value={b.kind}>{b.name}</option>)}
            </select>
          </div>
          <textarea className="instr" rows={6} value={edit.instructions ?? ''} onChange={(e) => setEdit({ ...edit, instructions: e.target.value })} placeholder="Write it as you would to a new colleague. For example: Keep first emails under 90 words. Mention Treasury only to clinics and labs. Never write on Sundays." />
          {err && <p className="err" role="alert">{err}</p>}
          <div className="row-actions">
            {edit.id && <button className="btn ghost danger" onClick={() => remove(edit as SkillRow)}>Delete</button>}
            <span className="grow" />
            <button className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn primary" onClick={save}>Save skill</button>
          </div>
        </div>
      )}
      {!q.data ? <Loading error={q.error} /> : q.data.length ? (
        <div className="grid3">
          {q.data.map((s) => (
            <button key={s.id} className="tile" onClick={() => setEdit(s)}>
              <span className="tile-ic"><Icon name="bolt" /></span>
              <b>{s.name}</b>
              <span className="mute clamp">{s.instructions || 'No instructions yet'}</span>
              <span className="used">{s.kind ? <><Bilnion agent={agent(s.kind)} size={16} mood="calm" look={{ x: 0, y: 0 }} />{agent(s.kind).name}</> : 'All agents'}</span>
            </button>
          ))}
        </div>
      ) : !edit && <Empty icon="bolt" title="No skills yet" text="Instructions an agent follows." action={<button className="btn primary" onClick={() => setEdit({ name: '', instructions: '', kind: null })}>Write a skill</button>} />}
    </Page>
  )
}

// How each listed connector is set up. Keys live in Cloudflare as Worker
// secrets, so connecting is a command, not a form: the key never passes
// through the browser.
const HOW: Record<string, { id: string; how: string }> = {
  'Email (usezome.com)': { id: 'email', how: 'npx wrangler secret put RESEND_API_KEY' },
  OpenStreetMap: { id: 'places', how: '© OpenStreetMap contributors' },
  'Web search': { id: 'web', how: 'npx wrangler secret put TAVILY_API_KEY' },
  'Zome partners': { id: 'partners', how: 'npx wrangler secret put ZOME_API_KEY' },
  'Zome ledger': { id: 'ledger', how: 'npx wrangler secret put ZOME_API_KEY' },
  Bachs: { id: 'bachs', how: 'npx wrangler secret put ZOME_API_KEY' }, Kora: { id: 'kora', how: 'npx wrangler secret put ZOME_API_KEY' },
  X: { id: 'x', how: '' }, LinkedIn: { id: 'linkedin', how: '' }, Instagram: { id: 'instagram', how: '' }, Analytics: { id: 'analytics', how: '' },
}

function Connectors() {
  const q = useApi<ConnectorRow[]>('/connectors')
  const all = new Map<string, { c: (typeof CONFIG)['dome']['connectors'][number]; by: Kind[] }>()
  BILNIONS.forEach((b) => CONFIG[b.kind].connectors.forEach((c) => { const e = all.get(c.name) ?? { c, by: [] }; e.by.push(b.kind); all.set(c.name, e) }))
  const groq = q.data?.find((c) => c.id === 'groq')
  return (
    <Page title="Connectors">
      {q.error && <p className="err" role="alert">{q.error}</p>}
      <div className="grid3">
        <div className="tile conn">
          <div className="tile-top"><span className="cdot logo" style={{ width: 36, height: 36 }}><img src="/logos/groq.svg" alt="" /></span><span className={`tag ${groq?.connected ? 'approved' : 'off'}`}>{groq ? (groq.connected ? 'Connected' : 'Not connected') : '…'}</span></div>
          <b>Groq</b>
          {groq && !groq.connected && <code className="how">npx wrangler secret put GROQ_API_KEY</code>}
        </div>
        {[...all.values()].map(({ c, by }) => {
          const h = HOW[c.name], on = q.data?.find((x) => x.id === h?.id)?.connected
          return (
            <div key={c.name} className="tile conn">
              <div className="tile-top"><Dot c={c} size={36} /><span className={`tag ${on ? 'approved' : 'off'}`}>{q.data ? (on ? 'Connected' : 'Not connected') : '…'}</span></div>
              <b>{c.name}</b>
              <span className="used">{by.map((k) => <Bilnion key={k} agent={agent(k)} size={16} mood="calm" look={{ x: 0, y: 0 }} />)}{by.map((k) => agent(k).name).join(', ')}</span>
              {q.data && h?.how && (!on || h.id === 'places') && (h.how.startsWith('npx') ? <code className="how">{h.how}</code> : <span className="mute small">{h.how}</span>)}
            </div>
          )
        })}
      </div>
    </Page>
  )
}

const ZONES = ['Africa/Lagos', 'Africa/Accra', 'Africa/Nairobi', 'Africa/Johannesburg', 'Europe/London', 'America/New_York', 'UTC']

export function Settings({ tab = 'general' }: { tab?: string }) {
  return (
    <Page title="Settings" base="settings" tab={tab} tabs={[['general', 'General'], ['agents', 'Agents'], ['connectors', 'Connectors'], ['usage', 'Usage']]}>
      {tab === 'agents' ? <AgentSettings /> : tab === 'connectors' ? <Connectors /> : tab === 'usage' ? <Usage /> : <General />}
    </Page>
  )
}

// One setting per row: what it is on the left, the control on the right
function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="set-row"><div className="set-label"><b>{label}</b>{hint && <span>{hint}</span>}</div><div className="set-ctl">{children}</div></div>
}

function General() {
  const q = useApi<{ id: string; name: string; sending_domain: string; time_zone: string; from_address: string; reply_domain: string; forward_to: string }>('/settings')
  const s = q.data
  const save = async (body: Record<string, string>) => {
    try { await api('/settings', { method: 'PATCH', body }); toast('Saved'); q.reload() } catch (err) { toast((err as Error).message, 'err') }
  }
  if (!s) return <Loading error={q.error} />
  return (
    <div className="set">
      <section className="set-group">
        <h2>Workspace</h2>
        <Row label="Name"><input defaultValue={s.name} onBlur={(e) => e.target.value.trim() && e.target.value !== s.name && save({ name: e.target.value })} aria-label="Workspace name" /></Row>
        <Row label="Time zone" hint="For schedules and briefings">
          <select value={s.time_zone} onChange={(e) => save({ time_zone: e.target.value })} aria-label="Time zone">
            {[...new Set([s.time_zone, ...ZONES])].map((z) => <option key={z} value={z}>{z.replace('_', ' ')}</option>)}
          </select>
        </Row>
      </section>
      <section className="set-group">
        <h2>Email</h2>
        <Row label="Sends from"><span className="ro">{s.from_address}</span></Row>
        <Row label="Replies to"><span className="ro">{s.reply_domain}</span></Row>
        <Row label="Copies to"><span className="ro">{s.forward_to}</span></Row>
      </section>
    </div>
  )
}

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

// Every agent's switches in one place
function AgentSettings() {
  const q = useApi<AgentRow[]>('/agents')
  const patch = async (k: Kind, body: Partial<AgentRow>) => {
    try { await api(`/agents/${k}`, { method: 'PATCH', body }); q.reload() } catch (err) { toast((err as Error).message, 'err') }
  }
  if (!q.data) return <Loading error={q.error} />
  return (
    <div className="table-wrap">
      <table className="table set-agents">
        <thead><tr><th>Agent</th><th>On</th><th>Ask before sending</th><th>Runs a day</th><th>Monthly budget</th><th>Used</th><th /></tr></thead>
        <tbody>
          {BILNIONS.map((b) => {
            const r = q.data!.find((x) => x.kind === b.kind)
            if (!r) return null
            const pct = r.monthly_budget ? Math.min(100, Math.round((r.used_this_month / r.monthly_budget) * 100)) : 0
            return (
              <tr key={b.kind} className={r.enabled ? '' : 'off'}>
                <td><span className="who"><Bilnion agent={b} size={22} mood="calm" look={{ x: 0, y: 0 }} />{b.name}</span></td>
                <td><input type="checkbox" className="switch" aria-label={`${b.name} on`} checked={r.enabled} onChange={(e) => patch(b.kind, { enabled: e.target.checked })} /></td>
                <td><input type="checkbox" className="switch" aria-label={`${b.name} asks before sending`} checked={r.approvals} onChange={(e) => patch(b.kind, { approvals: e.target.checked })} /></td>
                <td><input className="num-in" type="number" min={0} max={500} defaultValue={r.daily_limit} onBlur={(e) => Number(e.target.value) !== r.daily_limit && patch(b.kind, { daily_limit: Number(e.target.value) })} aria-label={`${b.name} runs a day`} /></td>
                <td>
                  <select value={r.monthly_budget} onChange={(e) => patch(b.kind, { monthly_budget: Number(e.target.value) })} aria-label={`${b.name} monthly budget`}>
                    {[...new Set([r.monthly_budget, 0, 500_000, 1_000_000, 3_000_000, 10_000_000])].sort((x, y) => x - y).map((n) => <option key={n} value={n}>{n ? `${tokens(n)} tokens` : 'No limit'}</option>)}
                  </select>
                </td>
                <td><span className="used-bar" title={`${r.used_this_month.toLocaleString()} tokens`}><i style={{ width: `${pct}%` }} /></span><span className="mute small">{tokens(r.used_this_month)}</span></td>
                <td className="r"><a className="open-link" href={`#/agent/${slug(b.kind)}`}>Open</a></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const MEASURES: Record<string, string> = { signed_up: 'Contacts signed up', replies: 'Replies received', emails_sent: 'Emails sent', contacts_added: 'Contacts added', manual: 'Counted by hand' }

function GoalBar({ g }: { g: Goal }) {
  const pct = Math.min(100, Math.round((g.current / g.target) * 100))
  return (
    <div className="goal">
      <div className="goal-top">
        <span className="goal-who">{g.kind ? <Bilnion agent={agent(g.kind)} size={18} mood="calm" look={{ x: 0, y: 0 }} /> : <Icon name="bolt" />}</span>
        <b className="ell">{g.title}</b>
        <span className="goal-n">{g.current}<span className="mute">/{g.target}</span></span>
      </div>
      <div className={`goal-bar${pct >= 100 ? ' hit' : ''}`}><i style={{ width: `${pct}%` }} /></div>
      <span className="mute small">{MEASURES[g.metric]}{g.due ? ` · by ${new Date(g.due).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</span>
    </div>
  )
}

function Goals() {
  const q = useApi<Goal[]>('/goals')
  const [title, setTitle] = useState('')
  const [target, setTarget] = useState('')
  const [metric, setMetric] = useState('signed_up')
  const [who, setWho] = useState<Kind | ''>('')
  const [due, setDue] = useState('')
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    try { await api('/goals', { body: { title, target: Number(target), metric, kind: who || null, due: due || null } }); setTitle(''); setTarget(''); setDue(''); q.reload(); toast('Goal set. Every run now works towards it.') }
    catch (err) { toast((err as Error).message, 'err') }
  }
  const bump = async (g: Goal, by: number) => { await api(`/goals/${g.id}`, { method: 'PATCH', body: { progress: Math.max(0, g.progress + by) } }).catch(() => {}); q.reload() }
  const remove = async (g: Goal) => { await api(`/goals/${g.id}`, { method: 'DELETE' }).catch(() => {}); q.reload() }
  return (
    <section className="sec">
      <div className="block-head"><h2>Goals</h2><span className="mute small">Every agent sees these and works towards them</span></div>
      <form className="inline-form card goal-form" onSubmit={add}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Clinics signed up this quarter" required style={{ flex: '2 1 220px' }} />
        <select value={metric} onChange={(e) => setMetric(e.target.value)} aria-label="Measured by">{Object.entries(MEASURES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <input type="number" min={1} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Target" required style={{ flex: '0 0 96px' }} />
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" style={{ flex: '0 0 150px' }} />
        <select value={who} onChange={(e) => setWho(e.target.value as Kind | '')} aria-label="Whose goal" style={{ flex: '0 0 130px' }}>
          <option value="">Company</option>{BILNIONS.map((b) => <option key={b.kind} value={b.kind}>{b.name}</option>)}
        </select>
        <button className="btn primary">Set goal</button>
      </form>
      {!q.data ? <Loading error={q.error} /> : q.data.length ? (
        <ul className="list goals-list">
          {q.data.map((g) => (
            <li key={g.id}>
              <GoalBar g={g} />
              <div className="row-actions">
                {g.metric === 'manual' && <><button className="btn ghost icon" onClick={() => bump(g, -1)} aria-label="Minus one">−</button><button className="btn ghost icon" onClick={() => bump(g, 1)} aria-label="Plus one">+</button></>}
                <button className="btn ghost icon x" onClick={() => remove(g)} aria-label="Remove goal"><Icon name="x" /></button>
              </div>
            </li>
          ))}
        </ul>
      ) : <Empty icon="bolt" title="No goals yet" text="e.g. 50 clinics signed up by March" />}
    </section>
  )
}

// What every agent reads before it works: the company brief, written by the
// person, and the facts the agents (or the person) asked to keep.
export function Knowledge({ tab = 'about' }: { tab?: string }) {
  return (
    <Page title="Knowledge" base="knowledge" tab={tab} tabs={[['about', 'About Zome'], ['memory', 'Memory'], ['decisions', 'Decisions'], ['skills', 'Skills']]}>
      {tab === 'skills' ? <Skills /> : tab === 'decisions' ? <Decisions /> : tab === 'memory' ? <MemoryList /> : <About />}
    </Page>
  )
}

function About() {
  const settings = useApi<{ brief: string }>('/settings')
  const [brief, setBrief] = useState<string | null>(null)
  const saveBrief = async () => {
    try { await api('/settings', { method: 'PATCH', body: { brief } }); toast('Saved'); settings.reload(); setBrief(null) } catch (e) { toast((e as Error).message, 'err') }
  }
  return (
    <>
      <section className="sec brief">
        {!settings.data ? <Loading error={settings.error} /> : (
          <>
            <textarea value={brief ?? settings.data.brief} onChange={(e) => setBrief(e.target.value)} placeholder="What Zome does and who it is for" aria-label="About Zome" />
            <div className="row-actions"><span className="mute small">Every agent reads this</span><span className="grow" /><button className="btn primary" disabled={brief === null || brief === settings.data.brief} onClick={saveBrief}>Save</button></div>
          </>
        )}
      </section>
      <Goals />
    </>
  )
}

function MemoryList() {
  const mem = useApi<Memory[]>('/memories')
  const [kind, setKind] = useState<Kind | ''>('')
  const [text, setText] = useState('')
  const [who, setWho] = useState<Kind | ''>('')
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    try { await api('/memories', { body: { text, kind: who || null } }); setText(''); mem.reload(); toast('Remembered') } catch (err) { toast((err as Error).message, 'err') }
  }
  const edit = async (m: Memory, t: string) => { if (t.trim() && t !== m.text) { await api(`/memories/${m.id}`, { method: 'PATCH', body: { text: t } }).catch(() => {}); mem.reload() } }
  const remove = async (m: Memory) => { await api(`/memories/${m.id}`, { method: 'DELETE' }).catch(() => {}); mem.reload() }
  const list = (mem.data ?? []).filter((m) => !kind || m.kind === kind || m.kind === null)
  return (
    <section className="sec">
      <form className="inline-form" onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Never email clinics on Sundays" aria-label="Something to remember" />
        <select value={who} onChange={(e) => setWho(e.target.value as Kind | '')} aria-label="Who remembers it" style={{ flex: '0 0 150px' }}>
          <option value="">Every agent</option>{BILNIONS.map((b) => <option key={b.kind} value={b.kind}>{b.name}</option>)}
        </select>
        <button className="btn primary" disabled={!text.trim()}>Add</button>
      </form>
      <div className="filters">
        <button className={`chip-f${!kind ? ' on' : ''}`} onClick={() => setKind('')}>All</button>
        {BILNIONS.map((b) => <button key={b.kind} className={`chip-f${kind === b.kind ? ' on' : ''}`} onClick={() => setKind(b.kind)}>{b.name}</button>)}
      </div>
      {!mem.data ? <Loading error={mem.error} /> : list.length ? (
        <ul className="list mem">
          {list.map((m) => (
            <li key={m.id}>
              <span className="who-tag">{m.kind ? <><Bilnion agent={agent(m.kind)} size={18} mood="calm" look={{ x: 0, y: 0 }} />{agent(m.kind).name}</> : 'Everyone'}</span>
              <div className="grow">
                <input defaultValue={m.text} onBlur={(e) => edit(m, e.target.value)} aria-label="Fact" />
                <span className="mute">{ago(m.created_at)}</span>
              </div>
              <button className="btn ghost x" onClick={() => remove(m)} aria-label="Forget this"><Icon name="x" /></button>
            </li>
          ))}
        </ul>
      ) : <Empty icon="book" title="Nothing yet" text="" />}
    </section>
  )
}

function Decisions() {
  const decs = useApi<Question[]>('/decisions')
  const retire = async (q: Question) => { await api(`/decisions/${q.id}/retire`, { body: {} }).catch(() => {}); decs.reload(); toast('Removed') }
  if (!decs.data) return <Loading error={decs.error} />
  if (!decs.data.length) return <Empty icon="help" title="No decisions yet" text="" />
  return (
    <section className="sec">
      {decs.data.filter((q) => !q.answer).map((q) => <QuestionCard key={q.id} q={q} kind={(q.kind ?? 'dome') as Kind} onDone={decs.reload} />)}
      {decs.data.some((q) => q.answer) && (
        <ul className="list mem">
          {decs.data.filter((q) => q.answer).map((q) => (
            <li key={q.id}>
              <span className="who-tag">{q.kind ? <><Bilnion agent={agent(q.kind)} size={18} mood="calm" look={{ x: 0, y: 0 }} />{agent(q.kind).name}</> : 'Everyone'}</span>
              <div className="grow"><p className="dec-q">{q.question}</p><p className="dec-a">{q.answer}</p></div>
              <button className="btn ghost x" onClick={() => retire(q)} aria-label="Remove" title="Remove"><Icon name="x" /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
