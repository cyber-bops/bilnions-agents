import { MODELS } from './config'
import { BILNIONS, Bilnion } from './Bilnion'
import { useApi } from './api'

type U = { days: number; byAgent: { kind: string; runs: number; failed: number; tokens_in: number; tokens_out: number }[]; byDay: { day: string; runs: number; tokens: number }[] }
type R = { kind: string; model: string; tokens_in: number; tokens_out: number }[]

// What the agents use, from the run log: tokens by day, by model and by agent.
export function Usage() {
  const q = useApi<U>('/usage?days=30')
  const runs = useApi<R>('/runs?limit=200').data
  const u = q.data
  const total = u?.byAgent.reduce((n, a) => n + a.tokens_in + a.tokens_out, 0) ?? 0
  // last 30 days, one point per day, zero where nothing ran
  const days = Array.from({ length: 30 }, (_, i) => { const d = new Date(Date.now() - (29 - i) * 86_400_000); return d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }) })
  const pts = days.map((d) => u?.byDay.find((x) => x.day === d)?.tokens ?? 0)
  const max = Math.max(1, ...pts)
  const path = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i / 29) * 400} ${112 - (v / max) * 100}`).join(' ')
  const byModel = (id: string) => (runs ?? []).filter((r) => r.model === id).reduce((n, r) => n + (r.tokens_in ?? 0) + (r.tokens_out ?? 0), 0)
  return (
    <div className="usage">
      <h1>Usage</h1>
      <p className="about">What the agents use on AI, which models and which agents. Groq’s free tier covers it today.</p>
      {q.error && <p className="err" role="alert">{q.error}</p>}
      <div className="ugrid">
        <section className="card">
          <header><h2>Tokens</h2><span className="mute">Last 30 days · {total.toLocaleString()}</span></header>
          <div className={`emptychart line${total ? ' has' : ''}`}>
            <svg viewBox="0 0 400 120" preserveAspectRatio="none" aria-label={`Tokens per day, last 30 days: ${total.toLocaleString()} in all`} role="img"><path d={total ? path : 'M0 110H400'} /></svg>
            {!total && <p>No runs yet</p>}
          </div>
        </section>
        <section className="card">
          <header><h2>Models</h2><span className="mute">Groq · tokens, last 200 runs</span></header>
          <ul className="mlist">
            {MODELS.map((m) => <li key={m.id}><span className="spark" aria-hidden="true" /><span>{m.name}</span><b>{byModel(m.id).toLocaleString()}</b></li>)}
          </ul>
        </section>
        <section className="card wide">
          <header><h2>Agents</h2><span className="mute">Runs, last 30 days</span></header>
          <ul className="adopt">
            {BILNIONS.map((b) => {
              const a = u?.byAgent.find((x) => x.kind === b.kind)
              return <li key={b.kind}><Bilnion agent={b} size={40} mood={a?.runs ? 'happy' : 'sleepy'} look={{ x: 0, y: 0 }} /><b>{b.name}</b><span className="mute">{a ? `${a.runs} ${a.runs === 1 ? 'run' : 'runs'}${a.failed ? ` · ${a.failed} failed` : ''}` : '0 runs'}</span></li>
            })}
          </ul>
        </section>
      </div>
    </div>
  )
}
