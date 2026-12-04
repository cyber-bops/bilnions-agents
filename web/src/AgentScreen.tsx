import { useEffect, useRef, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { SETUP, ATTENTION, type Artifact } from './runs'
import { CONFIG, MODELS, type Config, type Connector } from './config'
import { Icon } from './icons'

function Bars({ a }: { a: Extract<Artifact, { type: 'bars' }> }) {
  const max = Math.max(...a.bars.map((b) => b.value))
  return (
    <div className="bars" role="img" aria-label={`${a.title}: ${a.bars.map((b) => `${b.label} ${b.value}`).join(', ')}`}>
      {a.bars.map((b) => (
        <div key={b.label} className={`bar${b.value === max ? ' peak' : ''}`}>
          <span className="v">{b.value}</span>
          <span className="col" style={{ height: `${(b.value / max) * 100}%` }} />
          <span className="l">{b.label}</span>
        </div>
      ))}
    </div>
  )
}

export function Dot({ c, size = 34 }: { c: Connector; size?: number }) {
  return <span className="cdot" style={{ width: size, height: size, color: c.tint }} title={c.name}><Icon name={c.glyph} /></span>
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

function ModelPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', click)
    return () => document.removeEventListener('mousedown', click)
  }, [open])
  const m = MODELS.find((x) => x.id === value) ?? MODELS[0]
  return (
    <div className="picker" ref={box}>
      <button className="pick" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open}>
        <span className="spark" aria-hidden="true" /><span><b>{m.label}</b> <span className="mute">({m.name})</span></span><Icon name="chevron" className="ic end" />
      </button>
      {open && (
        <ul className="pick-list" role="listbox" aria-label="Model">
          {MODELS.map((x) => (
            <li key={x.id} role="option" aria-selected={x.id === value} tabIndex={0}
              onClick={() => { onChange(x.id); setOpen(false) }} onKeyDown={(e) => { if (e.key === 'Enter') { onChange(x.id); setOpen(false) } }}>
              <b>{x.label}</b><span className="mute">{x.name} · Groq</span>{x.id === value && <Icon name="check" className="ic tick" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Panel({ cfg, set }: { cfg: Config; set: (c: Partial<Config>) => void }) {
  const [tab, setTab] = useState<'agent' | 'settings'>('agent')
  return (
    <aside className="panel">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'agent'} className={tab === 'agent' ? 'on' : ''} onClick={() => setTab('agent')}>Agent</button>
        <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>Settings</button>
      </div>
      {tab === 'agent' ? (
        <>
          <Fold title="Model">
            <ModelPicker value={cfg.model} onChange={(model) => set({ model })} />
            <textarea className="instr" placeholder="Add instructions for the agent…" value={cfg.instructions} onChange={(e) => set({ instructions: e.target.value })} rows={3} />
          </Fold>
          <Fold title="Connectors" count={cfg.connectors.length}>
            <ul className="rows">
              {cfg.connectors.map((c) => (
                <li key={c.name}><Dot c={c} size={28} /><span>{c.name}</span><Icon name="check" className="ic ok" /></li>
              ))}
              <li className="more"><span className="cdot add" style={{ width: 28, height: 28 }}><Icon name="plus" /></span><span>Add a connector</span><Icon name="chevron" className="ic" /></li>
            </ul>
          </Fold>
          <Fold title="Skills" count={cfg.skills.length}>
            <ul className="rows skills">
              {cfg.skills.map((s) => <li key={s.name}><Icon name={s.icon} className="ic sk" /><span>{s.name}</span></li>)}
            </ul>
          </Fold>
        </>
      ) : (
        <div className="settings">
          <label className="row">
            <span><b>Ask me before sending</b><small>Every email and post waits for your approval.</small></span>
            <input type="checkbox" className="switch" checked={cfg.approvals} onChange={(e) => set({ approvals: e.target.checked })} />
          </label>
          <label className="field"><b>Runs</b>
            <select value={cfg.schedule} onChange={(e) => set({ schedule: e.target.value })}>
              {['Every day at 07:00', 'Every day at 09:00', 'Weekdays at 08:30', 'Mondays at 10:00', 'Only when I ask'].map((o) => <option key={o}>{o}</option>)}
            </select>
          </label>
          <label className="field"><b>Daily limit</b>
            <span className="num"><input type="number" min={0} max={500} value={cfg.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} /> actions a day</span>
          </label>
          <p className="note">Settings are kept on this page until the agent backend is live.</p>
        </div>
      )}
    </aside>
  )
}

export function AgentScreen({ kind }: { kind: Kind }) {
  const a = BILNIONS.find((b) => b.kind === kind)!
  const r = SETUP[kind].run
  const [cfg, setCfg] = useState<Config>(CONFIG[kind])
  useEffect(() => setCfg(CONFIG[kind]), [kind])
  const set = (c: Partial<Config>) => setCfg((p) => { const n = { ...p, ...c }; CONFIG[kind] = n; return n })
  const [mood, setMood] = useState<Mood>('happy')
  useEffect(() => {
    const moods: Mood[] = ['calm', 'calm', 'curious', 'happy', 'calm']
    let n = 0
    const t = window.setInterval(() => setMood(moods[n++ % moods.length]), 2600)
    return () => window.clearInterval(t)
  }, [kind])
  const model = MODELS.find((m) => m.id === cfg.model) ?? MODELS[0]

  return (
    <div className="workspace" key={kind}>
      <section className="chat">
        <div className="thread">
        <div className="hero">
          <Bilnion agent={a} size={72} mood={mood} />
          <h1>{a.name}</h1>
          <p className="about">{a.about}</p>
          <div className="dots">
            {cfg.connectors.slice(0, 5).map((c) => <Dot key={c.name} c={c} />)}
            {cfg.connectors.length > 5 && <span className="cdot more" style={{ width: 34, height: 34 }}>+{cfg.connectors.length - 5}</span>}
          </div>
        </div>

        {ATTENTION[kind].count > 0 && (
          <div className="attention" role="status">
            <span className="pulse" aria-hidden="true" />
            <div><b>Needs your attention</b>{ATTENTION[kind].items.map((t) => <span key={t}>{t}</span>)}</div>
            <button className="review">Review<Icon name="chevron" /></button>
          </div>
        )}

        <div className="run">
          <p className="example"><Icon name="info" />Example run. Real runs appear here once the agent is connected.</p>
          <div className="you"><span className="me">Y</span><b>You</b></div>
          <p className="ask">{r.ask}</p>
          <div className="by"><Bilnion agent={a} size={20} mood="calm" look={{ x: 0, y: 0 }} /><b>{a.name}</b><span className="mute small">{model.label} · {model.name}</span></div>
          <ol className="steps">
            {r.steps.map((st, i) => (
              <li key={i} className={st.state ?? 'done'} style={{ animationDelay: `${150 + i * 220}ms` }}>
                <Icon name={st.icon} />{st.text}{st.state === 'waiting' && <em>Waiting for you</em>}
              </li>
            ))}
          </ol>
          <div className="answer" style={{ animationDelay: `${300 + r.steps.length * 220}ms` }}>
            <p className="lead">{r.lead}</p>
            {r.points.map((p) => <p key={p.label}><b>{p.label}:</b> {p.text}</p>)}
          </div>
          <figure className="artifact" style={{ animationDelay: `${450 + r.steps.length * 220}ms` }}>
            <figcaption>{r.artifact.title}</figcaption>
            {r.artifact.type === 'bars' ? <Bars a={r.artifact} /> : (
              <table>
                <thead><tr>{r.artifact.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{r.artifact.rows.map((row, i) => <tr key={i}>{row.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
              </table>
            )}
          </figure>
        </div>

        <form className="composer" onSubmit={(e) => e.preventDefault()}>
          <input disabled placeholder={`Ask ${a.name} to do something… (available once the agent is connected)`} aria-label={`Message ${a.name}`} />
          <button disabled aria-label="Send"><Icon name="up" /></button>
        </form>
        </div>
      </section>
      <Panel cfg={cfg} set={set} />
    </div>
  )
}
