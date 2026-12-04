import { useEffect, useRef, useState } from 'react'
import { Bilnion, BILNIONS, type Kind, type Mood } from './Bilnion'

// The crew in the header: the Bilnions wander along the strip, stop to look
// around, show how they feel and react to the person using the app.
type State = { x: number; to: number; mood: Mood; until: number; walking: boolean; facing: number }

const SIZE = 40
const GAP = 52 // closest two may stand

const IDLE: Mood[] = ['calm', 'calm', 'calm', 'curious', 'happy', 'sleepy', 'sad', 'surprised']

export function Crew({ open, onOpen }: { open: Kind | null; onOpen: (k: Kind) => void }) {
  const strip = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const [crew, setCrew] = useState<Record<Kind, State>>(() => {
    const s = {} as Record<Kind, State>
    BILNIONS.forEach((b, i) => { s[b.kind] = { x: 8 + i * 60, to: 8 + i * 60, mood: 'calm', until: 0, walking: false, facing: 0 } })
    return s
  })
  const hover = useRef<Kind | null>(null)
  const lastTouch = useRef(Date.now())

  // the strip's width decides how far they may walk
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // anyone moving the pointer wakes them up
  useEffect(() => {
    const wake = () => { lastTouch.current = Date.now() }
    window.addEventListener('pointermove', wake)
    return () => window.removeEventListener('pointermove', wake)
  }, [])

  // the clock: every ~1.2 s each Bilnion may start a walk or change how it feels
  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    const tick = window.setInterval(() => {
      const now = Date.now()
      const asleep = now - lastTouch.current > 45000
      setCrew((prev) => {
        const next = { ...prev }
        const kinds = BILNIONS.map((b) => b.kind)
        for (const k of kinds) {
          const s = { ...next[k] }
          if (hover.current === k || open === k) { next[k] = s; continue }
          if (asleep) { s.mood = 'sleepy'; s.until = now + 4000; next[k] = s; continue }
          if (s.until < now) { s.mood = 'calm'; s.until = 0 }
          // start a walk, now and then
          if (!reduce && !s.walking && Math.random() < 0.18) {
            const max = Math.max(0, width - SIZE - 32)
            for (let n = 0; n < 6; n++) {
              const to = 8 + Math.random() * max
              const clash = kinds.some((o) => o !== k && Math.abs((next[o].walking ? next[o].to : next[o].x) - to) < GAP)
              if (!clash && Math.abs(to - s.x) > 30) { s.facing = Math.sign(to - s.x); s.to = to; s.walking = true; break }
            }
          }
          // a feeling, now and then
          if (!s.walking && s.until === 0 && Math.random() < 0.12) {
            s.mood = IDLE[Math.floor(Math.random() * IDLE.length)]
            s.until = now + 2200 + Math.random() * 2600
          }
          next[k] = s
        }
        // two that meet are glad to see each other
        for (const a of kinds) for (const b of kinds) {
          if (a >= b) continue
          if (!next[a].walking && !next[b].walking && Math.abs(next[a].x - next[b].x) < GAP + 6 && Math.random() < 0.08) {
            next[a] = { ...next[a], mood: 'love', until: now + 2400, facing: Math.sign(next[b].x - next[a].x) }
            next[b] = { ...next[b], mood: 'love', until: now + 2400, facing: Math.sign(next[a].x - next[b].x) }
          }
        }
        return next
      })
    }, 1200)
    return () => window.clearInterval(tick)
  }, [width, open])

  // a walk ends when the transition does
  const arrived = (k: Kind) => setCrew((p) => ({ ...p, [k]: { ...p[k], x: p[k].to, walking: false, facing: 0 } }))

  // start walks by moving x to the target on the next frame
  useEffect(() => {
    const moving = BILNIONS.filter((b) => crew[b.kind].walking && crew[b.kind].x !== crew[b.kind].to)
    if (!moving.length) return
    const f = requestAnimationFrame(() => setCrew((p) => {
      const n = { ...p }
      moving.forEach((b) => { n[b.kind] = { ...n[b.kind], x: n[b.kind].to } })
      return n
    }))
    return () => cancelAnimationFrame(f)
  }, [crew])

  const feel = (k: Kind, mood: Mood, ms: number) =>
    setCrew((p) => ({ ...p, [k]: { ...p[k], mood, until: Date.now() + ms } }))

  return (
    <div className="strip" ref={strip}>
      {BILNIONS.map((b, i) => {
        const s = crew[b.kind]
        const dist = Math.abs(s.to - s.x)
        const mood: Mood = open === b.kind ? 'happy' : s.mood
        return (
          <div key={b.kind} className="spot"
            style={{ transform: `translateX(${s.x}px)`, transitionDuration: s.walking ? `${Math.max(0.6, dist / 70)}s` : '0s' }}
            onTransitionEnd={(e) => { if (e.propertyName === 'transform' && e.target === e.currentTarget) arrived(b.kind) }}>
            <Bilnion agent={b} size={SIZE} delay={i * 140} mood={mood} walking={s.walking} active={open === b.kind}
              look={s.walking || s.facing ? { x: (s.facing || 0) * 3, y: 0 } : undefined}
              onHover={(on) => { hover.current = on ? b.kind : null; if (on) feel(b.kind, 'happy', 1500) }}
              onOpen={() => { feel(b.kind, 'surprised', 700); onOpen(b.kind) }} />
          </div>
        )
      })}
    </div>
  )
}
