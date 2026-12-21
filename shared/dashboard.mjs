// The numbers on the home dashboard, worked out from the planner's cards. Plain functions so they can be tested.
import { isDonePhase } from './plannerFields.mjs'

const blankCounts = () => ({ high: 0, medium: 0, low: 0, total: 0 })

const count = (cards) => {
  const counts = blankCounts()
  for (const card of cards) {
    counts[['high', 'medium', 'low'].includes(card.priority) ? card.priority : 'medium'] += 1
    counts.total += 1
  }
  return counts
}

// A content idea is open until it's Scheduled or Posted; an SEO to-do is open until it's ticked off (the same rule as
// the SEO page).
export const isOpenContent = (card) => card.kind === 'content' && !isDonePhase(card.phase)
export const isOpenSeo = (card) => card.kind === 'seo' && !card.done

// When a to-do was finished: the moment it was ticked, or (for older ones) when it was last changed.
export const completedAt = (card) => card.doneAt || card.updated || ''

/**
 * today: "YYYY-MM-DD" where you are. now: a Date (used for "in the last 7 days").
 * Returns open counts by priority, what's closest to done, the next posts, and recent progress.
 */
export function summarize(cards, { today, now = new Date() }) {
  const content = cards.filter(isOpenContent)
  const seo = cards.filter(isOpenSeo)
  const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString()

  const phase = (id) => content.filter((card) => card.phase === id).length
  const upcoming = cards
    .filter((card) => card.kind === 'content' && card.postDate && card.postDate >= today)
    .sort((a, b) => a.postDate.localeCompare(b.postDate) || a.title.localeCompare(b.title))
  const pastDate = content.filter((card) => card.postDate && card.postDate < today)

  return {
    content: {
      open: count(content),
      pipeline: { concept: phase('concept'), script: phase('script'), production: phase('production') },
      upcoming: upcoming.slice(0, 3),
      pastDate: pastDate.length,
      noDate: content.filter((card) => !card.postDate).length,
    },
    seo: {
      open: count(seo),
      easy: seo.filter((card) => card.effort === 'Easy').length,
      doneThisWeek: cards.filter((card) => card.kind === 'seo' && card.done && completedAt(card) >= weekAgo).length,
    },
  }
}

/** "today", "yesterday" or "N days ago" for the date part of an ISO timestamp, in local time. */
export function daysAgo(iso, now = new Date()) {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((midnight(now) - midnight(then)) / 86400000)
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
}
