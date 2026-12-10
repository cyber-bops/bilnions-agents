import { useEffect, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { Crew } from './Crew'
import { AgentScreen } from './AgentScreen'
import { AccountMenu } from './AccountMenu'
import { Meetings } from './Meetings'
import { Home, Inbox, Mail, Contacts, Settings, Knowledge, Activity } from './pages'
import { Icon } from './icons'
import { SignIn } from './SignIn'
import { api, useHome, needs, whenSignedOut } from './api'
import { Toaster, Palette, AgentPicker, type Place } from './ui'

// The Bilnions mark: an ink tile with a Bilnion's eyes.
function Logo() {
  return (
    <svg className="logo" viewBox="0 0 64 64" aria-label="Bilnions">
      <rect x="4" y="4" width="56" height="56" rx="18" fill="#0A0A0B" />
      <rect x="21.5" y="22" width="7" height="16" rx="3.5" fill="#fff" />
      <rect x="35.5" y="22" width="7" height="16" rx="3.5" fill="#fff" />
    </svg>
  )
}

// The navigation: the agents first (they are the product), then seven places.
// Pages with more than one view carry tabs (#/settings/usage).
const NAV = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'inbox', label: 'Inbox', icon: 'inbox' },
  { id: 'mail', label: 'Mail', icon: 'mail' },
  { id: 'contacts', label: 'Contacts', icon: 'users' },
  { id: 'meetings', label: 'Meetings', icon: 'calendar' },
  { id: 'activity', label: 'Activity', icon: 'runs' },
  { id: 'knowledge', label: 'Knowledge', icon: 'book' },
  { id: 'settings', label: 'Settings', icon: 'gear' },
] as const
type PageId = (typeof NAV)[number]['id']
const PAGES = NAV.map((i) => i.id) as readonly string[]
// old addresses still open the right place
const MOVED: Record<string, string> = { runs: 'activity/runs', schedules: 'activity/schedules', briefings: 'activity/briefings', skills: 'knowledge/skills', connectors: 'settings/connectors', usage: 'settings/usage' }

// The screen is kept in the address (#/inbox, #/agent/scout), so a refresh
// or a shared link opens the same place.
type Screen = { page: PageId; tab?: string } | { page: 'agent'; kind: Kind; run: number | 'new' | null } | { page: 'moods' }

