// Everything the dashboard shows, worked out from the planner's cards. Plain functions with no page code, so every
// number can be tested. Nothing here changes a card: recommendations are only shown.
//
// Words used below (the rules are in publishing.mjs):
// - posted: posted on every platform it's for. Open: everything else, including partially posted ideas, which
//   still have platforms to go.
// - published: out on at least one platform. A "platform publication" is one platform an idea was posted on, so an
//   idea posted on TikTok and Instagram is 1 published idea and 2 platform publications.
// - published date: the date recorded for each platform. Target post dates are only for planning. A publication
//   with no date is left out of anything that looks at dates (and counted as "undated"); dates carried over from
//   target post dates are flagged as unverified until confirmed.
import { PHASES, PILLARS, PLATFORMS, labelOf, writingLabel } from './plannerFields.mjs'
import { rankNumbers, rankOrder, seriesOf } from './ideaBank.mjs'
import { LIST_LENGTHS, PERIODS, POSTING_GOALS } from './dashboardSettings.mjs'
import { addDays, inDays } from './dates.mjs'
import { ideaPublicationStatus, isFullyPosted, isPublished, postedOn, publicationsOf } from './publishing.mjs'

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 }
export const isPosted = isFullyPosted
/** The dates an idea was published (one per posted platform that has a date). */
const publishedDates = (card) => postedOn(card).map((item) => item.date).filter(Boolean)
const platformsOf = (card) => card.platforms || []

// ---- What to do next -----------------------------------------------------------------------------------------

// A blog post is written, so it has no footage to film. Neither has an idea whose only content type is a written article.
const isBlogOnly = (card) => platformsOf(card).length === 1 && platformsOf(card)[0] === 'blog'
const isWrittenOnly = (card) => isBlogOnly(card) || ((card.types || []).length > 0 && card.types.every((type) => type === 'article'))
const blank = (text) => !String(text || '').trim()

// Content types that need no script: a photo carousel, a music-only edit, an effortless edit. Any other type (voice
// over, UGC, sponsored...) needs one, and so does an idea with no type yet: without knowing, it isn't called ready.
const NO_SCRIPT_TYPES = ['photo', 'music-edit', 'effortless']
export function needsScript(card) {
  if (isBlogOnly(card)) return true // the article outline
  const types = card.types || []
  return !(types.length && types.every((type) => NO_SCRIPT_TYPES.includes(type)))
}

/**
 * The suggested next step for an unpublished idea: { id, label, why }. Checked in this order, first match wins:
 * Scheduled → Develop (script or prep missing) → Film / Complete filming / Check footage (by footage status) →
 * Edit (footage ready, production not started) → Complete caption → Finalize. Where a field isn't filled in, the
 * step asks for it rather than calling the idea ready.
 */
export function nextStep(card) {
  if (ideaPublicationStatus(card) === 'partially-posted') {
    const left = publicationsOf(card).filter((item) => item.status !== 'posted').map((item) => labelOf(PLATFORMS, item.platform))
    return { id: 'post-rest', label: `Post on ${left.join(', ')}`, why: 'Posted on some platforms, not all yet.' }
  }
  if (card.phase === 'scheduled') return { id: 'scheduled', label: 'Scheduled', why: 'Booked to post.' }
  if (card.phase === 'posted') return { id: 'posted', label: 'Posted', why: 'Already out.' }
  const scriptName = writingLabel(platformsOf(card), 'script').toLowerCase()
  if (needsScript(card) && blank(card.script)) return { id: 'develop', label: 'Develop', why: `No ${scriptName} yet.` }
  if ((card.types || []).includes('music-edit') && blank(card.music)) return { id: 'develop', label: 'Develop', why: 'No music picked yet.' }
  if (!isWrittenOnly(card)) {
    if (card.footage === 'not-filmed') return { id: 'film', label: 'Film', why: 'Footage not filmed.' }
    if (card.footage === 'partial') return { id: 'complete-filming', label: 'Complete filming', why: 'Partly filmed.' }
    if (!card.footage) return { id: 'check-footage', label: 'Check footage', why: 'Footage status not set.' }
    if (card.phase !== 'production') return { id: 'edit', label: 'Edit', why: 'Footage ready; editing not started.' }
  } else if (card.phase !== 'production' && !blank(card.caption)) {
    return { id: 'edit', label: 'Edit', why: 'Draft written; editing not started.' }
  }
  const captionName = writingLabel(platformsOf(card), 'caption').toLowerCase()
  if (blank(card.caption)) return { id: 'caption', label: `Complete ${captionName}`, why: `No ${captionName} yet.` }
  return { id: 'finalize', label: 'Finalize', why: 'Everything needed is there.' }
}

// ---- The parts of the dashboard ----------------------------------------------------------------------------

function summaryCards(ideas, { today }) {
  const published = ideas.filter(isPublished)
  const open = ideas.filter((card) => !isPosted(card))
  const dueTo = addDays(today, PERIODS.due - 1)
  const due = open.filter((card) => inDays(card.postDate, today, dueTo))
  const posts = published.flatMap(postedOn)
  return {
    published: {
      ideas: published.length, // each idea once, however many platforms it's on
      posts: posts.length, // platform publications
      partial: published.filter((card) => ideaPublicationStatus(card) === 'partially-posted').length,
      byPlatform: PLATFORMS.map((p) => ({ id: p.id, label: p.label, count: posts.filter((item) => item.platform === p.id).length })).filter((row) => row.count),
      noPlatform: published.filter((card) => !platformsOf(card).length).length,
    },
    open: { total: open.length, high: open.filter((card) => card.priority === 'high').length },
    due: { total: due.length, scheduled: due.filter((card) => card.phase === 'scheduled').length, days: PERIODS.due },
    footage: { filmed: open.filter((card) => card.footage === 'filmed').length },
  }
}

