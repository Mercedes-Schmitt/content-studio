// Signing in to the studio with the same Supabase account as Quest. Talks to Supabase's sign-in endpoints directly,
// keeps the session in this browser, and adds the access token to every call to the studio's own /api.
const KEY = 'studio-session'
let config = null

const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) } catch { return null } }
const write = (session) => { try { session ? localStorage.setItem(KEY, JSON.stringify(session)) : localStorage.removeItem(KEY) } catch { /* private window: stay signed in for this page only */ } }

export async function loadConfig() {
  const response = await fetch('/api/config')
  config = await response.json()
  return Boolean(config.supabaseUrl && config.supabaseAnonKey)
}

const keep = (body) => {
  const session = { access_token: body.access_token, refresh_token: body.refresh_token, expires_at: body.expires_at || Math.floor(Date.now() / 1000) + (body.expires_in || 3600) }
  write(session)
  return session
}

async function token(grant, payload) {
  const response = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(response.status === 400 ? 'That email and password don’t match.' : 'Could not sign in. Please try again.')
  return keep(body)
}

export const signIn = (email, password) => token('password', { email, password })
export const signOut = () => write(null)
export const hasSession = () => Boolean(read()?.access_token)

// A token that's good for at least another minute, refreshing it first if it's about to run out.
export async function accessToken() {
  const session = read()
  if (!session) return null
  if (session.expires_at - 60 > Date.now() / 1000) return session.access_token
  try { return (await token('refresh_token', { refresh_token: session.refresh_token })).access_token } catch { write(null); return null }
}

// Every request to /api (except the public config) carries the signed-in token. A 401 or 403 from the server means
// the sign-in is gone or isn't allowed, so the page is told.
export function installAuthFetch(onDenied) {
  const original = window.fetch.bind(window)
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    if (!url.startsWith('/api/') || url === '/api/config') return original(input, init)
    const bearer = await accessToken()
    const headers = new Headers(init.headers || {})
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`)
    const response = await original(input, { ...init, headers })
    if (response.status === 401 || response.status === 403) onDenied(response.status)
    return response
  }
}
