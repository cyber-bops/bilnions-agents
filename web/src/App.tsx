import { useEffect, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { Crew } from './Crew'
import { AgentScreen } from './AgentScreen'
import { AccountMenu } from './AccountMenu'
import { Usage } from './Usage'
import { DEPARTMENTS } from './config'
import { Icon } from './icons'
import { ATTENTION } from './runs'

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 48 48" aria-label="Zome Agents">
      <path d="M25.5 4.2c10.6.6 18.6 9.4 18.3 20.4-.3 10.9-9.6 19.6-20.6 19.2C12.5 43.4 4 34.4 4.3 23.6 4.6 12.5 14.4 3.6 25.5 4.2z" />
    </svg>
  )
}

// The screen is kept in the address (#/agent/scout, #/usage), so a refresh
// or a shared link opens the same place.
type Screen = { page: 'home' } | { page: 'usage' } | { page: 'agent'; kind: Kind } | { page: 'moods' }

function read(): Screen {
  const m = location.hash.match(/^#\/agent\/(\w+)/)
  const a = m && BILNIONS.find((b) => b.name.toLowerCase() === m[1])
  if (a) return { page: 'agent', kind: a.kind }
  if (location.hash === '#/usage') return { page: 'usage' }
  if (import.meta.env.DEV && location.hash === '#/moods') return { page: 'moods' }
  return { page: 'home' }
}

const slug = (k: Kind) => BILNIONS.find((b) => b.kind === k)!.name.toLowerCase()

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
          <Crew open={open} onOpen={(k) => go(`#/agent/${slug(k)}`)} />
        </nav>
        <AccountMenu />
      </header>
      <aside className="side">
        <button className="newchat" onClick={() => go(`#/agent/${slug(open ?? 'dome')}`)}><Icon name="plus" />New chat</button>
        <button className={`item${screen.page === 'home' ? ' on' : ''}`} onClick={() => go('#/')}><Icon name="home" />Home</button>
        <button className={`item${screen.page === 'usage' ? ' on' : ''}`} onClick={() => go('#/usage')}><Icon name="usage" />Usage</button>
        {DEPARTMENTS.map((d) => (
          <div key={d.name} className="group">
            <p className="group-name">{d.name}</p>
            {d.kinds.map((k) => {
              const a = BILNIONS.find((b) => b.kind === k)!
              return (
                <button key={k} className={`item agent-item${open === k ? ' on' : ''}`} onClick={() => go(`#/agent/${slug(k)}`)}>
                  <Bilnion agent={a} size={20} mood="calm" look={{ x: 0, y: 0 }} />{a.name}
                  {ATTENTION[k].count > 0 && <span className="side-badge" aria-label={`${ATTENTION[k].count} waiting for you`}>{ATTENTION[k].count}</span>}
                </button>
              )
            })}
          </div>
        ))}
      </aside>
      <main className="main">
        {screen.page === 'agent' && <AgentScreen kind={screen.kind} />}
        {screen.page === 'usage' && <Usage />}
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
