// The publish log: one entry per deploy of the websites, written by scripts/log-publish.mjs in the site repo into the
// studio_publish_log table (through a function that only appends). The studio only reads it, as the signed-in admin.
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')
const REPO = /^[\w.-]+\/[\w.-]+$/

/** Entries newest first, each cleaned so the page only ever gets the fields it expects. */
export function cleanEntries(list) {
  return (Array.isArray(list) ? list : [])
    .filter((e) => e && typeof e === 'object' && !Number.isNaN(Date.parse(e.at)))
    .map((e) => ({
      id: text(e.id, 80),
      at: new Date(e.at).toISOString(),
      site: text(e.site, 100),
      kind: e.kind === 'deploy' ? 'deploy' : 'history',
      summary: text(e.summary, 500),
      repo: REPO.test(e.repo || '') ? e.repo : '',
      sha: /^[0-9a-f]{7,40}$/.test(e.sha || '') ? e.sha : '',
      changes: (Array.isArray(e.changes) ? e.changes : []).slice(0, 200).map((c) => ({
        text: text(c?.text, 300),
        sha: /^[0-9a-f]{7,40}$/.test(c?.sha || '') ? c.sha : '',
        ...(Number.isInteger(c?.pr) && c.pr > 0 && { pr: c.pr }),
        files: (Array.isArray(c?.files) ? c.files : []).slice(0, 8).map((f) => text(f, 120)).filter(Boolean),
        fileCount: Number.isInteger(c?.fileCount) && c.fileCount > 0 ? c.fileCount : 0,
        alsoOther: c?.alsoOther === true,
      })),
    }))
    .sort((a, b) => b.at.localeCompare(a.at))
}

/**
 * Reads the log from Supabase as the signed-in admin. Returns { entries, setup }: setup is false if the table
 * doesn't exist yet (supabase/studio-hosting.sql hasn't been run), so the page can say so instead of looking empty.
 */
export async function readPublishLog({ url, anon, token }, fetchImpl = fetch) {
  const response = await fetchImpl(`${url}/rest/v1/studio_publish_log?select=entry&order=at.desc&limit=500`, {
    headers: { apikey: anon, Authorization: `Bearer ${token}` },
  })
  if (response.status === 404) return { entries: [], setup: false }
  if (!response.ok) throw new Error(`Supabase read failed (${response.status})`)
  const rows = await response.json()
  return { entries: cleanEntries(rows.map((row) => row.entry)), setup: true }
}
