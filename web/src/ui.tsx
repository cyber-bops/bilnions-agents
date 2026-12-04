import { useEffect, useMemo, useRef, useState } from 'react'
import { Bilnion, BILNIONS, type Kind } from './Bilnion'
import { Icon } from './icons'

// Small confirmations that something happened, bottom left, gone in a moment.
type Toast = { id: number; text: string; tone: 'ok' | 'err' }
let push: ((t: Toast) => void) | null = null
let seq = 0
export function toast(text: string, tone: 'ok' | 'err' = 'ok') { push?.({ id: ++seq, text, tone }) }

export function Toaster() {
  const [list, setList] = useState<Toast[]>([])
  useEffect(() => {
    push = (t) => { setList((l) => [...l, t]); window.setTimeout(() => setList((l) => l.filter((x) => x.id !== t.id)), t.tone === 'err' ? 6000 : 3200) }
    return () => { push = null }
  }, [])
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => <div key={t.id} className={`toast ${t.tone}`}><Icon name={t.tone === 'ok' ? 'check' : 'info'} />{t.text}</div>)}
    </div>
  )
}

// ⌘K: jump to any agent or page, or start a chat, from the keyboard.
export type Place = { id: string; label: string; icon: string; hash: string; group: string; kind?: Kind; hint?: string }

export function Palette({ places, open, onClose }: { places: Place[]; open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) { setQ(''); setI(0); window.setTimeout(() => input.current?.focus(), 0) } }, [open])
  const found = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? places.filter((p) => `${p.label} ${p.hint ?? ''} ${p.group}`.toLowerCase().includes(t)) : places
  }, [q, places])
  useEffect(() => setI(0), [q])
  if (!open) return null
  const go = (p?: Place) => { if (!p) return; location.hash = p.hash; onClose() }
  let last = ''
  return (
    <div className="pal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="pal" role="dialog" aria-label="Jump to">
        <label className="pal-in"><Icon name="search" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Jump to an agent or page, or start a chat…"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              else if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(x + 1, found.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)) }
              else if (e.key === 'Enter') go(found[i])
            }} />
          <kbd>esc</kbd>
        </label>
        <ul className="pal-list" role="listbox">
          {found.map((p, n) => {
            const head = p.group !== last ? (last = p.group) : null
            return (
              <li key={p.id} role="presentation">
                {head && <p className="pal-group">{head}</p>}
                <button role="option" aria-selected={n === i} className={n === i ? 'on' : ''} onMouseEnter={() => setI(n)} onClick={() => go(p)}>
                  {p.kind ? <Bilnion agent={BILNIONS.find((b) => b.kind === p.kind)!} size={20} mood="calm" look={{ x: 0, y: 0 }} /> : <Icon name={p.icon} />}
                  <span className="grow">{p.label}</span>{p.hint && <span className="mute small">{p.hint}</span>}
                </button>
              </li>
            )
          })}
          {!found.length && <li className="pal-none">Nothing matches “{q}”.</li>}
        </ul>
      </div>
    </div>
  )
}

// New chat: pick which agent.
export function AgentPicker({ open, onPick, onClose }: { open: boolean; onPick: (k: Kind) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); const n = Number(e.key); if (n >= 1 && n <= BILNIONS.length) onPick(BILNIONS[n - 1].kind) }
    document.addEventListener('mousedown', click); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key) }
  }, [open])
  if (!open) return null
  return (
    <div className="picker-pop" ref={box} role="menu" aria-label="New chat with">
      {BILNIONS.map((b, n) => (
        <button key={b.kind} role="menuitem" onClick={() => onPick(b.kind)}>
          <Bilnion agent={b} size={26} mood="happy" look={{ x: 0, y: 0 }} /><span className="grow"><b>{b.name}</b><span className="mute small">{b.role}</span></span><kbd>{n + 1}</kbd>
        </button>
      ))}
    </div>
  )
}
