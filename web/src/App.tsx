import { useEffect, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { Crew } from './Crew'
import { AgentScreen } from './AgentScreen'
import { AccountMenu } from './AccountMenu'
import { Usage } from './Usage'
import { Meetings } from './Meetings'
import { Home, Inbox, Mail, Briefings, Runs, Schedules, Contacts, Skills, Connectors, Settings, Knowledge } from './pages'
import { Icon } from './icons'
import { SignIn } from './SignIn'
import { api, useHome, whenSignedOut } from './api'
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

// The navigation. Agents live in the top panel; the sidebar is for places.
const NAV = [
  { group: 'Workspace', items: [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'inbox', label: 'Inbox', icon: 'inbox' },
    { id: 'mail', label: 'Mail', icon: 'mail' },
    { id: 'briefings', label: 'Briefings', icon: 'sun' },
  ] },
  { group: 'Work', items: [
    { id: 'meetings', label: 'Meetings', icon: 'calendar' },
    { id: 'runs', label: 'Runs', icon: 'runs' },
    { id: 'schedules', label: 'Schedules', icon: 'calendar' },
    { id: 'contacts', label: 'Contacts', icon: 'users' },
  ] },
  { group: 'Build', items: [
    { id: 'knowledge', label: 'Knowledge', icon: 'book' },
    { id: 'skills', label: 'Skills', icon: 'bolt' },
    { id: 'connectors', label: 'Connectors', icon: 'plug' },
  ] },
  { group: 'Admin', items: [
    { id: 'usage', label: 'Usage', icon: 'usage' },
    { id: 'settings', label: 'Settings', icon: 'gear' },
  ] },
] as const
type PageId = (typeof NAV)[number]['items'][number]['id']
const PAGES = NAV.flatMap((g) => g.items.map((i) => i.id)) as PageId[]

// The screen is kept in the address (#/inbox, #/agent/scout), so a refresh
// or a shared link opens the same place.
type Screen = { page: PageId } | { page: 'agent'; kind: Kind; run: number | 'new' | null } | { page: 'moods' }

function read(): Screen {
  const m = location.hash.match(/^#\/agent\/(\w+)(?:\/(\d+|new))?/)
  const a = m && BILNIONS.find((b) => b.name.toLowerCase() === m[1])
  if (a) return { page: 'agent', kind: a.kind, run: m[2] === 'new' ? 'new' : m[2] ? Number(m[2]) : null }
  const p = location.hash.replace(/^#\/?/, '') as PageId
  if (PAGES.includes(p)) return { page: p }
  if (import.meta.env.DEV && p === ('moods' as PageId)) return { page: 'moods' }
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
    ...NAV.flatMap((g) => g.items.map((i) => ({ id: i.id, label: i.label, icon: i.icon, hash: `#/${i.id}`, group: 'Pages', hint: g.group }))),
  ]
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
        <div className="brand">
          <button className="menu-btn" onClick={() => setSide((v) => !v)} aria-label="Menu" aria-expanded={side}><Icon name="menu" /></button>
          <Logo /><span className="brand-name">Bilnions</span>
        </div>
        <nav className="crew" aria-label="Agents">
          <Crew open={open} onOpen={(k) => go(`#/agent/${slug(k)}`)} />
        </nav>
        <div className="top-right">
          <button className="jump" onClick={() => setPalette(true)} aria-label="Jump to"><Icon name="search" /><span>Jump to…</span><kbd>⌘K</kbd></button>
          <AccountMenu email={email} onSignOut={onSignOut} />
        </div>
      </header>
      {side && <div className="side-scrim" onClick={() => setSide(false)} aria-hidden="true" />}
      <aside className={`side${side ? ' open' : ''}`}>
        <div className="newchat-wrap">
          <button className="newchat" onClick={() => setPicking((p) => !p)} aria-haspopup="menu" aria-expanded={picking}><Icon name="plus" />New chat<kbd>N</kbd></button>
          <AgentPicker open={picking} onClose={() => setPicking(false)} onPick={(k) => { setPicking(false); go(`#/agent/${slug(k)}/new`) }} />
        </div>
        {NAV.map((g) => (
          <div key={g.group} className="nav-group">
            <p className="group-name">{g.group}</p>
            {g.items.map((i) => (
              <button key={i.id} className={`item${screen.page === i.id ? ' on' : ''}`} onClick={() => go(`#/${i.id}`)} aria-current={screen.page === i.id ? 'page' : undefined}>
                <Icon name={i.icon} />{i.label}
                {i.id === 'inbox' && waiting > 0 && <span className="count">{waiting}</span>}
              </button>
            ))}
          </div>
        ))}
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
        {screen.page === 'briefings' && <Briefings />}
        {screen.page === 'runs' && <Runs />}
        {screen.page === 'schedules' && <Schedules />}
        {screen.page === 'contacts' && <Contacts />}
        {screen.page === 'meetings' && <Meetings />}
        {screen.page === 'knowledge' && <Knowledge />}
        {screen.page === 'skills' && <Skills />}
        {screen.page === 'connectors' && <Connectors />}
        {screen.page === 'usage' && <Usage />}
        {screen.page === 'settings' && <Settings />}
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
