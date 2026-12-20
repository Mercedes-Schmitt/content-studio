// Who may use the studio: a Quest account (Supabase login) that is listed in the studio_admins table.
// The browser signs in with Supabase and sends its access token with every request; this checks it with Supabase
// on every call (cached for a minute), so the rule is enforced here and not only in the page.
const CACHE_MS = 60_000
const cache = new Map()

// The Supabase URL and public (anon) key from the environment (Worker vars, or the dev server's .env). Either the
// plain names or Quest's VITE_ names work.
export function supabaseConfig(env = {}) {
  const pick = (...names) => names.map((name) => env[name]).find(Boolean) || ''
  return {
    url: pick('SUPABASE_URL', 'VITE_SUPABASE_URL').replace(/\/$/, ''),
    anon: pick('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY'),
  }
}

const bearer = (request) => String(request.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i)?.[1] || ''

// Returns { ok: true, id, email, token } for a signed-in studio admin, otherwise { ok: false, status, error }.
export async function checkAdmin(request, { config, fetchImpl = fetch, now = Date.now }) {
  const token = bearer(request)
  if (!token) return { ok: false, status: 401, error: 'Sign in to use the studio.' }
  if (!config?.url || !config?.anon) return { ok: false, status: 503, error: 'The studio is not connected to Supabase yet.' }

  const hit = cache.get(token)
  if (hit && hit.until > now()) return hit.who

  const headers = { apikey: config.anon, Authorization: `Bearer ${token}` }
  try {
    const userResponse = await fetchImpl(`${config.url}/auth/v1/user`, { headers })
    if (!userResponse.ok) return { ok: false, status: 401, error: 'Your sign-in has expired. Please sign in again.' }
    const user = await userResponse.json()
    if (!user?.id) return { ok: false, status: 401, error: 'Your sign-in has expired. Please sign in again.' }

    // RLS lets a signed-in account see only its own admin row, so one row back means "is an admin".
    const adminResponse = await fetchImpl(`${config.url}/rest/v1/studio_admins?select=user_id&user_id=eq.${encodeURIComponent(user.id)}`, { headers })
    if (!adminResponse.ok) return { ok: false, status: 503, error: 'Could not check studio access.' }
    const rows = await adminResponse.json()
    if (!Array.isArray(rows) || rows.length !== 1) return { ok: false, status: 403, error: 'This account does not have access to the studio.' }

    const who = { ok: true, id: user.id, email: user.email || null, token }
    if (cache.size > 50) cache.clear()
    cache.set(token, { who, until: now() + CACHE_MS })
    return who
  } catch {
    return { ok: false, status: 503, error: 'Could not reach Supabase to check your sign-in.' }
  }
}

export const clearAuthCache = () => cache.clear()