/** Unpublished ideas that are overdue or due within the next days, soonest first, then priority, then backlog rank. */
function upNext(ideas, { today, ranks }) {
  const to = addDays(today, PERIODS.due - 1)
  const list = ideas
    .filter((card) => !isPosted(card) && card.postDate && card.postDate <= to)
    .sort((a, b) => a.postDate.localeCompare(b.postDate)
      || (PRIORITY_ORDER[a.priority] ?? 1) - (PRIORITY_ORDER[b.priority] ?? 1)
      || (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity)
      || a.id.localeCompare(b.id))
    .map((card) => ({ card, rank: ranks.get(card.id), overdue: card.postDate < today, step: nextStep(card) }))
  return { items: list.slice(0, LIST_LENGTHS.next), more: Math.max(0, list.length - LIST_LENGTHS.next), overdue: list.filter((item) => item.overdue).length, days: PERIODS.due }
}

export const UNCLASSIFIED = 'none'
const PILLAR_ROWS = [...PILLARS, { id: UNCLASSIFIED, label: 'Unclassified' }]

/** Ideas by content pillar: every pillar (zeros too) and Unclassified, each with its count, share and ideas. */
export function pillarSpread(cards) {
  const total = cards.length
  return {
    total,
    rows: PILLAR_ROWS.map((pillar) => {
      const matching = cards.filter((card) => (card.pillar || UNCLASSIFIED) === pillar.id)
      return { id: pillar.id, label: pillar.label, count: matching.length, percent: total ? Math.round((matching.length / total) * 100) : 0, ideas: matching }
    }),
  }
}

// Each idea counts once: "recent" includes an idea if any of its platforms was published in the period.
function balance(ideas, { today }) {
  const published = ideas.filter(isPublished)
  const from = addDays(today, -(PERIODS.balance - 1))
  return {
    recent: {
      ...pillarSpread(published.filter((card) => publishedDates(card).some((date) => inDays(date, from, today)))),
      undated: published.filter((card) => !publishedDates(card).length).length,
      days: PERIODS.balance,
    },
    all: pillarSpread(published),
    backlog: pillarSpread(ideas.filter((card) => !isPublished(card))), // not out anywhere yet
  }
}

/**
 * The posts that count toward one posting goal: posted on the goal's platform, with a published date from `from` to
 * `today` (both included). Drafts, scheduled posts and posts with no date never count. A date carried over from a
 * target post date counts, and is flagged (verified: false) so it can be confirmed. Each idea counts once.
 */
export function goalPosts(ideas, goal, { from, today }) {
  const seen = new Set()
  const counted = []
  for (const card of ideas) {
    if (seen.has(card.id)) continue
    const post = postedOn(card).find((item) => item.platform === goal.platform)
    if (!post || !inDays(post.date, from, today)) continue
    seen.add(card.id)
    counted.push({ card, ...post })
  }
  return counted
}

/** Where a count stands against a goal: reached at `min`, over above `max` (going over is fine, never a failure). */
export const goalStatus = (count, { min, max = min }) => ({ reached: count >= min, over: count > max, left: Math.max(0, min - count) })

/** Progress toward each weekly posting goal: posts on that platform with a published date in the period. */
function rhythm(ideas, { today, goals }) {
  const from = addDays(today, -(PERIODS.rhythm - 1))
  return goals.map((goal) => {
    const counted = goalPosts(ideas, goal, { from, today })
    const max = goal.max ?? goal.min
    const unverified = counted.filter((item) => !item.verified).length
    return { ...goal, max, count: counted.length, unverified, ...goalStatus(counted.length, { min: goal.min, max }), days: PERIODS.rhythm }
  })
}

function backlogTop(ideas, { ranks }) {
  return rankOrder(ideas.filter((card) => !isPosted(card))).slice(0, LIST_LENGTHS.backlog).map((card) => ({ card, rank: ranks.get(card.id) }))
}

function seriesHealth(cards, ideas) {
  return seriesOf(cards).map((series) => {
    const inSeries = ideas.filter((card) => card.seriesId === series.id)
    return { id: series.id, name: series.title, posted: inSeries.filter(isPosted).length, partial: inSeries.filter((card) => ideaPublicationStatus(card) === 'partially-posted').length, open: inSeries.filter((card) => !isPosted(card)).length }
  })
}

const PIPELINE_PHASES = ['concept', 'script', 'production', 'scheduled']
function pipeline(ideas) {
  const open = ideas.filter((card) => !isPosted(card))
  // An open idea is never in the Posted phase (it follows the platforms), but count one there as Scheduled to be safe.
  const phaseOf = (card) => (card.phase === 'posted' ? 'scheduled' : card.phase)
  return PIPELINE_PHASES.map((id) => ({ id, label: labelOf(PHASES, id), count: open.filter((card) => phaseOf(card) === id).length }))
}

/**
 * The whole dashboard from every planner card. today: "YYYY-MM-DD" in the studio's timezone (see shared/dates.mjs).
 * goals: the weekly posting goals (from dashboardSettings.mjs unless a test passes others).
 */
export function dashboard(cards, { today, goals = POSTING_GOALS }) {
  const ideas = cards.filter((card) => card.kind === 'content')
  const ranks = rankNumbers(ideas) // the same rank # the Idea Bank shows
  return {
    today,
    summary: summaryCards(ideas, { today }),
    next: upNext(ideas, { today, ranks }),
    balance: balance(ideas, { today }),
    rhythm: rhythm(ideas, { today, goals }),
    backlog: backlogTop(ideas, { ranks }),
    series: seriesHealth(cards, ideas),
    pipeline: pipeline(ideas),
  }
}
