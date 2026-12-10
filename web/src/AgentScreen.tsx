import { useEffect, useRef, useState } from 'react'
import { Bilnion, BILNIONS, agentColor, type Kind, type Mood } from './Bilnion'
import { CONFIG, MODELS, type Connector } from './config'
import { Icon } from './icons'
import { api, useApi, dismissRun, driveRun, sendNote, onRunTick, onRunText, runText, useHome, needs, refreshHome, ago, took, type AgentRow, type ThreadRow, type RunDetail, type SkillRow, type ConnectorRow, type PlanStep } from './api'
import { ApprovalItem } from './Approval'
import { QuestionCard } from './Question'
import { Md, plain } from './Md'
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
const CONN_ID: Record<string, string> = { 'Email (usezome.com)': 'email', 'OpenStreetMap': 'places', 'Web search': 'web', 'Zome partners': 'partners', 'Zome ledger': 'ledger', Bachs: 'bachs', Kora: 'kora', X: 'x', LinkedIn: 'linkedin', Instagram: 'instagram' }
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
  clock: ['What meetings do I have this week, and what should I know before each?', 'Check the latest replies for any meeting times and add them.'],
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

// What the person typed, and the files they attached (sent after a marker).
function askParts(ask: string) {
  const [text, ...rest] = ask.split('\n\n<<file ')
  return { text, files: rest.map((r) => r.slice(0, r.indexOf('>>'))) }
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast('Copied') } catch { toast('Could not copy', 'err') }
}

// The agent's working: while it runs, the plan and the latest steps; once it
// is done, one line you can open, like "Worked through 6 steps · 41s".
// The plan as a short timeline: where it is now, what is done, what is left,
// and what "done" means. While it works, the current step is marked Now.
function PlanCard({ plan, live, started, finished, kind }: { plan: NonNullable<RunDetail['plan']>; live: boolean; started: string; finished: string | null; kind: Kind }) {
  const [, tick] = useState(0)
  useEffect(() => { if (!live) return; const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t) }, [live])
  const n = plan.steps.length
  const doneN = plan.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  // the step being worked on: the one marked doing, else the first not done while it runs
  const nowAt = plan.steps.findIndex((s) => s.status === 'doing')
  const current = nowAt >= 0 ? nowAt : live ? plan.steps.findIndex((s) => s.status === 'todo') : -1
  const all = doneN === n
  return (
    <section className={`plan-card${live ? ' live' : ''}${all ? ' complete' : ''}`} aria-label="Plan"
      style={(() => { const c = agentColor(kind); return { '--a': c.base, '--a-ink': c.ink, '--a-tint': c.tint } as React.CSSProperties })()}>
      <header className="plan-head">
        <span className="plan-label">{live && <i className="plan-pulse" aria-hidden />}{all ? 'Plan complete' : live ? 'Working the plan' : 'Plan'}</span>
        <span className="plan-n">{all ? `${n} of ${n}` : current >= 0 ? `Step ${current + 1} of ${n}` : `${doneN} of ${n} done`}</span>
      </header>
      <p className="plan-goal">{plan.goal}</p>
      <div className="plan-segs" role="progressbar" aria-valuemin={0} aria-valuemax={n} aria-valuenow={doneN}>
        {plan.steps.map((s, i) => <i key={i} className={i === current ? 'doing' : s.status} />)}
      </div>
      <ol className="plan-steps">
        {plan.steps.map((st, i) => {
          const state = i === current ? 'doing' : st.status
          return (
            <li key={i} className={state}>
              <span className="plan-mark" aria-hidden>{state === 'done' ? <Icon name="check" /> : state === 'skipped' ? <Icon name="x" /> : i + 1}</span>
              <span className="plan-text">{st.text}{state === 'doing' && live && <b className="plan-now">Now</b>}{st.note && <em>{st.note}</em>}</span>
            </li>
          )
        })}
      </ol>
      {(plan.done_when || live || finished) && (
        <footer className="plan-foot">
          {plan.done_when && <span><Icon name="check" />Done when {plan.done_when.replace(/^done when:?\s*/i, '').replace(/^./, (c) => c.toLowerCase())}</span>}
          <span className="plan-time">{took(started, finished ?? new Date().toISOString())}</span>
        </footer>
      )}
    </section>
  )
}

