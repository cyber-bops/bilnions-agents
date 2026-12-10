import { useState } from 'react'
import { Bilnion, BILNIONS } from './Bilnion'
import { api, refreshHome, type Approval } from './api'
import { toast } from './ui'

// One draft waiting for the person. Open it to read or edit it; approving an
// email sends it, approving a post marks it ready to publish.
export function ApprovalItem({ a, onDone, showAgent = true }: { a: Approval; onDone?: () => void; showAgent?: boolean }) {
  const agent = BILNIONS.find((b) => b.kind === a.kind)!
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState(a.status)
  const [error, setError] = useState<string | null>(a.error)
  const [busy, setBusy] = useState(false)
  const [subject, setSubject] = useState<string>(a.payload?.subject ?? '')
  const [body, setBody] = useState<string>(a.type === 'email' ? a.payload?.body ?? '' : a.payload?.text ?? '')
  const [cc, setCc] = useState<string>((a.payload?.cc ?? []).join(', '))
  const [bcc, setBcc] = useState<string>((a.payload?.bcc ?? []).join(', '))
  const [copies, setCopies] = useState(!!(a.payload?.cc?.length || a.payload?.bcc?.length))

  const act = async (action: 'approve' | 'decline') => {
    setBusy(true); setError(null)
    const edited = a.type === 'email'
      ? { ...(subject !== a.payload?.subject && { subject }), ...(body !== a.payload?.body && { body }), ...((cc.trim() || bcc.trim()) && { cc, bcc }) }
      : { ...(body !== a.payload?.text && { text: body }) }
    try {
      const r = await api<{ status: string }>(`/approvals/${a.id}/${action}`, { body: action === 'approve' ? edited : {} })
      setStatus(r.status); setOpen(false)
      toast(action === 'decline' ? 'Declined' : a.type === 'email' ? `Sent to ${a.payload?.to}` : 'Approved, ready to post')
    } catch (e) { setError((e as Error).message); if (action === 'approve') setStatus('failed') }
    setBusy(false)
    refreshHome(); onDone?.()
  }

  const settled = status !== 'pending'
  return (
    <li className={`appr${settled ? ' settled' : ''}${open ? ' open' : ''}`}>
      <div className="appr-row">
        {showAgent && <Bilnion agent={agent} size={26} mood="calm" look={{ x: 0, y: 0 }} />}
        <button className="grow appr-title" onClick={() => setOpen(!open)} aria-expanded={open}>
          <b>{a.title}</b><span className="mute">{showAgent ? `${agent.name} · ` : ''}{a.detail}</span>
        </button>
        {settled ? <span className={`tag ${status}`}>{LABEL[status] ?? status}</span> : (
          <div className="row-actions">
            <button className="btn ghost" disabled={busy} onClick={() => act('decline')}>Decline</button>
            <button className="btn primary" disabled={busy} onClick={() => act('approve')}>{busy ? 'Sending…' : a.type === 'email' ? 'Approve and send' : 'Approve'}</button>
          </div>
        )}
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {open && !settled && (
        <div className="appr-body">
          {a.type === 'email' && (
            <>
              <p className="meta"><span>To</span>{a.payload?.to}{!copies && !a.payload?.internal && <button type="button" className="copies-btn" onClick={() => setCopies(true)}>Cc Bcc</button>}</p>
              {copies && <label className="meta"><span>Cc</span><input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Separate with commas" autoFocus /></label>}
              {copies && <label className="meta"><span>Bcc</span><input value={bcc} onChange={(e) => setBcc(e.target.value)} /></label>}
              <label className="meta"><span>Subject</span><input value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
            </>
          )}
          {a.type === 'post' && <p className="meta"><span>Channel</span>{a.payload?.channel}</p>}
          <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(14, Math.max(4, body.split('\n').length + 1))} aria-label="Draft" />
          {a.type === 'post' && <p className="note">Approved posts are not published automatically yet: copy it to {a.payload?.channel} when you are ready.</p>}
        </div>
      )}
    </li>
  )
}

const LABEL: Record<string, string> = { approved: 'Approved', declined: 'Declined', failed: 'Not sent', sending: 'Sending' }

// The agent's answer: plain lines, with **bold** labels.
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n+/).filter((l) => l.trim()).map((line, i) => (
        <p key={i} className={i === 0 ? 'lead' : undefined}>
          {line.replace(/^\s*[-*]\s+/, '').split(/(\*\*[^*]+\*\*)/).map((part, j) => part.startsWith('**') ? <b key={j}>{part.slice(2, -2)}</b> : part)}
        </p>
      ))}
    </>
  )
}
