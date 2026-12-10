import { useState } from 'react'
import { Bilnion, BILNIONS, agentColor, type Kind } from './Bilnion'
import { Icon } from './icons'
import { api, refreshHome, type Question } from './api'
import { toast } from './ui'

// A judgment call an agent asked you to make. You answer once: the agent keeps
// the answer and never asks again. Shown in the conversation and on Knowledge.
export function QuestionCard({ q, kind, onDone }: { q: Question; kind: Kind; onDone: () => void }) {
  const a = BILNIONS.find((b) => b.kind === kind)!
  const c = agentColor(kind)
  const [text, setText] = useState('')
  const [everyone, setEveryone] = useState(false)
  const [busy, setBusy] = useState(false)
  const options = q.options.length ? q.options : q.recommendation ? [q.recommendation] : []
  const send = async (answer: string) => {
    if (!answer.trim() || busy) return
    setBusy(true)
    try {
      const r = await api<{ delivered: string }>(`/decisions/${q.id}/answer`, { body: { answer: answer.trim(), everyone } })
      toast(r.delivered === 'note' ? `${a.name} has your answer` : r.delivered === 'new_run' ? `${a.name} is carrying on with your answer` : 'Saved. It will follow this from now on')
      onDone(); refreshHome()
    } catch (e) { toast((e as Error).message, 'err') }
    setBusy(false)
  }
  if (q.answer) {
    return (
      <div className="question answered" style={{ '--a': c.base, '--a-ink': c.ink, '--a-tint': c.tint } as React.CSSProperties}>
        <Icon name="check" />
        <p><span className="mute">{q.question}</span> <b>{q.answer}</b></p>
      </div>
    )
  }
  return (
    <section className="question" aria-label={`${a.name} asks`} style={{ '--a': c.base, '--a-ink': c.ink, '--a-tint': c.tint } as React.CSSProperties}>
      <header><Bilnion agent={a} size={20} mood="curious" look={{ x: 0, y: 0 }} /><span>{a.name} needs your call</span></header>
      <p className="q-text">{q.question}</p>
      {q.why && <p className="q-why">{q.why}</p>}
      {options.length > 0 && (
        <div className="q-options">
          {options.map((o, i) => (
            <button key={i} className={`q-opt${o === q.recommendation ? ' rec' : ''}`} disabled={busy} onClick={() => send(o)}>
              {o}{o === q.recommendation && <em>Recommended</em>}
            </button>
          ))}
        </div>
      )}
      <form className="q-own" onSubmit={(e) => { e.preventDefault(); send(text) }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or answer in your own words…" aria-label="Your answer" />
        <button className="btn primary" disabled={busy || !text.trim()}>Answer</button>
      </form>
      <label className="q-all"><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />Every agent should follow this</label>
      <p className="q-note">Answered once, kept for good. You can change it on the Knowledge page.</p>
    </section>
  )
}
