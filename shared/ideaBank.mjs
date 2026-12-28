// The idea bank's rules: search, filters, the quick-filter counts, what an idea needs next, and series housekeeping.
// Plain functions with no page code, so they can be tested on their own.
import { FOOTAGE, PHASES, PLATFORMS, isDonePhase, labelOf } from './plannerFields.mjs'
import { ideaPublicationStatus, isFullyPosted } from './publishing.mjs'

const RANK = { high: 0, medium: 1, low: 2 }
const isOpen = (card) => !isDonePhase(card.phase)

// The three quick filters above the list. "To film" and "To edit" go by the footage status you set on an idea, so an
// idea only shows up there once it has one. Scheduled and posted ideas are done, so they're never in either.
export const QUICK_FILTERS = [
  { id: 'all', label: 'All ideas', test: () => true },
  { id: 'film', label: 'To film', test: (card) => isOpen(card) && ['not-filmed', 'partial'].includes(card.footage) },
  { id: 'edit', label: 'To edit', test: (card) => isOpen(card) && ['filmed', 'not-required'].includes(card.footage) },
]

export const quickCounts = (cards) => Object.fromEntries(QUICK_FILTERS.map((filter) => [filter.id, cards.filter(filter.test).length]))

// What the idea needs next, shown on its card: filming or editing when the footage status says so, otherwise its phase.
export function nextAction(card) {
  if (ideaPublicationStatus(card) === 'partially-posted') return { id: 'partial', label: 'Partially posted' }
  if (!isOpen(card)) return { id: card.phase, label: labelOf(PHASES, card.phase) }
  if (card.footage === 'not-filmed') return { id: 'film', label: 'To film' }
  if (card.footage === 'partial') return { id: 'film', label: 'Finish filming' }
  if (card.footage === 'filmed' || card.footage === 'not-required') return { id: 'edit', label: 'To edit' }
  return { id: card.phase || 'concept', label: labelOf(PHASES, card.phase) || 'Concept' }
}

export const SORTS = {
  rank: { label: 'Rank (your order)', compare: null }, // the backlog order: see rankOrder below
  newest: { label: 'Newest idea first', compare: (a, b) => (b.ideaDate || '').localeCompare(a.ideaDate || '') || (b.created || '').localeCompare(a.created || '') },
  postDate: { label: 'Post date (soonest first)', compare: (a, b) => (a.postDate || '9999').localeCompare(b.postDate || '9999') },
  priority: { label: 'Priority', compare: (a, b) => (RANK[a.priority] ?? 1) - (RANK[b.priority] ?? 1) || (a.postDate || '9999').localeCompare(b.postDate || '9999') },
}

// The filter menu's choices. A blank value means "any".
export const BLANK_FILTERS = { priority: '', phase: '', platform: '', series: '', pillar: '' }
export const activeFilterCount = (filters) => Object.values(filters).filter(Boolean).length

// The filter value for "no platform yet" / "no series".
export const NONE = 'none'

export function matchesFilters(card, filters) {
  if (filters.priority && card.priority !== filters.priority) return false
  if (filters.phase && card.phase !== filters.phase) return false
  // An idea is for any number of platforms: it matches if it's for the one chosen ("none": no platform yet).
  if (filters.platform && !(filters.platform === NONE ? !card.platforms?.length : card.platforms?.includes(filters.platform))) return false
  if (filters.series && (card.seriesId || NONE) !== filters.series) return false
  if (filters.pillar && (card.pillar || NONE) !== filters.pillar) return false
  return true
}

// Search looks at the words you'd remember an idea by: its reference (IDEA-012), title, destination, series, hooks, caption and notes.
export function matchesSearch(card, query, seriesNames = {}) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const haystack = [card.ref, card.title, card.destination, seriesNames[card.seriesId], card.inspiration, card.caption, card.notes, ...(card.hooks || [])]
    .filter(Boolean).join(' ').toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/** The bank's list: search and menu filters first (the quick-filter counts are taken from that), then the quick filter. */
