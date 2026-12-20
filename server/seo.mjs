// Turns the daily SEO report's to-do list (and its "Request indexing" list) into planner to-dos, so everything
// shows up in one prioritized list. Runs whenever a newer report is found; safe to run again on the same report.
const PRIORITY_FOR_IMPACT = { High: 'high', Medium: 'medium', Low: 'low' }
const normal = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim()

// The same to-do keeps the same key from one day's report to the next, so changes you made to it stick.
export const seoKey = (todo) => `todo|${normal(todo.site)}|${normal(todo.task)}`
const indexKey = (item) => `index|${normal(item.url)}`

function fromReport(todo) {
  return {
    title: String(todo.task || '').slice(0, 200),
    site: todo.site || '',
    area: todo.area ? String(todo.area) : '',
    effort: ['Easy', 'Medium', 'Hard'].includes(todo.effort) ? todo.effort : '',
    where: todo.where || '',
    url: todo.url || '',
    reportPriority: PRIORITY_FOR_IMPACT[todo.impact] || 'medium',
  }
}

// Adds new to-dos, refreshes existing ones (keeping a priority you changed yourself), and marks open ones done
// once the report no longer lists them. Content cards are never touched.
export function mergeSeoReport(cards, report, indexing = [], { now = new Date().toISOString(), newId = () => globalThis.crypto.randomUUID() } = {}) {
  const incoming = new Map()
  for (const todo of report?.todos || []) if (todo?.task) incoming.set(seoKey(todo), fromReport(todo))
  for (const item of Array.isArray(indexing) ? indexing : []) {
    if (!item?.url || item.requested) continue
    let site = ''
    try { site = new URL(item.url).hostname } catch { continue }
    incoming.set(indexKey(item), { title: `Request indexing in Search Console: ${item.url}`.slice(0, 200), site, area: '1', effort: 'Easy', where: 'Google Search Console', url: item.url, reportPriority: 'high' })
  }

  const next = []
  const seen = new Set()
  for (const card of cards) {
    // Content ideas, and SEO to-dos added by hand (no report key), are never touched by a report.
    if (card.kind !== 'seo' || !card.seoKey) { next.push(card); continue }
    const fresh = incoming.get(card.seoKey)
    if (fresh) {
      seen.add(card.seoKey)
      // Follow the report's priority unless you'd changed it from what the report last said.
      const priority = card.priority === card.reportPriority ? fresh.reportPriority : card.priority
      const reopened = card.done && card.doneBy === 'report'
      next.push({ ...card, ...fresh, priority, done: reopened ? false : card.done, doneBy: reopened ? '' : card.doneBy, doneAt: reopened ? '' : card.doneAt || '', updated: now })
    } else if (!card.done) {
      next.push({ ...card, done: true, doneBy: 'report', doneAt: now, updated: now })
    } else {
      next.push(card)
    }
  }
  for (const [key, fresh] of incoming) {
    if (seen.has(key)) continue
    next.push({ id: newId(), kind: 'seo', seoKey: key, ...fresh, priority: fresh.reportPriority, notes: '', done: false, doneBy: '', created: now, updated: now })
  }
  return next
}

// The daily SEO run pushes report.json and indexing.json to a branch of the private site repo. This reads them from
// GitHub with a read-only token (the GITHUB_TOKEN secret). With no token the SEO to-dos simply stop updating; nothing
// else is affected. Results are kept for ten minutes so opening pages doesn't ask GitHub every time.
const CACHE_MS = 10 * 60 * 1000
let cached = null

async function fetchFile(repo, branch, path, token, fetchImpl) {
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`, {
    headers: { Accept: 'application/vnd.github.raw', Authorization: `Bearer ${token}`, 'User-Agent': 'content-studio', 'X-GitHub-Api-Version': '2022-11-28' },
  })
  return response.ok ? response.text() : null
}

async function sha256(text) {
  const bytes = new TextEncoder().encode(text)
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** { report, indexing, signature, asOf } for the newest report, or null if there is no token or no report yet. */
export async function fetchSeoFiles(env, { fetchImpl = fetch, now = Date.now } = {}) {
  const token = env.GITHUB_TOKEN
  const repo = env.SEO_REPO
  const branches = String(env.SEO_BRANCHES || '').split(',').map((b) => b.trim()).filter(Boolean)
  if (!token || !repo || !branches.length) return null
  if (cached && now() - cached.at < CACHE_MS && cached.key === `${repo}|${token.length}`) return cached.value

  let value = null
  try {
    let reportText = null
    let indexingText = null
    for (const branch of branches) {
      reportText = await fetchFile(repo, branch, 'report.json', token, fetchImpl)
      if (reportText == null) continue
      indexingText = await fetchFile(repo, branch, 'indexing.json', token, fetchImpl)
      break
    }
    if (reportText != null) {
      const report = JSON.parse(reportText) // a broken file is ignored, never merged
      let indexing = []
      try { const parsed = JSON.parse(indexingText ?? 'null'); if (Array.isArray(parsed)) indexing = parsed } catch { /* optional */ }
      value = { report, indexing, signature: await sha256(`${reportText}\n${indexingText || ''}`), asOf: report.as_of || '' }
    }
  } catch {
    value = null
  }
  cached = { at: now(), key: `${repo}|${token.length}`, value }
  return value
}

export const clearSeoCache = () => { cached = null }
