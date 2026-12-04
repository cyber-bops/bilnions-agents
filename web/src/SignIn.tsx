import { useState } from 'react'
import { Bilnion, BILNIONS } from './Bilnion'
import { api } from './api'

// Sign in with a six-digit code sent by email. Only the workspace's own
// addresses get one; the form answers the same way for anyone else.
export function SignIn({ onIn }: { onIn: () => void }) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      if (!sent) { await api('/auth/code', { body: { email } }); setSent(true) }
      else { await api('/auth/verify', { body: { email, code } }); onIn() }
    } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }

  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <div className="signin-crew">
          {BILNIONS.map((b, i) => <Bilnion key={b.kind} agent={b} size={44} delay={i * 120} mood={sent ? 'happy' : 'calm'} />)}
        </div>
        <h1>{sent ? 'Check your email' : 'Sign in to Zome Agents'}</h1>
        <p className="about">{sent ? <>If <b>{email}</b> can sign in, a six-digit code is on its way. It works for 10 minutes.</> : 'We will email you a code. No password needed.'}</p>
        {!sent ? (
          <label className="field"><b>Email</b>
            <input type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@usezome.com" />
          </label>
        ) : (
          <label className="field"><b>Code</b>
            <input className="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="000000" />
          </label>
        )}
        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn primary wide big" disabled={busy}>{busy ? 'One moment…' : sent ? 'Sign in' : 'Email me a code'}</button>
        {sent && <button type="button" className="btn ghost wide" onClick={() => { setSent(false); setCode(''); setError(null) }}>Use a different email</button>}
      </form>
    </div>
  )
}