export function bankView(cards, { query = '', filters = BLANK_FILTERS, quick = 'all', sort = 'rank', seriesNames = {} } = {}) {
  const matching = cards.filter((card) => matchesSearch(card, query, seriesNames) && matchesFilters(card, filters))
  const test = QUICK_FILTERS.find((filter) => filter.id === quick)?.test || QUICK_FILTERS[0].test
  const filtered = matching.filter(test)
  const rows = sort === 'rank' || !SORTS[sort] ? rankOrder(filtered) : filtered.sort(SORTS[sort].compare)
  return { rows, counts: quickCounts(matching) }
}

// Destinations you've used before, for the suggestions under the Destination field. Same place typed twice in
// different cases shows once, spelled the way it was first typed.
export function destinationsOf(cards) {
  const seen = new Map()
  for (const card of cards) {
    const name = String(card.destination || '').trim()
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name)
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

export const footageLabel = (id) => labelOf(FOOTAGE, id)

// ---- Series ------------------------------------------------------------------------------------------------------

export const seriesOf = (cards) => cards.filter((card) => card.kind === 'series').sort((a, b) => a.title.localeCompare(b.title))
export const seriesNamesOf = (cards) => Object.fromEntries(cards.filter((card) => card.kind === 'series').map((card) => [card.id, card.title]))
export const ideasInSeries = (cards, seriesId) => cards.filter((card) => card.kind === 'content' && card.seriesId === seriesId).length

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Why a series name can't be used, or '' if it's fine. Names are compared ignoring case and outer spaces. */
export function seriesNameProblem(cards, name, exceptId = '') {
  const clean = String(name || '').trim()
  if (!clean) return 'Give the series a name.'
  if (clean.length > 80) return 'Keep the name under 80 characters.'
  const taken = seriesOf(cards).find((series) => series.id !== exceptId && sameName(series.title, clean))
  return taken ? `There’s already a series called “${taken.title}”.` : ''
}

/** Every card after deleting a series: the series goes, its ideas stay and just have no series. */
export function withoutSeries(cards, seriesId, stamp) {
  return cards
    .filter((card) => !(card.kind === 'series' && card.id === seriesId))
    .map((card) => (card.kind === 'content' && card.seriesId === seriesId ? { ...card, seriesId: '', updated: stamp } : card))
}

// ---- The idea page ---------------------------------------------------------------------------------------------

// What a new idea starts with (the New idea page, Paste a list and the API): only the title is needed.
export const IDEA_DEFAULTS = {
  kind: 'content', phase: 'concept', priority: 'medium', types: [], platforms: [], publications: {}, analytics: {}, postDate: '',
  inspiration: '', hooks: [], caption: '', music: '', script: '', notes: '',
}

// The optional extras, blank. Older ideas get these when they're opened, so every field has something to show.
export const EXTRA_DEFAULTS = { destination: '', seriesId: '', pillar: '', footage: '', effort: '', preferredHook: '', shots: [] }

/** An idea as it would be saved: trimmed text, no empty hooks or shot lines, and a preferred hook that still exists. */
export function finishedIdea(draft) {
  const hooks = (draft.hooks || []).map((hook) => hook.trim()).filter(Boolean)
  const preferred = String(draft.preferredHook || '').trim()
  return {
    ...EXTRA_DEFAULTS,
    ...draft,
    title: String(draft.title || '').trim(),
    destination: String(draft.destination || '').trim(),
    hooks,
    preferredHook: hooks.includes(preferred) ? preferred : '',
    shots: (draft.shots || []).map((shot) => ({ ...shot, text: shot.text.trim() })).filter((shot) => shot.text),
  }
}

const EDITABLE = ['title', 'inspiration', 'destination', 'seriesId', 'pillar', 'effort', 'hooks', 'preferredHook', 'caption', 'script', 'music',
  'types', 'footage', 'shots', 'notes', 'platforms', 'publications', 'phase', 'priority', 'postDate', 'ideaDate', 'article', 'productionHours']

/** Whether the page has changes that haven't been saved, comparing what would be saved with what was loaded. */
export function hasUnsavedChanges(draft, saved) {
  const a = finishedIdea(draft)
  const b = finishedIdea(saved)
  return EDITABLE.some((field) => JSON.stringify(a[field] ?? '') !== JSON.stringify(b[field] ?? ''))
}

export const shotProgress = (shots = []) => ({ done: shots.filter((shot) => shot.done && shot.text.trim()).length, total: shots.filter((shot) => shot.text.trim()).length })

// ---- Rank (the backlog order) ----------------------------------------------------------------------------------
//
// Every idea can carry a "rank" number; the backlog shows ideas from the lowest number down, and an idea's rank #
// (1, 2, 3...) is its position in that order. Moving an idea gives it a number between its new neighbours, so only
// that one idea changes. Ideas that haven't been ranked yet (older ones) come after the ranked ones, highest
// priority first, then soonest post date, then newest.

export const RANK_STEP = 1000
const hasRank = (card) => Number.isFinite(card.rank)
const unrankedOrder = (a, b) => (RANK[a.priority] ?? 1) - (RANK[b.priority] ?? 1)
  || (a.postDate || '9999').localeCompare(b.postDate || '9999')
  || (b.ideaDate || '').localeCompare(a.ideaDate || '') || (b.created || '').localeCompare(a.created || '')

/** Ideas in backlog order. Ties are broken by id, so the order is the same everywhere. */
export function rankOrder(ideas) {
  return [...ideas].sort((a, b) => {
    if (hasRank(a) && hasRank(b)) return a.rank - b.rank || a.id.localeCompare(b.id)
    if (hasRank(a) !== hasRank(b)) return hasRank(a) ? -1 : 1
    return unrankedOrder(a, b) || a.id.localeCompare(b.id)
  })
}

/** In the active backlog: every idea that isn't posted on all its platforms (partly posted ones still have work left). */
export const inBacklog = (card) => !isFullyPosted(card)

/**
 * Each idea's rank # in the active backlog (1 = top), by id. Posted ideas have none. Counted across the whole backlog,
 * so filtering doesn't change it.
 */
export const rankNumbers = (ideas) => new Map(rankOrder(ideas.filter(inBacklog)).map((card, index) => [card.id, index + 1]))

/** The rank number for a new idea: after everything else. */
export const bottomRank = (ideas) => Math.max(0, ...ideas.filter(hasRank).map((card) => card.rank)) + RANK_STEP

/**
 * Moves one idea in the backlog. visibleIds: the ideas on screen, in order (the list may be filtered); toIndex: where
 * it was dropped among them. Returns only the ideas whose rank changed: usually just the one moved. If its neighbours
 * aren't ranked yet, or there's no room left between them, the whole backlog is numbered afresh, once.
 */
export function moveIdea(ideas, visibleIds, id, toIndex) {
  const order = rankOrder(ideas)
  const moving = order.find((card) => card.id === id)
  if (!moving) return []
  const visible = visibleIds.filter((other) => other !== id)
  const rest = order.filter((card) => card.id !== id)
  const target = Math.max(0, Math.min(toIndex, visible.length))
  // Where it lands in the full backlog: just before the idea it was dropped above, or just after the last one shown.
  let at = rest.length
  if (target < visible.length) at = rest.findIndex((card) => card.id === visible[target])
  else if (visible.length) at = rest.findIndex((card) => card.id === visible[visible.length - 1]) + 1
  const next = [...rest.slice(0, at), moving, ...rest.slice(at)]
  if (next.every((card, index) => card.id === order[index].id)) return []

  const before = next[at - 1]
  const after = next[at + 1]
  const roomy = (!before || hasRank(before)) && (!after || hasRank(after))
  if (roomy) {
    const rank = !before && !after ? RANK_STEP
      : !before ? after.rank - RANK_STEP
      : !after ? before.rank + RANK_STEP
      : (before.rank + after.rank) / 2
    const fits = (!before || rank > before.rank) && (!after || rank < after.rank)
    const room = !before || !after || after.rank - before.rank > 1e-6
    if (fits && room) return [{ ...moving, rank }]
  }
  // Number everything 1000, 2000, 3000... in the new order, and return the ideas that changed.
  return next.map((card, index) => ({ card, rank: (index + 1) * RANK_STEP })).filter(({ card, rank }) => card.rank !== rank).map(({ card, rank }) => ({ ...card, rank }))
}

/**
 * Moves ideas to positions in the active backlog. moves: [{ id, to }] with to = the 1-based position wanted, each id
 * and each position at most once (checked by the caller). The moved ideas land exactly at their positions; every other
 * backlog idea keeps its order and fills in around them; posted ideas aren't touched.
 * Returns { before, after } (backlog ids in order) and changed: the ideas whose rank number had to change (only the
 * moved ones when there's room between their new neighbours, otherwise the whole backlog renumbered once, no ties).
 */
export function rerank(ideas, moves) {
  const active = rankOrder(ideas.filter(inBacklog))
  const moving = new Set(moves.map((move) => move.id))
  const after = active.filter((card) => !moving.has(card.id))
  for (const move of [...moves].sort((a, b) => a.to - b.to)) {
    after.splice(Math.min(move.to, after.length + 1) - 1, 0, active.find((card) => card.id === move.id))
  }
  const before = active.map((card) => card.id)
  const order = after.map((card) => card.id)
  if (order.every((id, index) => id === before[index])) return { before, after: order, changed: [] }

  // Give each run of moved ideas numbers evenly between the unmoved ideas around it.
  const ranks = new Map()
  let fits = true
  for (let i = 0; i < after.length && fits; ) {
    if (!moving.has(after[i].id)) { i += 1; continue }
    let j = i
    while (j < after.length && moving.has(after[j].id)) j += 1
    const prev = after[i - 1]
    const next = after[j]
    const count = j - i
    if ((prev && !hasRank(prev)) || (next && !hasRank(next))) { fits = false; break }
    const low = prev ? prev.rank : (next ? next.rank - (count + 1) * RANK_STEP : 0)
    const high = next ? next.rank : low + (count + 1) * RANK_STEP
    if (!(high - low > (count + 1) * 1e-6)) { fits = false; break }
    for (let k = 0; k < count; k += 1) ranks.set(after[i + k].id, low + ((high - low) * (k + 1)) / (count + 1))
    i = j
  }
  if (fits) {
    const changed = after.filter((card) => ranks.has(card.id) && ranks.get(card.id) !== card.rank).map((card) => ({ ...card, rank: ranks.get(card.id) }))
    return { before, after: order, changed }
  }
  // No room (or unranked neighbours): number the whole backlog 1000, 2000, 3000... in the new order, once.
  const changed = after.map((card, index) => ({ card, rank: (index + 1) * RANK_STEP })).filter(({ card, rank }) => card.rank !== rank).map(({ card, rank }) => ({ ...card, rank }))
  return { before, after: order, changed }
}

/** The rank for a copy of an idea: just below the original (or at the bottom if the original isn't ranked). */
export function rankBelow(ideas, card) {
  if (!hasRank(card)) return bottomRank(ideas)
  const order = rankOrder(ideas)
  const after = order[order.findIndex((other) => other.id === card.id) + 1]
  return after && hasRank(after) ? (card.rank + after.rank) / 2 : card.rank + RANK_STEP
}

// ---- The board ------------------------------------------------------------------------------------------------

/**
 * Where a card ends up when dragged from one swimlane (platform) to another: that platform is swapped for the new
 * one; its other platforms stay. Dropping it in a lane it's already in, or in its own lane, only changes the phase.
 * "No platform yet" is the lane with id ''.
 */
export function movedPlatforms(platforms, fromLane, toLane) {
  if (fromLane === toLane || (toLane && platforms.includes(toLane))) return platforms
  const next = new Set(platforms.filter((id) => id !== fromLane))
  if (toLane) next.add(toLane)
  return PLATFORMS.map((platform) => platform.id).filter((id) => next.has(id))
}
