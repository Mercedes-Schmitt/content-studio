// Where the planner's cards live: the studio_cards table in Supabase, reached with the signed-in admin's own token,
// so the database's rules apply to every read and write.
//
// Since the API migration (supabase/studio-api.sql), every card has a version and every content idea a permanent
// reference (IDEA-001). The website then saves only what changed, and a card that changed elsewhere since the page
// loaded it (in ChatGPT, or another tab) is refused instead of overwritten. Until that migration has been run, the
// store falls back to the original way (read the table, save the whole list), so nothing breaks in the meantime.
import { accountProblem } from '../shared/accounts.mjs'
import { accountSnapshotSaveProblem } from '../shared/accountAnalytics.mjs'
import { cleanCards } from './planner.mjs'
import { analyticsSaveProblem } from '../shared/analytics.mjs'

const quote = (id) => `"${String(id).replace(/(["\\])/g, '\\$1')}"`

// Removing most of a planner in one save is refused: a stale or broken page could otherwise wipe it.
export class TooManyDeletes extends Error {}

// A card changed somewhere else after this page loaded it. ids: the cards concerned.
export class CardConflict extends Error {
  constructor(ids) {
    super('Some of these ideas changed somewhere else (another tab, or an app like ChatGPT). Reload to see the latest.')
    this.ids = ids
  }
}

// A save that would leave an idea's analytics invalid (see shared/analytics.mjs). Nothing is saved.
export class AnalyticsConflict extends Error {}
/** A save that would give two accounts on the same network the same handle, or move an account to another network. */
export class AccountConflict extends Error {}

const tooMany = (existing, removed) => existing > 4 && removed > existing / 2

/** The stored card with its version and reference attached (both are kept by the database, not in the card). */
const withMeta = (card, meta) => (meta ? { ...card, ref: meta.ref || '', version: meta.version } : card)

/** Applies changes to a list of cards and cleans the result: save = cards to add or replace, remove = ids. */
export function applyChanges(cards, { save = [], remove = [] }) {
  const gone = new Set(remove)
  const incoming = new Map(save.map((card) => [card.id, card]))
  const merged = cards.filter((card) => !gone.has(card.id)).map((card) => incoming.get(card.id) || card)
  for (const card of save) if (!cards.some((existing) => existing.id === card.id) && !gone.has(card.id)) merged.push(card)
  return cleanCards(merged)
}

