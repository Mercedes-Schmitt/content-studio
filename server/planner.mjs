// The Content Planner's cards. Every save is checked and cleaned here, so a bad request can never store a malformed
// card. (Where cards are kept is in cardStore.mjs.)
import { cleanAnalytics } from '../shared/analytics.mjs'
import { accountPlatformFor, cleanAccount } from '../shared/accounts.mjs'
import { cleanAccountSnapshots } from '../shared/accountAnalytics.mjs'
import { cleanPublications, syncPhase } from '../shared/publishing.mjs'
import { CATEGORIES, EFFORTS, FOOTAGE, LIMITS, OLD_STAGE_TO_PHASE, PHASES, PILLARS, PRIORITIES as PRIORITY_LIST, TYPES, ids, platformsFrom } from '../shared/plannerFields.mjs'

// A blog story's file name: lowercase words joined by hyphens.
const ARTICLE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const PHASE_IDS = ids(PHASES)
export const PRIORITIES = ids(PRIORITY_LIST)
const TYPE_IDS = ids(TYPES)
const CATEGORY_IDS = ids(CATEGORIES)
const PILLAR_IDS = ids(PILLARS)
const FOOTAGE_IDS = ids(FOOTAGE)
const EFFORT_IDS = ids(EFFORTS)
export const SERIES_NAME_MAX = LIMITS.seriesName

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)

