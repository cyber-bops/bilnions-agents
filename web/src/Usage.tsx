import { MODELS } from './config'
import { BILNIONS, Bilnion } from './Bilnion'
import { useApi } from './api'
import { Page } from './pages'

type Speed = { kind?: string; n: number; p50: number; p90: number; p99: number }
type Drafts = { kind: string; as_written: number; edited: number; declined: number; waiting: number }
type U = { days: number; byAgent: { kind: string; runs: number; failed: number; tokens_in: number; tokens_out: number }[]; byDay: { day: string; runs: number; tokens: number }[]; speed?: { all: Speed | null; byAgent: Speed[] }; drafts?: Drafts[] }

const secs = (n: number) => (n < 10 ? `${n.toFixed(1)}s` : n < 90 ? `${Math.round(n)}s` : `${Math.floor(n / 60)}m ${Math.round(n % 60)}s`)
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
    <Page title="Usage">
    <div className="usage">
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
        <section className="card">
          <header><h2>Speed</h2><span className="mute">From your message to the first step</span></header>
          {u?.speed?.all ? (
            <>
              <div className="speed-big">
                <div><b>{secs(u.speed.all.p50)}</b><span>Typical</span></div>
                <div><b>{secs(u.speed.all.p90)}</b><span>9 in 10 start within</span></div>
                <div><b>{secs(u.speed.all.p99)}</b><span>Slowest 1%</span></div>
              </div>
              <ul className="speed-list">
                {BILNIONS.map((b) => { const x = u.speed!.byAgent.find((y) => y.kind === b.kind); return x ? <li key={b.kind}><Bilnion agent={b} size={22} look={{ x: 0, y: 0 }} /><span>{b.name}</span><span className="mute">{x.n} {x.n === 1 ? 'run' : 'runs'}</span><b>{secs(x.p50)}</b></li> : null })}
              </ul>
            </>
          ) : <p className="mute small empty-note">Shown once you have asked an agent something.</p>}
        </section>
        <section className="card">
          <header><h2>Drafts</h2><span className="mute">What you did with each one</span></header>
          {(u?.drafts ?? []).some((x) => x.as_written + x.edited + x.declined > 0) ? (
            <>
              <ul className="quality">
                {BILNIONS.map((b) => {
                  const x = u!.drafts!.find((y) => y.kind === b.kind)
                  const n = x ? x.as_written + x.edited + x.declined : 0
                  if (!x || !n) return null
                  const pct = (v: number) => `${(v / n) * 100}%`
                  return (
                    <li key={b.kind}>
                      <div className="q-head"><Bilnion agent={b} size={22} look={{ x: 0, y: 0 }} /><span>{b.name}</span><b>{Math.round((x.as_written / n) * 100)}%</b><span className="mute small">sent as written</span></div>
                      <div className="q-bar" role="img" aria-label={`${x.as_written} sent as written, ${x.edited} edited, ${x.declined} declined`}>
                        <i className="w" style={{ width: pct(x.as_written) }} /><i className="e" style={{ width: pct(x.edited) }} /><i className="d" style={{ width: pct(x.declined) }} />
                      </div>
                      <p className="mute small">{x.as_written} as written · {x.edited} edited · {x.declined} declined{x.waiting ? ` · ${x.waiting} waiting` : ''}</p>
                    </li>
                  )
                })}
              </ul>
              <p className="q-key mute small"><i className="w" />As written<i className="e" />Edited<i className="d" />Declined</p>
            </>
          ) : <p className="mute small empty-note">Shown once you approve or decline drafts.</p>}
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
    </Page>
  )
}