function read(): Screen {
  const m = location.hash.match(/^#\/agent\/(\w+)(?:\/(\d+|new))?/)
  const a = m && BILNIONS.find((b) => b.name.toLowerCase() === m[1])
  if (a) return { page: 'agent', kind: a.kind, run: m[2] === 'new' ? 'new' : m[2] ? Number(m[2]) : null }
  let path = location.hash.replace(/^#\/?/, '')
  const [first] = path.split('/')
  if (MOVED[first]) path = MOVED[first]
  const [p, tab] = path.split('/')
  if (PAGES.includes(p)) return { page: p as PageId, tab }
  if (import.meta.env.DEV && p === 'moods') return { page: 'moods' }
  return { page: 'home' }
}

const slug = (k: Kind) => BILNIONS.find((b) => b.kind === k)!.name.toLowerCase()

// Signed in or not decides what shows; any 401 from the API signs out.
export default function App() {
  const [me, setMe] = useState<{ email: string } | null | undefined>(undefined)
  useEffect(() => {
    whenSignedOut(() => setMe(null))
    api<{ email: string }>('/me').then(setMe, () => setMe(null))
  }, [])
  if (me === undefined) return <div className="boot" aria-busy="true" />
  if (me === null) return <SignIn onIn={() => api<{ email: string }>('/me').then(setMe, () => setMe(null))} />
  return <Dashboard email={me.email} onSignOut={async () => { await api('/auth/logout', { body: {} }).catch(() => {}); setMe(null) }} />
}

function Dashboard({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const home = useHome()
  const waiting = home?.stats.waiting ?? 0
  const [palette, setPalette] = useState(false)
  const [picking, setPicking] = useState(false)
  // on a phone the sidebar slides in; any navigation closes it
  const [side, setSide] = useState(false)
  // the sidebar can shrink to icons; the choice is remembered on this device
  const [slim, setSlim] = useState(() => { try { return localStorage.getItem('bilnions.slim') === '1' } catch { return false } })
  const toggleSlim = () => setSlim((v) => { try { localStorage.setItem('bilnions.slim', v ? '0' : '1') } catch { /* private mode */ } return !v })
  useEffect(() => { const close = () => setSide(false); window.addEventListener('hashchange', close); return () => window.removeEventListener('hashchange', close) }, [])
  // ⌘K opens the switcher; N, outside a text box, starts a new chat
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p) }
      else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); setPicking(true) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const places: Place[] = [
    ...BILNIONS.map((b) => ({ id: `chat-${b.kind}`, label: `New chat with ${b.name}`, icon: 'plus', hash: `#/agent/${slug(b.kind)}/new`, group: 'Start', kind: b.kind, hint: b.role })),
    ...BILNIONS.map((b) => ({ id: `open-${b.kind}`, label: b.name, icon: 'runs', hash: `#/agent/${slug(b.kind)}`, group: 'Agents', kind: b.kind, hint: b.role })),
    ...NAV.map((i) => ({ id: i.id, label: i.label, icon: i.icon, hash: `#/${i.id}`, group: 'Pages' })),
    ...[['activity/runs', 'Runs'], ['activity/schedules', 'Schedules'], ['activity/briefings', 'Briefings'], ['knowledge/skills', 'Skills'], ['knowledge/decisions', 'Decisions'], ['settings/agents', 'Agent settings'], ['settings/connectors', 'Connectors'], ['settings/usage', 'Usage']].map(([h, label]) => ({ id: h, label, icon: 'arrow', hash: `#/${h}`, group: 'Pages' })),
  ]
  const [screen, setScreen] = useState<Screen>(read)
  useEffect(() => {
    const on = () => setScreen(read())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const go = (hash: string) => { location.hash = hash }
  const open = screen.page === 'agent' ? screen.kind : null

  const running = (k: Kind) => (home?.recent ?? []).some((r) => r.kind === k && r.status === 'running')
  return (
    <div className={`shell${slim ? ' slim' : ''}`}>
      {/* phones only: the crew across the top */}
      <header className="top">
        <div className="brand"><Logo /></div>
        <nav className="crew" aria-label="Agents"><Crew open={open} onOpen={(k) => go(`#/agent/${slug(k)}`)} /></nav>
        <div className="top-right"><AccountMenu email={email} onSignOut={onSignOut} /></div>
      </header>
      {side && <div className="side-scrim" onClick={() => setSide(false)} aria-hidden="true" />}
      <aside className={`side${side ? ' open' : ''}`}>
        <div className="side-head">
          <Logo /><span className="brand-name">Zome</span>
          <span className="grow" />
          <button className="icon-btn slim-btn" onClick={toggleSlim} aria-label={slim ? 'Expand sidebar' : 'Collapse sidebar'} title={slim ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={slim}><Icon name="sidebar" /></button>
        </div>
        <div className="newchat-wrap"><AgentPicker open={picking} onClose={() => setPicking(false)} onPick={(k) => { setPicking(false); go(`#/agent/${slug(k)}/new`) }} /></div>
        <button className="item side-new" onClick={() => setPicking((p) => !p)} title="New chat (N)" aria-haspopup="menu" aria-expanded={picking}><Icon name="plus" /><span className="lbl">New chat</span><kbd>N</kbd></button>
        <button className="side-search" onClick={() => setPalette(true)} title="Search (⌘K)"><Icon name="search" /><span>Search</span><kbd>⌘K</kbd></button>
        <nav className="nav" aria-label="Agents">
          {BILNIONS.map((b) => {
            const n = needs(home, b.kind)
            const on = open === b.kind
            return (
              <button key={b.kind} className={`item agent-item${on ? ' on' : ''}`} onClick={() => go(`#/agent/${slug(b.kind)}`)} aria-current={on ? 'page' : undefined} title={b.name}>
                <Bilnion agent={b} size={20} mood={running(b.kind) ? 'happy' : 'calm'} look={{ x: 0, y: 0 }} />
                <span className="nm">{b.name}</span>
                {n > 0 ? <span className="count">{n}</span> : running(b.kind) ? <span className="live-dot" aria-label="Working" /> : null}
              </button>
            )
          })}
        </nav>
        <nav className="nav" aria-label="Pages">
          {NAV.map((i) => (
            <button key={i.id} className={`item${screen.page === i.id ? ' on' : ''}`} onClick={() => go(`#/${i.id}`)} aria-current={screen.page === i.id ? 'page' : undefined} title={i.label}>
              <Icon name={i.icon} /><span className="lbl">{i.label}</span>
              {i.id === 'inbox' && waiting > 0 && <span className="count">{waiting}</span>}
            </button>
          ))}
        </nav>
        <div className="side-foot"><AccountMenu email={email} onSignOut={onSignOut} /></div>
      </aside>
      {/* phones: the main places at the bottom, within thumb's reach */}
      <nav className="tabbar" aria-label="Main">
        <button className={screen.page === 'home' ? 'on' : ''} onClick={() => go('#/home')}><Icon name="home" /><span>Home</span></button>
        <button className={screen.page === 'inbox' ? 'on' : ''} onClick={() => go('#/inbox')}><span className="tab-ic"><Icon name="inbox" />{waiting > 0 && <i className="tab-count">{waiting > 99 ? '99+' : waiting}</i>}</span><span>Inbox</span></button>
        <button className="tab-new" onClick={() => setPicking(true)} aria-label="New chat"><Icon name="plus" /></button>
        <button className={screen.page === 'mail' ? 'on' : ''} onClick={() => go('#/mail')}><Icon name="mail" /><span>Mail</span></button>
        <button className={side ? 'on' : ''} onClick={() => setSide((v) => !v)} aria-expanded={side}><Icon name="menu" /><span>More</span></button>
      </nav>
      {picking && <div className="tab-picker"><AgentPicker open={picking} onClose={() => setPicking(false)} onPick={(k) => { setPicking(false); go(`#/agent/${slug(k)}/new`) }} /></div>}
      <Palette places={places} open={palette} onClose={() => setPalette(false)} />
      <Toaster />
      <main className="main">
        {screen.page === 'agent' && <AgentScreen key={screen.kind} kind={screen.kind} runId={screen.run} />}
        {screen.page === 'home' && <Home />}
        {screen.page === 'inbox' && <Inbox />}
        {screen.page === 'mail' && <Mail />}
        {screen.page === 'contacts' && <Contacts />}
        {screen.page === 'meetings' && <Meetings />}
        {screen.page === 'activity' && <Activity tab={screen.tab} />}
        {screen.page === 'knowledge' && <Knowledge tab={screen.tab} />}
        {screen.page === 'settings' && <Settings tab={screen.tab} />}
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