export function supabaseStore({ url, anon, token }, fetchImpl = fetch) {
  const rest = (path, init = {}) => fetchImpl(`${url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  const must = (response, what) => { if (!response.ok) throw new Error(`Supabase ${what} failed (${response.status})`); return response }
  const rpc = (fn, args) => rest(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) })
  let legacy = null // true while studio-api.sql hasn't been run

  // Every card, cleaned, plus what the database knows about each (version, reference).
  async function load() {
    if (legacy !== true) {
      const response = await rpc('studio_read_cards', {})
      if (response.status === 404) legacy = true
      else {
        legacy = false
        const rows = await must(response, 'read').json()
        return { cards: cleanCards(rows.map((row) => row.data)), meta: new Map(rows.map((row) => [row.id, row])) }
      }
    }
    const rows = await must(await rest('studio_cards?select=id,data&limit=5000'), 'read').json()
    return { cards: cleanCards(rows.map((row) => row.data)), meta: new Map() }
  }

  // The original save: the whole list replaces what's stored.
  async function writeAll(cards) {
    const existing = await must(await rest('studio_cards?select=id&limit=5000'), 'read').json()
    const keep = new Set(cards.map((card) => card.id))
    const gone = existing.map((row) => row.id).filter((id) => !keep.has(id))
    if (tooMany(existing.length, gone.length)) throw new TooManyDeletes('That save would delete most of the planner, so it was refused.')
    const at = new Date().toISOString()
    if (cards.length) {
      await must(await rest('studio_cards?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(cards.map((card) => ({ id: card.id, data: card, updated_at: at }))),
      }), 'save')
    }
    if (gone.length) await must(await rest(`studio_cards?id=in.(${gone.map((id) => encodeURIComponent(quote(id))).join(',')})`, { method: 'DELETE' }), 'delete')
    return cards
  }

  /**
   * Saves changes. save: cards as the page has them (with the version it loaded, or none for a new card).
   * remove: ids, or [{ id, version }]. Throws CardConflict if any of them changed since that version, and
   * AnalyticsConflict if a saved idea's analytics wouldn't fit its publishing details. now: "YYYY-MM-DDTHH:MM" in
   * studio time, the latest a new snapshot may be captured.
   */
  async function apply({ save = [], remove = [], now = '9999-12-31T23:59' }) {
    const { cards, meta } = await load()
    const removeIds = remove.map((item) => (typeof item === 'string' ? item : item.id))
    const removedVersion = (id) => remove.find((item) => typeof item === 'object' && item.id === id)?.version
    const next = applyChanges(cards, { save, remove: removeIds })
    const sentIds = new Set(save.map((card) => card.id))
    for (const card of next.filter((item) => item.kind === 'content' && sentIds.has(item.id))) {
      const problem = analyticsSaveProblem(cards.find((item) => item.id === card.id), card, now)
      if (problem) throw new AnalyticsConflict(problem)
    }
    for (const card of next.filter((item) => item.kind === 'account' && sentIds.has(item.id))) {
      const problem = accountProblem(next, card)
      if (problem) throw new AccountConflict(problem)
      const was = cards.find((item) => item.id === card.id)
      if (was && was.platform !== card.platform) throw new AccountConflict('An account’s platform can’t be changed. Add a new account instead.')
      const snapshotProblem = accountSnapshotSaveProblem(was, card, now)
      if (snapshotProblem) throw new AccountConflict(snapshotProblem)
    }
    if (tooMany(cards.length, cards.length - next.length)) throw new TooManyDeletes('That save would delete most of the planner, so it was refused.')
    if (legacy) return writeAll(next)

    // Refuse straight away if the page's copy is out of date (the database checks again, atomically).
    const known = (id) => meta.get(id)?.version
    const stale = [
      ...save.filter((card) => meta.has(card.id) && card.version !== undefined && card.version !== known(card.id)).map((card) => card.id),
      ...removeIds.filter((id) => meta.has(id) && removedVersion(id) !== undefined && removedVersion(id) !== known(id)),
    ]
    if (stale.length) throw new CardConflict(stale)

    // What actually changed: the cards sent, plus any the clean-up touched (an idea whose series was deleted).
    const sent = new Map(save.map((card) => [card.id, card]))
    const before = new Map(cards.map((card) => [card.id, JSON.stringify(card)]))
    const payload = next
      .filter((card) => before.get(card.id) !== JSON.stringify(card))
      .map((card) => ({ card, version: meta.has(card.id) ? (sent.get(card.id)?.version ?? known(card.id)) : undefined }))
    const removePayload = removeIds.filter((id) => meta.has(id)).map((id) => ({ id, version: removedVersion(id) ?? known(id) }))
    if (payload.length || removePayload.length) {
      const response = await rpc('studio_save_cards', { p_save: payload, p_remove: removePayload })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        if (body.code === 'P0409') throw new CardConflict([String(body.message || '').replace(/^conflict:/, '')])
        throw new Error(`Supabase save failed (${response.status})`)
      }
      for (const row of await response.json()) meta.set(row.id, row)
    }
    return next.map((card) => withMeta(card, meta.get(card.id)))
  }

  return {
    async read() {
      const { cards, meta } = await load()
      return cards.map((card) => withMeta(card, meta.get(card.id)))
    },
    apply,
    // Replaces the whole list (used when the daily SEO report is merged in on the server): only real changes are saved.
    async write(input) {
      const { cards } = await load()
      const next = cleanCards(input)
      if (legacy) return writeAll(next)
      const keep = new Set(next.map((card) => card.id))
      return apply({ save: next.map(({ version, ...card }) => card), remove: cards.filter((card) => !keep.has(card.id)).map((card) => card.id) })
    },
  }
}
