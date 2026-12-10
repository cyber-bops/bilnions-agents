import { useEffect, useId, useRef, useState } from 'react'

// The Bilnions: Zome's agents. Flat shapes with soft light on top, and eyes
// that carry their feelings. Every one has its own silhouette and colour.
export type Kind = 'dome' | 'bean' | 'block' | 'capsule' | 'clock'
export type Mood = 'calm' | 'happy' | 'curious' | 'surprised' | 'sleepy' | 'sad' | 'love'

export type Agent = { kind: Kind; name: string; role: string; about: string }

export const BILNIONS: Agent[] = [
  { kind: 'dome', name: 'Scout', role: 'Sales and growth', about: 'Finds clinics and businesses, writes to them and follows up.' },
  { kind: 'bean', name: 'Tidy', role: 'Operations', about: 'Keeps onboarding moving and chases what is stuck.' },
  { kind: 'block', name: 'Ledger', role: 'Finance', about: 'Invoices, reconciles and reports the numbers.' },
  { kind: 'capsule', name: 'Buzz', role: 'Marketing', about: 'Writes posts, watches ads and tends the funnel.' },
  { kind: 'clock', name: 'Tempo', role: 'Meetings', about: 'Keeps track of meetings and appointments, preps you and follows up.' },
]

// Lit from the top left: a light, the body colour, and a deep tone where it turns away.
const COLOR: Record<Kind, { base: string; light: string; dark: string; tint: string }> = {
  dome: { base: '#FF6B2C', light: '#FFB27A', dark: '#D4440E', tint: '#FFF1E9' },
  bean: { base: '#17B26A', light: '#7BE3AE', dark: '#08804A', tint: '#E9F8F0' },
  block: { base: '#26262C', light: '#62626C', dark: '#0A0A0C', tint: '#EFEFF2' },
  capsule: { base: '#FF5EC4', light: '#FFB3E8', dark: '#D3329A', tint: '#FFEDF8' },
  clock: { base: '#5B6CFF', light: '#ADB6FF', dark: '#3341D6', tint: '#EEF0FF' },
}
// An agent's colour for UI accents: base for fills and rings, ink for text on white (readable), tint for soft backgrounds
export const agentColor = (k: Kind) => ({ base: COLOR[k].base, ink: COLOR[k].dark, tint: COLOR[k].tint })
// where the light catches each body
const GLINT: Record<Kind, { x: number; y: number; rx: number; ry: number; r: number }> = {
  dome: { x: 23, y: 22, rx: 7, ry: 3.6, r: -32 },
  bean: { x: 21, y: 17, rx: 6, ry: 3.2, r: -38 },
  block: { x: 20, y: 18, rx: 7, ry: 3.4, r: -30 },
  capsule: { x: 27, y: 13, rx: 4.4, ry: 2.6, r: -24 },
  clock: { x: 23, y: 25, rx: 6.5, ry: 3.4, r: -34 },
}

// each body, and where its eyes sit
const BODY: Record<Kind, { d: string; x: number; y: number; gap: number }> = {
  dome: { d: 'M8 50C8 31 18 12 32 12s24 19 24 38c0 5-3 8-8 8H16c-5 0-8-3-8-8z', x: 32, y: 37, gap: 10 },
  bean: { d: 'M23 9c10-4 22 2 24 12 1.6 7.6-3 10-1.4 16.4C47.4 44 54 47 50 54c-4.6 8-18 9-27 4C12 52 7 42 9 31c1.6-9 5.6-18 14-22z', x: 30, y: 30, gap: 10 },
  block: { d: 'M32 9c18.4 0 23 4.6 23 23s-4.6 23-23 23S9 50.4 9 32 13.6 9 32 9z', x: 32, y: 32, gap: 11 },
  capsule: { d: 'M32 6c8 0 14 6 14 14v24c0 8-6 14-14 14s-14-6-14-14V20c0-8 6-14 14-14z', x: 32, y: 26, gap: 9 },
  // an alarm clock: a round body and two bells on top
  clock: { d: 'M32 15a21 21 0 1 1 0 42a21 21 0 1 1 0-42zM10.4 20.6a8 8 0 0 1 10.2-10.2zM53.6 20.6a8 8 0 0 0-10.2-10.2z', x: 32, y: 36, gap: 10 },
}

