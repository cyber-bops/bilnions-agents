import { useEffect, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { SETUP, type Artifact, type Step } from './runs'

const STEP_ICON: Record<Step['icon'], JSX.Element> = {
  search: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.2-4.2" /></>,
  mail: <><rect x="3.5" y="6" width="17" height="12" rx="2" /><path d="m4 7 8 6 8-6" /></>,
  chart: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  check: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
}

function Bars({ a }: { a: Extract<Artifact, { type: 'bars' }> }) {
  const max = Math.max(...a.bars.map((b) => b.value))
  return (
    <div className="bars" role="img" aria-label={`${a.title}: ${a.bars.map((b) => `${b.label} ${b.value}`).join(', ')}`}>
      {a.bars.map((b) => (
        <div key={b.label} className="bar">
          <span className="v">{b.value}</span>
          <span className="col" style={{ height: `${(b.value / max) * 100}%` }} />
          <span className="l">{b.label}</span>
        </div>
      ))}
    </div>
  )
}

export function AgentScreen({ kind }: { kind: Kind }) {
  const a = BILNIONS.find((b) => b.kind === kind)!
  const s = SETUP[kind]
  const r = s.run
  const [mood, setMood] = useState<Mood>('happy')
  useEffect(() => {
    const moods: Mood[] = ['calm', 'calm', 'curious', 'happy', 'calm']
    let n = 0
    const t = window.setInterval(() => setMood(moods[n++ % moods.length]), 2600)
    return () => window.clearInterval(t)
  }, [kind])

  return (
    <section className="agent" key={kind}>
      <header className="agent-head">
        <div className="agent-title">
          <Bilnion agent={a} size={44} mood={mood} />
          <h1>{a.name}</h1>
          <span className="role">{a.role}</span>
        </div>
        <p className="about">{a.about}</p>
        <div className="chips">
          <span className="chip"><span className="spark" aria-hidden="true" />{s.model}<span className="via">Groq</span></span>
          <span className="chip">{s.connectors.join(' · ')}</span>
        </div>
      </header>

      <div className="run">
        <p className="example">Example run · the agent isn’t connected yet</p>
        <div className="you"><span className="me">Y</span><b>You</b></div>
        <p className="ask">{r.ask}</p>

        <div className="by"><Bilnion agent={a} size={20} mood="calm" look={{ x: 0, y: 0 }} /><b>{a.name}</b></div>
        <ol className="steps">
          {r.steps.map((st, i) => (
            <li key={i} className={st.state ?? 'done'} style={{ animationDelay: `${150 + i * 220}ms` }}>
              <svg viewBox="0 0 24 24" aria-hidden="true">{STEP_ICON[st.icon]}</svg>{st.text}
              {st.state === 'waiting' && <em>Waiting for you</em>}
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
        <button disabled aria-label="Send"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg></button>
      </form>
    </section>
  )
}