// Keeps only well-formed cards and only the fields the planner knows about. Cards without a title are dropped.
export function cleanCards(input) {
  if (!Array.isArray(input)) throw new Error('cards must be a list')
  const seen = new Set()
  const cards = []
  for (const raw of input.slice(0, 2000)) {
    if (!raw || typeof raw !== 'object') continue
    const id = text(raw.id, 64)
    const title = text(raw.title, LIMITS.title)
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    const card = {
      id,
      kind: CATEGORY_IDS.includes(raw.kind) ? raw.kind : 'content',
      title,
      notes: text(raw.notes, LIMITS.notes),
      priority: PRIORITIES.includes(raw.priority) ? raw.priority : 'medium',
      created: text(raw.created, 40),
      updated: text(raw.updated, 40),
    }
    // Content ideas: everything the idea bank, calendar and board show. Older cards (stage, due, a list of
    // platforms) are carried over to the new fields so nothing typed earlier is lost.
    if (card.kind === 'content') {
      const hooks = (Array.isArray(raw.hooks) ? raw.hooks : typeof raw.hooks === 'string' ? [raw.hooks] : [])
        .map((hook) => text(hook, LIMITS.hook)).filter(Boolean).slice(0, LIMITS.hooks)
      const preferredHook = text(raw.preferredHook, LIMITS.hook)
      Object.assign(card, {
        phase: PHASE_IDS.includes(raw.phase) ? raw.phase : OLD_STAGE_TO_PHASE[raw.stage] || 'concept',
        types: Array.isArray(raw.types) ? TYPE_IDS.filter((type) => raw.types.includes(type)) : [],
        platforms: platformsFrom(raw),
        postDate: isDate(raw.postDate) ? raw.postDate : raw.postDate === undefined && isDate(raw.due) ? raw.due : '',
        ideaDate: isDate(raw.ideaDate) ? raw.ideaDate : isDate(String(raw.created || '').slice(0, 10)) ? String(raw.created).slice(0, 10) : '',
        inspiration: text(raw.inspiration, LIMITS.inspiration),
        hooks,
        caption: text(raw.caption, LIMITS.caption),
        music: text(raw.music, LIMITS.music),
        script: text(raw.script, LIMITS.script),
        // Optional extras (all blank on older ideas).
        destination: text(raw.destination, LIMITS.destination),
        seriesId: text(raw.seriesId, 64),
        pillar: PILLAR_IDS.includes(raw.pillar) ? raw.pillar : '',
        footage: FOOTAGE_IDS.includes(raw.footage) ? raw.footage : '',
        effort: EFFORT_IDS.includes(raw.effort) ? raw.effort : '',
        preferredHook: hooks.includes(preferredHook) ? preferredHook : '',
        shots: cleanShots(raw.shots),
        // Hours spent making it (optional): kept only when it's a sensible number.
        ...(Number.isFinite(raw.productionHours) && raw.productionHours >= 0 && raw.productionHours <= 1000 && { productionHours: Math.round(raw.productionHours * 100) / 100 }),
        // The blog article this idea became (its file name in the site repo), linked on the Blog Articles page.
        ...(ARTICLE_SLUG.test(String(raw.article || '')) && { article: raw.article }),
        // Position in the backlog (lower = higher up). Missing on ideas that haven't been ranked yet.
        ...(Number.isFinite(raw.rank) && { rank: raw.rank }),
      })
      // Where it's been published, per platform (ideas from before get theirs from the phase; see publishing.mjs).
      // The Posted phase always matches: Posted exactly when every platform is posted.
      card.publications = cleanPublications({ ...raw, phase: card.phase }, card.platforms)
      card.phase = syncPhase(card).phase
      // Performance snapshots per platform (shared/analytics.mjs). Notes typed before this existed stay as they are.
      card.analytics = cleanAnalytics(raw.analytics)
    }
    // SEO to-dos carry what the report said about them, and whether they're done.
    if (card.kind === 'series') card.title = title.slice(0, SERIES_NAME_MAX)
    if (card.kind === 'account') {
      const account = cleanAccount(raw)
      if (!account) { seen.delete(id); continue }
      Object.assign(card, account, { snapshots: cleanAccountSnapshots(raw.snapshots, account.platform) })
    }
    if (card.kind === 'seo') {
      Object.assign(card, {
        seoKey: text(raw.seoKey, 400),
        site: text(raw.site, 100),
        area: text(raw.area, 10),
        effort: ['Easy', 'Medium', 'Hard'].includes(raw.effort) ? raw.effort : '',
        where: text(raw.where, 300),
        url: /^https?:\/\//.test(raw.url || '') ? text(raw.url, 500) : '',
        reportPriority: PRIORITIES.includes(raw.reportPriority) ? raw.reportPriority : card.priority,
        done: Boolean(raw.done),
        doneBy: raw.doneBy === 'report' ? 'report' : raw.done ? 'me' : '',
        doneAt: raw.done ? text(raw.doneAt, 40) : '',
      })
    }
    cards.push(card)
  }
  // An idea can only point at a series that exists. A deleted series leaves its ideas with no series.
  const seriesIds = new Set(cards.filter((card) => card.kind === 'series').map((card) => card.id))
  for (const card of cards) if (card.kind === 'content' && card.seriesId && !seriesIds.has(card.seriesId)) card.seriesId = ''
  // A publication can only be linked to an account that exists, on the right network (an Instagram account for a Reel).
  const accountPlatforms = new Map(cards.filter((card) => card.kind === 'account').map((card) => [card.id, card.platform]))
  for (const card of cards) {
    if (card.kind !== 'content') continue
    for (const [platform, record] of Object.entries(card.publications || {})) {
      if (!record.account || accountPlatforms.get(record.account) === accountPlatformFor(platform)) continue
      const { account, ...rest } = record // eslint-disable-line no-unused-vars
      if (rest.status !== 'not-posted' || rest.date || rest.url) card.publications[platform] = rest
      else delete card.publications[platform]
    }
  }
  return cards
}

// The shot list: each line has its own id, its text, and whether it's been filmed. Empty lines are dropped.
function cleanShots(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const shots = []
  for (const raw of list.slice(0, LIMITS.shots)) {
    const id = text(raw?.id, 64)
    const label = text(raw?.text, LIMITS.shot)
    if (!id || !label || seen.has(id)) continue
    seen.add(id)
    shots.push({ id, text: label, done: raw.done === true })
  }
  return shots
}
