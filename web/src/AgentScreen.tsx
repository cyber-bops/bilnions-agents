import { useEffect, useRef, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { CONFIG, MODELS, type Connector } from './config'
import { Icon } from './icons'
import { api, useApi, useHome, needs, refreshHome, ago, type AgentRow, type ThreadRow, type RunDetail, type SkillRow, type ConnectorRow, type PlanStep } from './api'
import { ApprovalItem, Rich } from './Approval'
import { toast } from './ui'

export function Dot({ c, size = 34 }: { c: Connector; size?: number }) {
  return (
    <span className={`cdot${c.logo ? ' logo' : ''}`} style={{ width: size, height: size, color: c.tint }} title={c.name}>
      {c.logo ? <img src={c.logo} alt="" /> : <Icon name={c.glyph} />}
    </span>
  )
}

// A section of the right panel that folds open and shut, as in Gumloop.
function Fold({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(true)
  return (
    <section className="fold">
      <button className="fold-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {title}{count !== undefined && <span className="n">{count}</span>}<Icon name="caret" className={`caret${open ? '' : ' shut'}`} />
      </button>
      {open && <div className="fold-body">{children}</div>}
    </section>
  )
}

// Names for the models we know; anything else Groq offers shows by its id.
const known = (id: string) => MODELS.find((m) => m.id === id) as { id: string; label: string; name: string } | undefined
const pretty = (id: string) => known(id) ?? { id, label: id.split('/').pop()!.replace(/-/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()), name: id }

function ModelPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const avail = useApi<{ models: string[] }>('/models').data?.models
  useEffect(() => {
    if (!open) return
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', click)
    return () => document.removeEventListener('mousedown', click)
  }, [open])
  // what this Groq account has, the ones we know first
  const ids = avail?.length ? [...MODELS.map((m) => m.id).filter((id) => avail.includes(id)), ...avail.filter((id) => !known(id))] : MODELS.map((m) => m.id)
  const m = pretty(value)
  const gone = !!avail?.length && !avail.includes(value)
  return (
    <div className="picker" ref={box}>
      <button className="pick" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open}>
        <span className="spark" aria-hidden="true" /><span><b>{m.label}</b> <span className="mute">({gone ? 'no longer on Groq' : m.name})</span></span><Icon name="chevron" className="ic end" />
      </button>
      {open && (
        <ul className="pick-list" role="listbox" aria-label="Model">
          {ids.map((id) => {
            const x = pretty(id)
            return (
              <li key={id} role="option" aria-selected={id === value} tabIndex={0}
                onClick={() => { onChange(id); setOpen(false) }} onKeyDown={(e) => { if (e.key === 'Enter') { onChange(id); setOpen(false) } }}>
                <b>{x.label}</b><span className="mute">{x.name} · Groq</span>{id === value && <Icon name="check" className="ic tick" />}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// Which backend connector each listed connector is.
const CONN_ID: Record<string, string> = { 'Email (usezome.com)': 'email', 'OpenStreetMap': 'places', 'Zome partners': 'partners', 'Zome ledger': 'ledger', Bachs: 'bachs', Kora: 'kora', X: 'x', LinkedIn: 'linkedin', Instagram: 'instagram' }
const SCHEDULES = ['Every day at 07:00', 'Every day at 09:00', 'Weekdays at 08:30', 'Mondays at 10:00', 'Only when I ask']

function Panel({ agent, save, kind, runs, current }: { agent: AgentRow; save: (p: Partial<AgentRow>) => void; kind: Kind; runs: ThreadRow[] | null; current: number | null }) {
  const [tab, setTab] = useState<'agent' | 'settings'>('agent')
  const [instr, setInstr] = useState(agent.instructions)
  const [task, setTask] = useState(agent.standing_task)
  const [limit, setLimit] = useState(String(agent.daily_limit))
  useEffect(() => { setInstr(agent.instructions); setTask(agent.standing_task); setLimit(String(agent.daily_limit)) }, [agent.kind])
  const conns = useApi<ConnectorRow[]>('/connectors').data
  const skills = (useApi<SkillRow[]>('/skills').data ?? []).filter((s) => !s.kind || s.kind === kind)
  const listed = CONFIG[kind].connectors
  const on = (c: Connector) => conns?.find((x) => x.id === CONN_ID[c.name])?.connected
  const slug = agent.name.toLowerCase()
  return (
    <aside className="panel">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'agent'} className={tab === 'agent' ? 'on' : ''} onClick={() => setTab('agent')}>Agent</button>
        <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>Settings</button>
      </div>
      {tab === 'agent' ? (
        <>
          <Fold title="Model">
            <ModelPicker value={agent.model} onChange={(model) => save({ model })} />
            <textarea className="instr" placeholder="Add instructions for the agent…" value={instr} onChange={(e) => setInstr(e.target.value)}
              onBlur={() => instr !== agent.instructions && save({ instructions: instr })} rows={3} />
          </Fold>
          <Fold title="Connectors" count={listed.length}>
            <ul className="rows">
              {listed.map((c) => (
                <li key={c.name}><Dot c={c} size={28} /><span>{c.name}</span>{on(c) ? <Icon name="check" className="ic ok" /> : <span className="off-note">Not connected</span>}</li>
              ))}
              <li className="more"><a href="#/connectors"><span className="cdot add" style={{ width: 28, height: 28 }}><Icon name="plus" /></span><span>Manage connectors</span><Icon name="chevron" className="ic" /></a></li>
            </ul>
          </Fold>
          <Fold title="Skills" count={skills.length}>
            {skills.length ? (
              <ul className="rows skills">{skills.map((s) => <li key={s.id}><Icon name="bolt" className="ic sk" /><span>{s.name}</span>{!s.kind && <span className="off-note">All agents</span>}</li>)}</ul>
            ) : <p className="note">No skills yet. <a href="#/skills">Write one</a> to teach {agent.name} how you like things done.</p>}
          </Fold>
          <Fold title="Conversations" count={runs?.length ?? 0}>
            {runs?.length ? (
              <ul className="rows runs-mini">
                {runs.slice(0, 8).map((r) => (
                  <li key={r.id} className={r.id === current ? 'on' : ''}><a href={`#/agent/${slug}/${r.id}`}><span className={`sdot ${r.status}`} /><span className="grow ell">{r.ask}</span><span className="mute small">{ago(r.last_at)}</span></a></li>
                ))}
              </ul>
            ) : <p className="note">No conversations yet.</p>}
          </Fold>
        </>
      ) : (
        <div className="settings">
          <label className="row">
            <span><b>Ask me before sending</b><small>Every email and post waits for your approval. Off: drafts go out as soon as the run ends.</small></span>
            <input type="checkbox" className="switch" checked={agent.approvals} onChange={(e) => save({ approvals: e.target.checked })} />
          </label>
          <label className="row">
            <span><b>On</b><small>Off: {agent.name} does not run on its schedule.</small></span>
            <input type="checkbox" className="switch" checked={agent.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
          </label>
          <label className="field"><b>Runs</b>
            <select value={agent.schedule} onChange={(e) => save({ schedule: e.target.value })}>
              {[...new Set([agent.schedule, ...SCHEDULES])].map((o) => <option key={o}>{o}</option>)}
            </select>
            <small className="mute">Lagos time.</small>
          </label>
          <label className="field"><b>On each scheduled run</b>
            <textarea className="instr" rows={4} value={task} placeholder={`What ${agent.name} should do when it runs on its own`} onChange={(e) => setTask(e.target.value)}
              onBlur={() => task !== agent.standing_task && save({ standing_task: task })} />
          </label>
          <label className="field"><b>Monthly AI budget</b>
            <span className="num"><input type="number" min={0} step={100000} defaultValue={agent.monthly_budget} key={agent.kind}
              onBlur={(e) => Number(e.target.value) !== agent.monthly_budget && save({ monthly_budget: Number(e.target.value) })} /> tokens</span>
            <span className="budget"><i style={{ width: `${agent.monthly_budget ? Math.min(100, (agent.used_this_month / agent.monthly_budget) * 100) : 0}%` }} /></span>
            <small className="mute">{agent.used_this_month.toLocaleString()} used this month{agent.monthly_budget ? ` of ${agent.monthly_budget.toLocaleString()}` : ', no limit'}. {agent.name} pauses when it is used up. 0 means no limit.</small>
          </label>
          <label className="field"><b>Daily limit</b>
            <span className="num"><input type="number" min={0} max={500} value={limit} onChange={(e) => setLimit(e.target.value)}
              onBlur={() => Number(limit) !== agent.daily_limit && save({ daily_limit: Number(limit) })} /> drafts a day</span>
          </label>
        </div>
      )}
    </aside>
  )
}

// Ideas for a first ask, matched to what each agent can do today.
const STARTERS: Record<Kind, string[]> = {
  dome: ['Find private clinics in Lekki, find their email addresses on their websites, and draft a first email to each.', 'Who has replied, and what should I say back?'],
  bean: ['Which businesses are stuck in onboarding, and what is each one missing?', 'Which contacts have we emailed but not heard back from? Draft a short follow-up for each.'],
  block: ['Does Kora cover what we owe businesses today?', 'Anything open from the daily checks against Kora and Bachs?'],
  capsule: ['Write this week’s three posts about saving for health care.', 'Draft a LinkedIn post about getting HMO claims paid faster.'],
}

const STEP_ICON: Record<PlanStep['status'], string> = { todo: 'dot', doing: 'clock', done: 'check', skipped: 'x' }

function Rating({ r, onChange }: { r: RunDetail; onChange: () => void }) {
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState('')
  const rate = async (rating: 1 | -1, n = '') => {
    try { const x = await api<{ remembered: boolean }>(`/runs/${r.id}/rate`, { body: { rating, note: n } }); toast(x.remembered ? 'Thanks. It will remember that.' : 'Thanks'); setAsking(false); onChange() }
    catch (e) { toast((e as Error).message, 'err') }
  }
  return (
    <div className="rating">
      {r.rating ? <span className="mute small">{r.rating > 0 ? 'You liked this run' : 'You flagged this run'}{r.rating_note ? `: ${r.rating_note}` : ''}</span> : asking ? (
        <form className="rate-why" onSubmit={(e) => { e.preventDefault(); rate(-1, note) }}>
          <input autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="What should it do differently? It will remember." />
          <button className="btn primary">Save</button><button type="button" className="btn ghost" onClick={() => setAsking(false)}>Cancel</button>
        </form>
      ) : (
        <>
          <button className="btn ghost icon" onClick={() => rate(1)} aria-label="Good run" title="Good run">👍</button>
          <button className="btn ghost icon" onClick={() => setAsking(true)} aria-label="Not good" title="Not good: tell it why">👎</button>
        </>
      )}
    </div>
  )
}

function RunView({ r, a, modelOf, live, onChange, onContinue, onRetry }: { r: RunDetail; a: (typeof BILNIONS)[number]; modelOf: (id?: string) => { label: string; name: string }; live: boolean; onChange: () => void; onContinue?: () => void; onRetry?: () => void }) {
  const pending = r.approvals.filter((x) => x.status === 'pending').length
  const plan = r.plan
  const doneN = plan?.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length ?? 0
  const left = plan ? plan.steps.length - doneN : 0
  const [why, setWhy] = useState(false)
  return (
    <div className="run">
      <div className="you"><span className="me">{r.trigger === 'schedule' ? <Icon name="clock" /> : 'Y'}</span><b>{r.trigger === 'schedule' ? 'On schedule' : 'You'}</b><span className="mute small">{ago(r.started_at)}</span></div>
      <p className="ask">{r.ask}</p>
      <div className="by"><Bilnion agent={a} size={20} mood="calm" look={{ x: 0, y: 0 }} /><b>{a.name}</b><span className="mute small">{modelOf(r.model).label} · {modelOf(r.model).name}</span></div>
      {plan && (
        <div className="plan-card">
          <div className="plan-head"><b>Plan</b><span className="mute small">{plan.goal}</span><span className="plan-n">{doneN}/{plan.steps.length}</span></div>
          <div className="plan-bar"><i style={{ width: `${(doneN / plan.steps.length) * 100}%` }} /></div>
          <ol className="plan-steps">
            {plan.steps.map((st, i) => (
              <li key={i} className={st.status}><Icon name={STEP_ICON[st.status]} /><span>{st.text}{st.note && <em> · {st.note}</em>}</span></li>
            ))}
          </ol>
        </div>
      )}
      <ol className="steps">
        {r.steps.filter((st) => !st.text.startsWith('Plan step ')).map((st, i) => (
          <li key={i} className={st.state}><Icon name={st.icon} />{st.text}{st.state === 'waiting' && pending > 0 && <em>Waiting for you</em>}</li>
        ))}
        {live && <li className="running"><Icon name="dot" /><span className="thinking">Working</span></li>}
      </ol>
      {r.status === 'failed' && (
        <div className="failed-box" role="alert">
          <p className="err">This run stopped: {r.error}</p>
          {onRetry && <button className="btn primary" onClick={onRetry}><Icon name="arrow" />Try again</button>}
        </div>
      )}
      {r.answer && <div className="answer"><Rich text={r.answer} /></div>}
      {r.review && (
        <div className={`review-chip ${r.review.verdict}`}>
          <button onClick={() => setWhy(!why)} aria-expanded={why}><Icon name="check" />{r.review.fixed ? `Checked and fixed ${r.review.fixed} ${r.review.fixed === 1 ? 'draft' : 'drafts'} before you saw ${r.review.fixed === 1 ? 'it' : 'them'}` : 'Checked: no problems found'}{r.review.notes.length > 0 && <Icon name="caret" className={`caret${why ? '' : ' shut'}`} />}</button>
          {why && r.review.notes.length > 0 && <ul>{r.review.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        </div>
      )}
      {r.approvals.length > 0 && (
        <section className="drafts">
          <p className="group-name">{pending ? `Drafts for your approval · ${pending} waiting` : 'Drafts'}</p>
          <ul className="list inbox">{r.approvals.map((x) => <ApprovalItem key={x.id} a={x} showAgent={false} onDone={onChange} />)}</ul>
        </section>
      )}
      {!live && r.status !== 'running' && (
        <div className="run-foot">
          {onContinue && left > 0 && r.status !== 'failed' && <button className="btn" onClick={onContinue}><Icon name="arrow" />Continue the plan ({left} left)</button>}
          <Rating r={r} onChange={onChange} />
        </div>
      )}
    </div>
  )
}

export function AgentScreen({ kind, runId }: { kind: Kind; runId: number | 'new' | null }) {
  const a = BILNIONS.find((b) => b.kind === kind)!
  const slug = a.name.toLowerCase()
  const agents = useApi<AgentRow[]>('/agents')
  const [agent, setAgent] = useState<AgentRow | null>(null)
  useEffect(() => { setAgent(agents.data?.find((x) => x.kind === kind) ?? null) }, [agents.data, kind])
  const [saveErr, setSaveErr] = useState<string | null>(null)
  const save = async (p: Partial<AgentRow>) => {
    if (!agent) return
    const before = agent
    setAgent({ ...agent, ...p }); setSaveErr(null)
    try { setAgent(await api<AgentRow>(`/agents/${kind}`, { method: 'PATCH', body: p })); agents.reload(); toast('Saved') }
    catch (e) { setAgent(before); setSaveErr((e as Error).message) }
  }

  // the conversation on screen: the one in the address, else the latest
  const threads = useApi<ThreadRow[]>(`/runs?kind=${kind}&threads=1&limit=30`, 15_000)
  const current = runId === 'new' ? null : runId ?? threads.data?.[0]?.id ?? null
  const [poll, setPoll] = useState<number | undefined>(undefined)
  const thread = useApi<{ thread_id: number; runs: RunDetail[] }>(current ? `/runs/${current}` : null, poll)
  const runs = thread.data?.runs ?? []
  const last = runs[runs.length - 1]
  const live = last?.status === 'running'

  // Drive a running run one turn at a time. If this tab closes, the
  // scheduler carries it on.
  const driving = useRef<number | null>(null)
  useEffect(() => {
    if (!live || !last || driving.current === last.id) return
    const id = last.id
    driving.current = id
    let stop = false
    ;(async () => {
      for (let i = 0; i < 60 && !stop; i++) {
        const r = await api<{ status: string; wait?: number }>(`/runs/${id}/advance`, { body: {} }).catch(() => ({ status: 'error', wait: 0 }))
        thread.reload()
        if (r.status !== 'running') break
        // Groq asked us to wait: pause, then carry on
        if (r.wait) await new Promise((res) => setTimeout(res, Math.min(r.wait!, 120) * 1000 + 300))
      }
      driving.current = null
      // a run can change the agent (a model Groq retired is replaced)
      threads.reload(); agents.reload(); refreshHome()
    })()
    return () => { stop = true }
  }, [live, last?.id])
  useEffect(() => { setPoll(live ? 3000 : undefined) }, [live])

  const home = useHome()
  const need = needs(home, kind)
  const [ask, setAsk] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const send = async (text: string) => {
    if (!text.trim()) return
    setSending(true); setErr(null)
    try {
      const r = await api<{ id: number }>(`/agents/${kind}/runs`, { body: { ask: text, thread: thread.data?.thread_id ?? null } })
      setAsk('')
      const to = `#/agent/${slug}/${thread.data?.thread_id ?? r.id}`
      if (location.hash === to) thread.reload(); else location.hash = to
      threads.reload(); refreshHome()
    } catch (e) { setErr((e as Error).message) }
    setSending(false)
  }

  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }) }, [runs.length, last?.steps.length, last?.status])

  const [mood, setMood] = useState<Mood>('happy')
  useEffect(() => {
    if (live) { setMood('curious'); return }
    const moods: Mood[] = ['calm', 'calm', 'curious', 'happy', 'calm']
    let n = 0
    const t = window.setInterval(() => setMood(moods[n++ % moods.length]), 2600)
    return () => window.clearInterval(t)
  }, [kind, live])
  const modelOf = (id?: string) => pretty(id ?? MODELS[0].id)
  const fresh = !current
  // the side panel folds away so the conversation can use the width; remembered per browser
  const [panel, setPanel] = useState(() => { try { return localStorage.getItem('bilnions.panel') !== 'closed' && window.innerWidth > 1100 } catch { return true } })
  const togglePanel = () => setPanel((p) => { try { localStorage.setItem('bilnions.panel', p ? 'closed' : 'open') } catch { /* private mode */ } return !p })

  return (
    <div className={`workspace${panel ? '' : ' wide'}`} key={kind}>
      <section className="chat">
        <div className="thread">
        <div className={`hero${fresh ? '' : ' small'}`}>
          <Bilnion agent={a} size={fresh ? 72 : 44} mood={mood} />
          <div>
            <h1>{a.name}</h1>
            <p className="about">{agent?.about ?? a.about}</p>
          </div>
          {fresh && <div className="dots">{CONFIG[kind].connectors.slice(0, 5).map((c) => <Dot key={c.name} c={c} />)}</div>}
          <div className="hero-actions">
            {!fresh && <a className="btn ghost" href={`#/agent/${slug}/new`}><Icon name="plus" />New chat</a>}
            <button className={`btn ghost icon${panel ? ' on' : ''}`} onClick={togglePanel} aria-pressed={panel} aria-label={panel ? 'Hide settings panel' : 'Show settings panel'} title={panel ? 'Hide panel' : 'Show panel'}><Icon name="panel" /></button>
          </div>
        </div>

        {/* only when what needs you is not already on screen below */}
        {need > 0 && !(runs.some((r) => r.approvals.some((x) => x.status === 'pending')) && !(home?.attention[kind]?.failed)) && (
          <div className="attention" role="status">
            <span className="pulse" aria-hidden="true" />
            <div><b>Needs your attention</b>
              {(home?.attention[kind]?.approvals ?? 0) > 0 && <span>{home!.attention[kind].approvals} {home!.attention[kind].approvals === 1 ? 'draft is' : 'drafts are'} waiting for your approval</span>}
              {(home?.attention[kind]?.failed ?? 0) > 0 && <span>{home!.attention[kind].failed} {home!.attention[kind].failed === 1 ? 'run' : 'runs'} failed today</span>}
            </div>
            {/* drafts wait in the Inbox; a failed run opens itself */}
            <a className="review" href={(home?.attention[kind]?.approvals ?? 0) > 0 ? '#/inbox' : `#/agent/${slug}/${home?.attention[kind]?.failedRun ?? ''}`}>Review<Icon name="chevron" /></a>
          </div>
        )}

        {(threads.error || thread.error) && <p className="err" role="alert">{threads.error ?? thread.error}</p>}
        {fresh && threads.data && (
          <div className="starters">
            <p className="group-name">Try asking</p>
            {STARTERS[kind].map((s) => <button key={s} className="starter" onClick={() => send(s)} disabled={sending}><Icon name="up" />{s}</button>)}
          </div>
        )}

        {runs.map((r, i) => <RunView key={r.id} r={r} a={a} modelOf={modelOf} live={r.status === 'running'} onChange={() => { thread.reload(); refreshHome() }}
          onContinue={i === runs.length - 1 ? () => send('Carry on with the plan from where you stopped. Do the remaining steps.') : undefined}
          onRetry={i === runs.length - 1 ? () => send(r.ask) : undefined} />)}
        <div ref={end} className="thread-end" />

        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(ask) }}>
          <input value={ask} onChange={(e) => setAsk(e.target.value)} aria-label={`Message ${a.name}`} disabled={sending || live}
            placeholder={live ? `${a.name} is working…` : fresh ? `Ask ${a.name} to do something…` : `Reply to ${a.name}…`} />
          <button disabled={sending || live || !ask.trim()} aria-label="Send"><Icon name="up" /></button>
        </form>
        {(err || saveErr) && <p className="err composer-err" role="alert">{err ?? saveErr}</p>}
        </div>
      </section>
      {panel && (agent ? <Panel agent={agent} save={save} kind={kind} runs={threads.data} current={thread.data?.thread_id ?? null} /> : <aside className="panel" aria-busy="true" />)}
      {panel && <div className="panel-scrim" onClick={togglePanel} aria-hidden="true" />}
    </div>
  )
}
