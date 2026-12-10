import { useEffect, useRef, useState } from 'react'

const I = {
  profile: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5" />,
  community: <><path d="M9 4.5h2.5a5.5 5 0 0 1 0 10H9.8L6.5 17v-2.8A5.5 5 0 0 1 9 4.5z" /><path d="M16.2 10.6A4.3 4 0 0 1 17.5 19l2 1.5-.4-2.4" /></>,
  card: <><rect x="3.5" y="6" width="17" height="12" rx="2" /><path d="M3.5 10h17M7 14.5h3" /></>,
  settings: <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>,
  help: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>,
  out: <><path d="M10 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4" /><path d="M10 4l4 1.5v13L10 20" /><path d="M15 12h6M18.5 9.5 21 12l-2.5 2.5" /></>,
}
const Icon = ({ k }: { k: keyof typeof I }) => <svg viewBox="0 0 24 24" aria-hidden="true">{I[k]}</svg>

// The signed-in person's picture. Until they add a photo, a plain silhouette.
function Avatar({ photo }: { photo?: string }) {
  if (photo) return <img src={photo} alt="" />
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" fill="#ECEDF0" />
      <circle cx="20" cy="16" r="7" fill="#A9ADB6" />
      <path d="M6 40c1-8.5 6.8-13 14-13s13 4.5 14 13z" fill="#A9ADB6" />
    </svg>
  )
}

export function AccountMenu({ photo, email, onSignOut }: { photo?: string; email: string; onSignOut: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)

  // close on a click outside or on Escape, and give focus back to the avatar
  useEffect(() => {
    if (!open) return
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', click)
    document.addEventListener('keydown', key)
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key) }
  }, [open])

  // arrow keys move between items
  const arrows = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
  }

  const item = (k: keyof typeof I, label: string, extra?: JSX.Element, go?: () => void) => (
    <button role="menuitem" className="mi" onClick={() => { setOpen(false); go?.() }}><Icon k={k} /><span>{label}</span>{extra}</button>
  )

  return (
    <div className="account" ref={box}>
      <button ref={btn} className={`avatar${open ? ' open' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-label="Your account" onClick={() => setOpen((o) => !o)}>
        <span><Avatar photo={photo} /></span>
      </button>
      <button className="acct-email" onClick={() => setOpen((o) => !o)} tabIndex={-1} aria-hidden="true">{email}</button>
      {open && (
        <div className="menu" role="menu" aria-label="Your account" onKeyDown={arrows}>
          <p className="who">{email}</p>
          {item('settings', 'Settings', undefined, () => { location.hash = '#/settings' })}
          {item('card', 'Usage', undefined, () => { location.hash = '#/usage' })}
          <hr />
          {item('out', 'Sign out', undefined, onSignOut)}
        </div>
      )}
    </div>
  )
}