function Work({ r, live, pending }: { r: RunDetail; live: boolean; pending: number }) {
  const [open, setOpen] = useState(false)
  const plan = r.plan
  const doneN = plan?.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length ?? 0
  const steps = r.steps.filter((st) => !st.text.startsWith('Plan step ') && st.state !== 'dismissed')
  const waiting = steps.filter((st) => st.state === 'waiting')
  const planCard = plan && <PlanCard plan={plan} live={live} started={r.started_at} finished={r.finished_at} kind={r.kind} />
  const list = (items: typeof steps) => (
    <ol className="steps">
      {items.map((st, i) => <li key={i} className={st.state}><Icon name={st.icon} />{st.text}{st.state === 'waiting' && pending > 0 && <em>Waiting for you</em>}</li>)}
      {live && <li className="running"><Icon name="dot" /><span className="thinking">Working</span></li>}
    </ol>
  )
  if (live) return <>{planCard}{list(steps.slice(-3))}</>
  if (!steps.length && !plan) return null
  return (
    <div className={`work${open ? ' open' : ''}`}>
      <button className="work-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="check" />
        <span>Worked through {steps.length} {steps.length === 1 ? 'step' : 'steps'}{plan ? ` · plan ${doneN}/${plan.steps.length}` : ''}{r.finished_at ? ` · ${took(r.started_at, r.finished_at)}` : ''}</span>
        <Icon name="caret" className={`caret${open ? '' : ' shut'}`} />
      </button>
      {open ? <div className="work-body">{planCard}{list(steps)}</div> : waiting.length > 0 && list(waiting)}
    </div>
  )
}

