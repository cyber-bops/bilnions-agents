import { useEffect, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { Crew } from './Crew'
import { AccountMenu } from './AccountMenu'

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 48 48" aria-label="Zome Agents">
      <path d="M25.5 4.2c10.6.6 18.6 9.4 18.3 20.4-.3 10.9-9.6 19.6-20.6 19.2C12.5 43.4 4 34.4 4.3 23.6 4.6 12.5 14.4 3.6 25.5 4.2z" />
    </svg>
  )
}

const HomeIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" /></svg>
)
const PlusIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>
)

// The screen is kept in the address (#/agent/scout), so a refresh or a shared
// link opens the same agent.
type Screen = { page: 'home' } | { page: 'another' } | { page: 'agent'; kind: Kind } | { page: 'moods' }

function read(): Screen {
  const m = location.hash.match(/^#\/agent\/(\w+)/)
  const a = m && BILNIONS.find((b) => b.name.toLowerCase() === m[1])
  if (a) return { page: 'agent', kind: a.kind }
  if (location.hash === '#/another') return { page: 'another' }
  if (import.meta.env.DEV && location.hash === '#/moods') return { page: 'moods' }
  return { page: 'home' }
}

function AgentScreen({ kind }: { kind: Kind }) {
  const a = BILNIONS.find((b) => b.kind === kind)!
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
        <Bilnion agent={a} size={96} mood={mood} />
        <div>
          <p className="eyebrow">{a.role}</p>
          <h1>{a.name}</h1>
          <p className="about">{a.about}</p>
        </div>
        <span className="status"><i />Idle</span>
      </header>
      <div className="agent-body">
        <h2>Actions</h2>
        <div className="empty">
          <p className="empty-title">No actions yet</p>
          <p>When {a.name} starts working, each step it takes shows up here, newest first.</p>
        </div>
      </div>
    </section>
  )
}

export default function App() {
  const [screen, setScreen] = useState<Screen>(read)
  useEffect(() => {
    const on = () => setScreen(read())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const go = (hash: string) => { location.hash = hash }
  const open = screen.page === 'agent' ? screen.kind : null

  return (
    <div className="shell">
      <header className="top">
        <div className="brand"><Logo /></div>
        <nav className="crew" aria-label="Bilnions">
          <Crew open={open} onOpen={(k) => go(`#/agent/${BILNIONS.find((b) => b.kind === k)!.name.toLowerCase()}`)} />
        </nav>
        <AccountMenu />
      </header>
      <aside className="side">
        <button className={`item${screen.page === 'home' ? ' on' : ''}`} onClick={() => go('#/')}><HomeIcon />Home</button>
        <button className={`item${screen.page === 'another' ? ' on' : ''}`} onClick={() => go('#/another')}><PlusIcon />Another</button>
      </aside>
      <main className="main">
        {screen.page === 'agent' && <AgentScreen kind={screen.kind} />}
        {import.meta.env.DEV && screen.page === 'moods' && (
          <div className="moods">
            {BILNIONS.map((b) => (
              <div key={b.kind} className="mood-row">
                {(['calm', 'happy', 'curious', 'surprised', 'sleepy', 'sad', 'love'] as Mood[]).map((m) => (
                  <figure key={m}><Bilnion agent={b} size={72} mood={m} look={{ x: 0, y: 0 }} /><figcaption>{m}</figcaption></figure>
                ))}
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
