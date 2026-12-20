import { useEffect, useState } from 'react'
import { App } from './App.jsx'
import { hasSession, installAuthFetch, loadConfig, signIn, signOut } from './auth.js'

// The studio only opens for a Quest account that is listed as a studio admin. The page shows the sign-in form until
// there is a session; the server then checks the account on every request (a page check alone could be bypassed).
export function Gate() {
  const [state, setState] = useState('loading') // loading | signin | app | denied | unconfigured
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let alive = true
    installAuthFetch((status) => {
      if (!alive) return
      if (status === 403) { setNotice('This account doesn’t have access to the studio.'); setState('denied') }
      else { signOut(); setNotice('Your sign-in expired. Please sign in again.'); setState('signin') }
    })
    loadConfig()
      .then((ready) => alive && setState(!ready ? 'unconfigured' : hasSession() ? 'app' : 'signin'))
      .catch(() => alive && setState('unconfigured'))
    return () => { alive = false }
  }, [])

  const leave = () => { signOut(); setNotice(''); setState('signin') }

  if (state === 'app') return <App onSignOut={leave} />
  if (state === 'loading') return <main className="gate"><p className="muted">Loading…</p></main>
  if (state === 'unconfigured') return <main className="gate"><div className="gate-card"><h1>Studio is offline</h1><p>It isn’t connected to Supabase yet. Check the studio’s .env file.</p></div></main>
  if (state === 'denied') {
    return (
      <main className="gate"><div className="gate-card">
        <h1>No access</h1>
        <p role="alert">{notice}</p>
        <button type="button" className="button" onClick={leave}>Sign out</button>
      </div></main>
    )
  }
  return <SignIn notice={notice} onDone={() => { setNotice(''); setState('app') }} />
}

function SignIn({ notice, onDone }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await signIn(email.trim(), password); onDone() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  return (
    <main className="gate">
      <form className="gate-card" onSubmit={submit}>
        <p className="kicker">actuallyonmymind.com</p>
        <h1>Content <em>Studio</em></h1>
        <p className="muted">Sign in with your Quest account.</p>
        {(notice || error) && <p className="gate-error" role="alert">{error || notice}</p>}
        <label htmlFor="gate-email">Email</label>
        <input id="gate-email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
        <label htmlFor="gate-password">Password</label>
        <input id="gate-password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
        <button type="submit" className="button primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="gate-hint muted">Forgot your password? Reset it in Quest, then sign in here.</p>
      </form>
    </main>
  )
}
