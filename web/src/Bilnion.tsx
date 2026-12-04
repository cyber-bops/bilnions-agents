import { useEffect, useRef, useState } from 'react'

// The Bilnions: Zome's agents. Flat, solid shapes with two pill eyes that
// follow the pointer and blink. Every one has its own silhouette, colour and
// way of moving.
export type Kind = 'dome' | 'bean' | 'block' | 'capsule'

export type Agent = { kind: Kind; name: string; role: string; about: string }

export const BILNIONS: Agent[] = [
  { kind: 'dome', name: 'Scout', role: 'Sales and growth', about: 'Finds clinics and businesses, writes to them and follows up.' },
  { kind: 'bean', name: 'Tidy', role: 'Operations', about: 'Keeps onboarding moving and chases what is stuck.' },
  { kind: 'block', name: 'Ledger', role: 'Finance', about: 'Invoices, reconciles and reports the numbers.' },
  { kind: 'capsule', name: 'Buzz', role: 'Marketing', about: 'Writes posts, watches ads and tends the funnel.' },
]

// each body, and where its eyes sit (centre, spacing, tilt)
const BODY: Record<Kind, { d: string; eyes: { x: number; y: number; gap: number; tilt: number } }> = {
  // a gumdrop dome
  dome: { d: 'M8 50C8 31 18 12 32 12s24 19 24 38c0 5-3 8-8 8H16c-5 0-8-3-8-8z', eyes: { x: 32, y: 36, gap: 9, tilt: 0 } },
  // a leaning bean
  bean: { d: 'M23 9c10-4 22 2 24 12 1.6 7.6-3 10-1.4 16.4C47.4 44 54 47 50 54c-4.6 8-18 9-27 4C12 52 7 42 9 31c1.6-9 5.6-18 14-22z', eyes: { x: 31, y: 30, gap: 9, tilt: -8 } },
  // a soft block
  block: { d: 'M32 9c18.4 0 23 4.6 23 23s-4.6 23-23 23S9 50.4 9 32 13.6 9 32 9z', eyes: { x: 32, y: 32, gap: 10, tilt: 0 } },
  // a tall capsule
  capsule: { d: 'M32 6c8 0 14 6 14 14v24c0 8-6 14-14 14s-14-6-14-14V20c0-8 6-14 14-14z', eyes: { x: 32, y: 26, gap: 8, tilt: 0 } },
}

export function Bilnion({ agent, size = 40, busy = false, active = false, delay = 0, onOpen }: {
  agent: Agent; size?: number; busy?: boolean; active?: boolean; delay?: number; onOpen?: () => void
}) {
  const ref = useRef<HTMLElement>(null)
  const [look, setLook] = useState({ x: 0, y: 0 })
  const [blink, setBlink] = useState(false)

  // the eyes follow the pointer, a little
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const dx = e.clientX - (r.left + r.width / 2)
      const dy = e.clientY - (r.top + r.height / 2)
      const d = Math.hypot(dx, dy) || 1
      const k = Math.min(1, d / 260)
      setLook({ x: (dx / d) * 3 * k, y: (dy / d) * 2.4 * k })
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [])

  // a blink every few seconds, each on its own clock; sometimes twice
  useEffect(() => {
    let t: number
    const once = (ms: number) => { setBlink(true); window.setTimeout(() => setBlink(false), ms) }
    const loop = () => {
      t = window.setTimeout(() => {
        once(130)
        if (Math.random() < 0.25) window.setTimeout(() => once(120), 260)
        loop()
      }, 2200 + Math.random() * 3800)
    }
    loop()
    return () => window.clearTimeout(t)
  }, [])

  const b = BODY[agent.kind]
  const e = b.eyes
  const art = (
    <span className="body" style={{ animationDelay: `${delay}ms` }}>
      <svg viewBox="4 4 56 56" aria-hidden="true">
        <path className="fill" d={b.d} />
        <g style={{ transform: `rotate(${e.tilt}deg)`, transformOrigin: `${e.x}px ${e.y}px` }}>
          <g className={`eyes${blink ? ' shut' : ''}`} style={{ transform: `translate(${look.x}px, ${look.y}px)` }}>
            <rect className="eye" x={e.x - e.gap / 2 - 2.6} y={e.y - 5.5} width="5.2" height="11" rx="2.6" />
            <rect className="eye" x={e.x + e.gap / 2 - 2.6} y={e.y - 5.5} width="5.2" height="11" rx="2.6" />
          </g>
        </g>
      </svg>
    </span>
  )
  const cls = `bilnion ${agent.kind}${busy ? ' busy' : ''}${active ? ' active' : ''}`
  const style = { width: size, height: size, animationDelay: `${delay}ms` }
  if (!onOpen) return <span ref={ref as React.RefObject<HTMLSpanElement>} className={cls} style={style} aria-hidden="true">{art}</span>
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} className={cls} style={style} onClick={onOpen} aria-label={`Open ${agent.name}, ${agent.role}`} aria-pressed={active}>
      {art}
      {busy && <span className="orbit"><i /></span>}
      <span className="tip"><b>{agent.name}</b>{agent.role}</span>
    </button>
  )
}