// One eye, drawn for a feeling. (cx, cy) is its centre; side is -1 left, 1 right.
function Eye({ mood, cx, cy, side, shut }: { mood: Mood; cx: number; cy: number; side: number; shut: boolean }) {
  switch (mood) {
    case 'happy':
      return <path className="line" d={`M${cx - 3.4} ${cy + 1.6}q3.4-6 6.8 0`} />
    case 'sleepy':
      return <path className="line" d={`M${cx - 3.2} ${cy + 1}q3.2 2.6 6.4 0`} />
    case 'surprised':
      return <circle className="eye" cx={cx} cy={cy} r="4.2" />
    case 'sad':
      // droopy: each eye leans outward and sits a little lower
      return <path className="pill" d={`M${cx - side * 1.3} ${cy - 1.5}L${cx + side * 1.3} ${cy + 4.5}`} />
    case 'love':
      return <path className="eye" d={`M${cx} ${cy + 4.2}l-4-4a2.4 2.4 0 0 1 4-2.8 2.4 2.4 0 0 1 4 2.8z`} />
    case 'curious': {
      const h = side < 0 ? 13 : 8
      return <rect className={`eye${shut ? ' shut' : ''}`} x={cx - 2.6} y={cy - h / 2} width="5.2" height={h} rx="2.6" />
    }
    default:
      return <rect className={`eye${shut ? ' shut' : ''}`} x={cx - 2.6} y={cy - 5.5} width="5.2" height="11" rx="2.6" />
  }
}

export function Bilnion({ agent, size = 40, mood = 'calm', look, active = false, framed = true, delay = 0, onOpen, onHover }: {
  agent: Agent; size?: number; mood?: Mood; look?: { x: number; y: number }; active?: boolean; framed?: boolean; delay?: number
  onOpen?: () => void; onHover?: (on: boolean) => void
}) {
  const ref = useRef<HTMLElement>(null)
  const [eyesOn, setEyesOn] = useState({ x: 0, y: 0 })
  const [blink, setBlink] = useState(false)

  // without a direction given, the eyes follow the pointer
  useEffect(() => {
    if (look) return
    const move = (e: PointerEvent) => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const dx = e.clientX - (r.left + r.width / 2)
      const dy = e.clientY - (r.top + r.height / 2)
      const d = Math.hypot(dx, dy) || 1
      const k = Math.min(1, d / 260)
      setEyesOn({ x: (dx / d) * 3 * k, y: (dy / d) * 2.4 * k })
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [look])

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
  const c = COLOR[agent.kind]
  const g = GLINT[agent.kind]
  const uid = useId().replace(/:/g, '')
  const l = look ?? eyesOn
  const shut = blink && mood !== 'happy' && mood !== 'sleepy'
  const eyes = (cls: string, dy: number) => (
    <g className={cls} style={{ transform: `translate(${l.x}px, ${l.y + dy}px)` }}>
      <Eye mood={mood} cx={b.x - b.gap / 2} cy={b.y} side={-1} shut={shut} />
      <Eye mood={mood} cx={b.x + b.gap / 2} cy={b.y} side={1} shut={shut} />
    </g>
  )
  const art = framed ? <span className="frame">{figure()}</span> : figure()
  function figure() { return (
    <span className="body" style={{ animationDelay: `${delay}ms` }}>
      <span className="feel">
        <svg viewBox="4 4 56 56" aria-hidden="true">
          <defs>
            <radialGradient id={`f${uid}`} cx="0.34" cy="0.2" r="0.9">
              <stop offset="0" stopColor={c.light} />
              <stop offset="0.48" stopColor={c.base} />
              <stop offset="1" stopColor={c.dark} />
            </radialGradient>
            <linearGradient id={`s${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0.55" stopColor="#000" stopOpacity="0" />
              <stop offset="1" stopColor="#000" stopOpacity=".16" />
            </linearGradient>
            <radialGradient id={`g${uid}`}>
              <stop offset="0" stopColor="#fff" stopOpacity=".75" />
              <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </radialGradient>
          </defs>
          <path d={b.d} fill={`url(#f${uid})`} />
          <path d={b.d} fill={`url(#s${uid})`} />
          <path d={b.d} className="rim" />
          <ellipse cx={g.x} cy={g.y} rx={g.rx} ry={g.ry} fill={`url(#g${uid})`} transform={`rotate(${g.r} ${g.x} ${g.y})`} />
          {eyes('eyes shade', 0.9)}
          {eyes('eyes', 0)}
        </svg>
      </span>
    </span>
  ) }
  const cls = `bilnion ${agent.kind} mood-${mood}${active ? ' active' : ''}${framed ? ' framed' : ''}`
  const style = { width: size, height: size, animationDelay: `${delay}ms`, '--tint': COLOR[agent.kind].tint } as React.CSSProperties
  if (!onOpen) return <span ref={ref as React.RefObject<HTMLSpanElement>} className={cls} style={style} role="img" aria-label={`${agent.name}, feeling ${mood}`}>{art}</span>
  return (
    <button ref={ref as React.RefObject<HTMLButtonElement>} className={cls} style={style} onClick={onOpen}
      onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)} onFocus={() => onHover?.(true)} onBlur={() => onHover?.(false)}
      aria-label={`Open ${agent.name}, ${agent.role}`} aria-pressed={active}>
      {art}
      <span className="tip"><b>{agent.name}</b>{agent.role}</span>
    </button>
  )
}
