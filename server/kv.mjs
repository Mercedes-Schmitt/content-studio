// Small bits of studio state (such as the Share page's answered threads) in the studio_kv table, read and written
// with the signed-in admin's own token, so the database's rules apply.
export function supabaseKv({ url, anon, token }, fetchImpl = fetch) {
  const rest = (path, init = {}) => fetchImpl(`${url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  return {
    // The stored value, or null if there is none yet.
    async get(key) {
      const response = await rest(`studio_kv?select=value&key=eq.${encodeURIComponent(key)}`)
      if (!response.ok) throw new Error(`Supabase read failed (${response.status})`)
      const rows = await response.json()
      return rows[0]?.value ?? null
    },
    async set(key, value) {
      const response = await rest('studio_kv?on_conflict=key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([{ key, value, updated_at: new Date().toISOString() }]),
      })
      if (!response.ok) throw new Error(`Supabase save failed (${response.status})`)
    },
  }
}
