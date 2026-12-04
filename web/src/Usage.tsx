import { MODELS } from './config'
import { BILNIONS, Bilnion } from './Bilnion'

// AI usage, as in Gumloop's AI Spend view. Nothing has run yet, so every panel
// shows its empty state; the figures fill in from the backend's run log.
export function Usage() {
  return (
    <div className="usage">
      <h1>Usage</h1>
      <p className="about">What the agents spend on AI, which models they use and who uses them.</p>
      <div className="ugrid">
        <section className="card">
          <header><h2>AI spend</h2><span className="mute">Last 30 days · 0 tokens</span></header>
          <div className="emptychart line"><svg viewBox="0 0 400 120" preserveAspectRatio="none" aria-hidden="true"><path d="M0 110H400" /></svg><p>No runs yet</p></div>
        </section>
        <section className="card">
          <header><h2>Models</h2><span className="mute">Groq</span></header>
          <ul className="mlist">
            {MODELS.map((m) => <li key={m.id}><span className="spark" aria-hidden="true" /><span>{m.name}</span><b>0</b></li>)}
          </ul>
        </section>
        <section className="card wide">
          <header><h2>Agents</h2><span className="mute">Tasks this month</span></header>
          <ul className="adopt">
            {BILNIONS.map((b) => <li key={b.kind}><Bilnion agent={b} size={40} mood="sleepy" look={{ x: 0, y: 0 }} /><b>{b.name}</b><span className="mute">0 tasks</span></li>)}
          </ul>
        </section>
      </div>
    </div>
  )
}
