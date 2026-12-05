import { useEffect, useRef, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'
import { useHome, needs } from './api'

// The crew in the header: the Bilnions stand in a row, each with its own idle,
// and now and then feel something. One that needs the person wears a badge
// with a soft pulse, and every few seconds gives a little "hey" hop.
const IDLE: Mood[] = ['calm', 'calm', 'calm', 'curious', 'happy', 'sleepy', 'surprised']

export function Crew({ open, onOpen }: { open: Kind | null; onOpen: (k: Kind) => void }) {
  const [moods, setMoods] = useState<Record<Kind, Mood>>({ dome: 'calm', bean: 'calm', block: 'calm', capsule: 'calm', clock: 'calm' })
  const hover = useRef<Kind | null>(null)
  const lastTouch = useRef(Date.now())

  useEffect(() => {
    const wake = () => { lastTouch.current = Date.now() }
    window.addEventListener('pointermove', wake)
    return () => window.removeEventListener('pointermove', wake)
  }, [])

  // every couple of seconds one of them may change how it feels, for a while
  useEffect(() => {
    const t = window.setInterval(() => {
      const asleep = Date.now() - lastTouch.current > 45000
      setMoods((prev) => {
        const next = { ...prev }
        for (const b of BILNIONS) {
          const k = b.kind
          if (hover.current === k || open === k) continue
          if (asleep) { next[k] = 'sleepy'; continue }
          if (need.current[k] > 0) { next[k] = Math.random() < 0.5 ? 'surprised' : 'calm'; continue }
          if (Math.random() < 0.15) next[k] = IDLE[Math.floor(Math.random() * IDLE.length)]
          else if (Math.random() < 0.4) next[k] = 'calm'
        }
        return next
      })
    }, 2400)
    return () => window.clearInterval(t)
  }, [open])

  const home = useHome()
  const need = useRef<Record<string, number>>({})
  for (const b of BILNIONS) need.current[b.kind] = needs(home, b.kind)
  const feel = (k: Kind, m: Mood) => setMoods((p) => ({ ...p, [k]: m }))

  return (
    <div className="row-crew">
      {BILNIONS.map((b, i) => {
        const need = needs(home, b.kind)
        return (
          <div key={b.kind} className={`spot${need ? ' needs' : ''}`} style={{ animationDelay: `${i * 0.7}s` }}>
            <Bilnion agent={b} size={40} delay={i * 140} mood={open === b.kind ? 'happy' : moods[b.kind]} active={open === b.kind}
              onHover={(on) => { hover.current = on ? b.kind : null; feel(b.kind, on ? 'happy' : 'calm') }}
              onOpen={() => { feel(b.kind, 'happy'); onOpen(b.kind) }} />
            {need > 0 && <span className="badge" aria-label={`${need} waiting for you`}>{need > 99 ? '99+' : need}</span>}
          </div>
        )
      })}
    </div>
  )
}