function RunView({ r, a, modelOf, live, streamed, last, onChange, onContinue, onRetry, onEdit }: { r: RunDetail; a: (typeof BILNIONS)[number]; modelOf: (id?: string) => { label: string; name: string }; live: boolean; streamed: string; last: boolean; onChange: () => void; onContinue?: () => void; onRetry?: () => void; onEdit?: (text: string) => void }) {
  const pending = r.approvals.filter((x) => x.status === 'pending').length
  const left = r.plan ? r.plan.steps.length - r.plan.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length : 0
  const [why, setWhy] = useState(false)
  const ask = askParts(r.ask)
  const answer = r.answer ?? (live ? streamed : '')
  return (
    <div className="run">
      <div className="you"><span className="me">{r.trigger === 'schedule' ? <Icon name="clock" /> : 'Y'}</span><b>{r.trigger === 'schedule' ? 'On schedule' : 'You'}</b><span className="mute small">{ago(r.started_at)}</span>
        {last && onEdit && !live && r.trigger === 'ask' && <button className="btn ghost icon tiny ask-edit" onClick={() => onEdit(ask.text)} aria-label="Edit and send again" title="Edit and send again"><Icon name="edit" /></button>}
      </div>
      <div className="ask">
        <p>{ask.text}</p>
        {ask.files.length > 0 && <div className="file-chips">{ask.files.map((f) => <span key={f} className="file-chip"><Icon name="file" />{f}</span>)}</div>}
      </div>
      <div className="by"><Bilnion agent={a} size={20} mood="calm" look={{ x: 0, y: 0 }} /><b>{a.name}</b><span className="mute small">{modelOf(r.model).label} · {modelOf(r.model).name}</span></div>
      <Work r={r} live={live} pending={pending} />
      {(r.questions ?? []).map((q) => <QuestionCard key={q.id} q={q} kind={r.kind} onDone={onChange} />)}
      {(r.notes ?? []).length > 0 && (
        <ul className="notes" aria-label="Your messages while it worked">
          {r.notes!.map((n) => <li key={n.id} className={n.taken_at ? 'read' : ''}><span className="me">Y</span><p>{n.text}</p><span className="mute small">{n.taken_at ? 'Read' : 'Reads it next step'}</span></li>)}
        </ul>
      )}
      {(r.status === 'failed' || r.status === 'stopped') && (
        <div className="failed-box" role="alert">
          <p className={r.status === 'failed' ? 'err' : 'mute'}>{r.status === 'stopped' ? 'You stopped this run.' : `This run stopped: ${r.error}`}</p>
          <div className="row-actions">
            {onRetry && <button className="btn primary" onClick={onRetry}><Icon name="redo" />Try again</button>}
            {r.status === 'failed' && !r.steps.some((x) => x.state === 'dismissed') && <button className="btn ghost" onClick={() => dismissRun(r.id).then(() => { toast('Dismissed'); onChange() }, (e) => toast(e.message, 'err'))}>Dismiss</button>}
          </div>
        </div>
      )}
      {answer && <div className="answer"><Md text={answer} caret={live} /></div>}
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
          {r.answer && <button className="btn ghost icon" onClick={() => copy(plain(r.answer!))} aria-label="Copy answer" title="Copy"><Icon name="copy" /></button>}
          {last && onRetry && r.status !== 'failed' && r.status !== 'stopped' && <button className="btn ghost icon" onClick={onRetry} aria-label="Regenerate" title="Ask again"><Icon name="redo" /></button>}
          <Rating r={r} onChange={onChange} />
          {onContinue && r.ran_out && left > 0 && r.status !== 'failed' && r.status !== 'stopped' && <button className="btn foot-continue" onClick={onContinue}><Icon name="arrow" />Continue the plan ({left} left)</button>}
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
  // opening an agent shows its own page; it goes straight to a conversation
  // only while one is working, otherwise you pick
  const working = (threads.data ?? []).find((t) => t.kind === kind && t.status === 'running')
  const current = runId === 'new' ? null : runId ?? working?.id ?? null
  const [poll, setPoll] = useState<number | undefined>(undefined)
  // what you just sent, shown at once while the server catches up
  const [outbox, setOutbox] = useState<{ text: string; files: string[]; after: number } | null>(null)
  const thread = useApi<{ thread_id: number; runs: RunDetail[] }>(current ? `/runs/${current}` : null, poll)
  const runs = (thread.data?.runs ?? []).filter((r) => r.kind === kind)
  const last = runs[runs.length - 1]
  const live = last?.status === 'running'

  // Keep a running run going (it carries on if you open another agent, and the
  // scheduler takes over if this tab closes); refresh when it moves.
  useEffect(() => { if (live && last) driveRun(last.id) }, [live, last?.id])
  const runIds = useRef<number[]>([])
  runIds.current = runs.map((r) => r.id)
  const { reload: reloadThread } = thread, { reload: reloadThreads } = threads, { reload: reloadAgents } = agents
  useEffect(() => onRunTick((id, done) => {
    if (runIds.current.includes(id)) reloadThread()
    // a run can change the agent (a model Groq retired is replaced)
    if (done) { reloadThreads(); reloadAgents() }
  }), [reloadThread, reloadThreads, reloadAgents])
  useEffect(() => { setPoll(live || outbox ? 3000 : undefined) }, [live, outbox])
  // the reply being written, word by word
  const [streamed, setStreamed] = useState('')
  useEffect(() => {
    if (!last) return
    setStreamed(runText(last.id))
    const id = last.id
    return onRunText((rid, t) => { if (rid === id) setStreamed(t) })
  }, [last?.id])

  const home = useHome()
  const need = needs(home, kind)
  const [ask, setAsk] = useState('')
  const [files, setFiles] = useState<{ name: string; text: string }[]>([])
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const send = async (text: string, attach: { name: string; text: string }[] = []) => {
    if (!text.trim()) return
    // while it works, a message goes to the running agent, which reads it before its next step
    if (live && last && !attach.length) {
      setErr(null); setAsk('')
      try { if (await sendNote(last.id, text.trim())) { thread.reload(); return } }
      catch (e) { setErr((e as Error).message); setAsk(text); return }
      // it finished in the meantime: send it as a new message below
    }
    setSending(true); setErr(null)
    setOutbox({ text, files: attach.map((f) => f.name), after: last?.id ?? 0 })
    setAsk(''); setFiles([])
    try {
      const r = await api<{ id: number; resumed?: boolean }>(`/agents/${kind}/runs`, { body: { ask: text, files: attach, thread: thread.data?.thread_id ?? null } })
      // start at once, without waiting for the page to notice the new run
      driveRun(r.id)
      // it picked up the run that stopped, so no new message appears
      if (r.resumed) { setOutbox(null); toast('Picking up where it stopped') }
      const to = `#/agent/${slug}/${thread.data?.thread_id ?? r.id}`
      if (location.hash === to) thread.reload(); else location.hash = to
      threads.reload(); refreshHome()
    } catch (e) {
      // it may have arrived even though the answer was lost: look before offering it again
      const now = await api<{ runs: RunDetail[] }>(`/runs/${thread.data?.thread_id ?? 0}`).catch(() => null)
      if (now?.runs.some((r) => r.id > (last?.id ?? 0) && askParts(r.ask).text === text)) { thread.reload(); threads.reload() }
      else { setErr((e as Error).message); setOutbox(null); setAsk(text); setFiles(attach) }
    }
    setSending(false)
  }
  // the real message has arrived: drop the stand-in
  useEffect(() => { if (outbox && last && last.id > outbox.after) setOutbox(null) }, [last?.id])

  // text files only (CSV, TXT, Markdown, JSON), small enough for the model
  const attach = async (list: FileList | null) => {
    setErr(null)
    for (const f of Array.from(list ?? []).slice(0, 3 - files.length)) {
      if (!/\.(csv|txt|md|json|tsv)$/i.test(f.name) && !f.type.startsWith('text/')) { setErr(`${f.name}: only text files (CSV, TXT, Markdown) can be attached for now.`); continue }
      const text = await f.text()
      if (text.length > 12_000) { setErr(`${f.name} is too long for the agent to read in one go. Attach a shorter part, or import contacts from the Contacts page.`); continue }
      setFiles((x) => [...x, { name: f.name, text }])
    }
    if (picker.current) picker.current.value = ''
  }
  // a run that failed or was stopped carries on from where it was; anything
  // else (or an old run that kept nothing) is asked again
  const retry = async (r: RunDetail) => {
    if (r.status === 'failed' || r.status === 'stopped') {
      try { await api(`/runs/${r.id}/resume`, { body: {} }); toast('Picking up where it stopped'); thread.reload(); refreshHome(); return } catch { /* ask again below */ }
    }
    send(askParts(r.ask).text)
  }
  const stop = async () => {
    if (!last) return
    try { await api(`/runs/${last.id}/stop`, { body: {} }); toast('Stopped') } catch (e) { toast((e as Error).message, 'err') }
    thread.reload(); refreshHome()
  }
  // the box grows with what you type, up to a limit
  const grow = (el: HTMLTextAreaElement) => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 180)}px` }
  useEffect(() => { if (input.current) grow(input.current) }, [ask])
  const edit = (text: string) => { setAsk(text); setTimeout(() => { input.current?.focus(); input.current?.setSelectionRange(text.length, text.length) }, 0) }

  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }) }, [runs.length, last?.steps.length, last?.status, Math.floor(streamed.length / 200), outbox])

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
            {(home?.attention[kind]?.approvals ?? 0) === 0 && home?.attention[kind]?.failedRun && (
              <button className="btn ghost" onClick={() => dismissRun(home!.attention[kind].failedRun!).then(() => toast('Dismissed'), (e) => toast(e.message, 'err'))}>Dismiss</button>
            )}
            <a className="review" href={(home?.attention[kind]?.approvals ?? 0) > 0 ? '#/inbox' : `#/agent/${slug}/${home?.attention[kind]?.failedRun ?? ''}`}
              onClick={() => { if ((home?.attention[kind]?.approvals ?? 0) === 0) setTimeout(() => end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), 300) }}>Review<Icon name="chevron" /></a>
          </div>
        )}

        {(threads.error || thread.error) && <p className="err" role="alert">{threads.error ?? thread.error}</p>}
        {fresh && threads.data && !outbox && (
          <div className="starters">
            <p className="group-name">Try asking</p>
            {STARTERS[kind].map((s) => <button key={s} className="starter" onClick={() => send(s)} disabled={sending}><Icon name="up" />{s}</button>)}
          </div>
        )}
        {fresh && !outbox && (threads.data ?? []).filter((t) => t.kind === kind).length > 0 && (
          <div className="recent-convos">
            <p className="group-name">Recent conversations</p>
            <ul>
              {(threads.data ?? []).filter((t) => t.kind === kind).slice(0, 6).map((t) => (
                <li key={t.id}>
                  <a href={`#/agent/${slug}/${t.id}`} className="recent-row">
                    <span className={`dot-s ${t.status}`} aria-hidden="true" />
                    <span className="grow ell">{t.ask.split('\n\n<<file ')[0]}</span>
                    <span className="mute small">{t.status === 'running' ? 'Working' : t.status === 'waiting' ? 'Needs you' : t.status === 'failed' ? 'Stopped' : ''}</span>
                    <time className="mute small">{ago(t.last_at)}</time>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {runs.map((r, i) => {
          const isLast = i === runs.length - 1
          return <RunView key={r.id} r={r} a={a} modelOf={modelOf} live={r.status === 'running'} streamed={isLast ? streamed : ''} last={isLast} onChange={() => { thread.reload(); refreshHome() }}
            onContinue={isLast ? () => send('Carry on with the plan from where you stopped. Do the remaining steps.') : undefined}
            onRetry={isLast ? () => retry(r) : undefined} onEdit={isLast ? edit : undefined} />
        })}
        {outbox && (
          <div className="run sending">
            <div className="you"><span className="me">Y</span><b>You</b><span className="mute small">sending…</span></div>
            <div className="ask"><p>{outbox.text}</p>{outbox.files.length > 0 && <div className="file-chips">{outbox.files.map((f) => <span key={f} className="file-chip"><Icon name="file" />{f}</span>)}</div>}</div>
            <div className="by"><Bilnion agent={a} size={20} mood="curious" look={{ x: 0, y: 0 }} /><b>{a.name}</b><span className="thinking mute small">Getting started</span></div>
          </div>
        )}
        <div ref={end} className="thread-end" />

        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(ask, live ? [] : files) }}>
          {files.length > 0 && <div className="file-chips in-composer">{files.map((f, i) => <span key={i} className="file-chip"><Icon name="file" />{f.name}<button type="button" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}><Icon name="x" /></button></span>)}</div>}
          <div className="composer-row">
            <input ref={picker} type="file" accept=".csv,.txt,.md,.json,.tsv,text/*" multiple hidden onChange={(e) => attach(e.target.files)} />
            <button type="button" className="attach" onClick={() => picker.current?.click()} disabled={live || files.length >= 3} aria-label="Attach a file" title="Attach a text or CSV file"><Icon name="clip" /></button>
            <textarea ref={input} rows={1} value={ask} onChange={(e) => { setAsk(e.target.value); grow(e.target) }} aria-label={`Message ${a.name}`} disabled={sending}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(ask, live ? [] : files) } }}
              placeholder={live ? `Tell ${a.name} something while it works…` : fresh ? `Ask ${a.name} to do something…` : `Reply to ${a.name}…`} />
            {live && <button type="button" className="send stop" onClick={stop} aria-label="Stop" title="Stop"><Icon name="stop" /></button>}
            {(!live || ask.trim()) && <button className="send" disabled={sending || !ask.trim()} aria-label={live ? `Send to ${a.name} while it works` : 'Send'} title={live ? 'It reads this before its next step' : undefined}><Icon name="up" /></button>}
          </div>
        </form>
        {(err || saveErr) && <p className="err composer-err" role="alert">{err ?? saveErr}</p>}
        </div>
      </section>
      {panel && (agent ? <Panel agent={agent} save={save} kind={kind} runs={threads.data} current={thread.data?.thread_id ?? null} /> : <aside className="panel" aria-busy="true" />)}
      {panel && <div className="panel-scrim" onClick={togglePanel} aria-hidden="true" />}
    </div>
  )
}
