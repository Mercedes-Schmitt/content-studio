// Where an idea has been published: one record per platform, so the same idea (one script, one caption) can go out
// on TikTok one week and the blog the next. Stored on the card as
//   publications: { tiktok: { status, date, url, verified }, blog: { ... } }
// status: not-posted | scheduled | posted. date: when it actually went out ("YYYY-MM-DD"), kept even if the status
// changes back, so re-marking it posted restores it. url: optional link to the post. verified: false for a date that
// was carried over from the target post date when this was introduced, until you confirm it. Optional, stored only
// when set: time ("HH:MM", studio time) when it went out that day, for exact post ages; and, for an Instagram Reel,
// distribution (regular, trial-only or trial-shared); and account, the id of the social media account it goes out on.
//
// The idea's Posted phase follows these: it's set when every platform is posted, and cleared when one isn't any more
// (syncPhase). Picking the Posted phase marks every platform posted, today unless it already has a date (applyPhase).
// The creative phases (Concept, Script writing, Production, Scheduled) are otherwise yours to set.
import { PLATFORMS, ids } from './plannerFields.mjs'
import { accountPlatformFor } from './accounts.mjs'

export const PUBLICATION_STATUSES = [
  { id: 'not-posted', label: 'Not posted' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'posted', label: 'Posted' },
]
// The idea as a whole, worked out from its platforms.
export const IDEA_PUBLICATION_STATUSES = [
  { id: 'not-posted', label: 'Not posted' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'partially-posted', label: 'Partially posted' },
  { id: 'posted', label: 'Posted' },
]
export const URL_MAX = 500
// How an Instagram Reel was distributed: trial reels are shown to non-followers first.
export const REEL_DISTRIBUTIONS = [
  { id: 'regular', label: 'Regular reel' },
  { id: 'trial-only', label: 'Trial reel only (non-followers)' },
  { id: 'trial-shared', label: 'Trial reel, then shared to everyone' },
]
export const DISTRIBUTION_PLATFORM = 'ig-reel'
const DISTRIBUTION_IDS = REEL_DISTRIBUTIONS.map((item) => item.id)
/** A time of day: "HH:MM" (24-hour). */
export const isTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)

const PLATFORM_IDS = ids(PLATFORMS)
const STATUS_IDS = ids(PUBLICATION_STATUSES)
const BLANK = { status: 'not-posted', date: '', url: '', verified: true }
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
export const isUrl = (value) => typeof value === 'string' && value.length <= URL_MAX && /^https?:\/\/[^\s]+$/i.test(value)
const platformsOf = (card) => card.platforms || []

/**
 * Cleans what was saved into the stored shape. Records for platforms that aren't selected are kept (hidden), so
 * unticking a platform by mistake and ticking it again loses nothing. Records with nothing in them are dropped.
 *
 * Ideas from before this existed (no "publications" at all) get one carried over from their phase:
 * - Posted with one platform: posted on it, dated by the target post date (unverified), or undated if there's none.
 * - Posted with several: posted on each, undated: nothing says they all went out on the same day.
 * - Anything else: nothing posted.
 */
export function cleanPublications(raw, platforms = raw.platforms || []) {
  if (raw.publications === undefined) {
    if (raw.phase !== 'posted' || !platforms.length) return {}
    const date = platforms.length === 1 && isDate(raw.postDate) ? raw.postDate : ''
    return Object.fromEntries(platforms.map((id) => [id, { status: 'posted', date, url: '', verified: !date }]))
  }
  const source = raw.publications && typeof raw.publications === 'object' && !Array.isArray(raw.publications) ? raw.publications : {}
  const out = {}
  for (const id of PLATFORM_IDS) {
    const item = source[id]
    if (!item || typeof item !== 'object') continue
    const clean = {
      status: STATUS_IDS.includes(item.status) ? item.status : 'not-posted',
      date: isDate(item.date) ? item.date : '',
      url: isUrl(String(item.url || '').trim()) ? String(item.url).trim() : '',
      verified: item.verified !== false || !isDate(item.date),
      ...(isDate(item.date) && isTime(item.time) && { time: item.time }),
      ...(id === DISTRIBUTION_PLATFORM && DISTRIBUTION_IDS.includes(item.distribution) && { distribution: item.distribution }),
      // The account it goes out on (an account card's id; see shared/accounts.mjs). cleanCards drops one that doesn't exist.
      ...(accountPlatformFor(id) && typeof item.account === 'string' && item.account.trim() && { account: item.account.trim().slice(0, 64) }),
    }
    if (clean.status !== 'not-posted' || clean.date || clean.url || clean.account) out[id] = clean
  }
  return out
}

/** When a platform's post went out: "YYYY-MM-DDTHH:MM" when its time is known, else "YYYY-MM-DD", else ''. */
export function publishedAt(card, platform) {
  const { date, time } = publicationOf(card, platform)
  return date ? (time ? `${date}T${time}` : date) : ''
}

/** One platform's record (blank if there isn't one). */
export const publicationOf = (card, platform) => ({ ...BLANK, ...(card.publications || cleanPublications(card))[platform] })

/** The records for the platforms the idea is for, in platform order: [{ platform, status, date, url, verified }]. */
export const publicationsOf = (card) => platformsOf(card).map((platform) => ({ platform, ...publicationOf(card, platform) }))

/** Posted records only, each one a "platform publication". */
export const postedOn = (card) => publicationsOf(card).filter((item) => item.status === 'posted')

/**
 * The idea's publication status: posted (every platform posted), partially-posted (some), scheduled (none posted, one
 * scheduled), or not-posted. An idea with no platforms goes by its phase.
 */
export function ideaPublicationStatus(card) {
  const list = publicationsOf(card)
  if (!list.length) return card.phase === 'posted' ? 'posted' : card.phase === 'scheduled' ? 'scheduled' : 'not-posted'
  const posted = list.filter((item) => item.status === 'posted').length
  if (posted === list.length) return 'posted'
  if (posted > 0) return 'partially-posted'
  return list.some((item) => item.status === 'scheduled') ? 'scheduled' : 'not-posted'
}
export const isFullyPosted = (card) => ideaPublicationStatus(card) === 'posted'
/** Out on at least one platform (or, with no platforms, in the Posted phase). */
export const isPublished = (card) => ['posted', 'partially-posted'].includes(ideaPublicationStatus(card))

/**
 * Changes one platform's record. changes: { status?, date?, url? }. Marking it posted with no date gives it today's
 * date. A date you set or confirm is verified. Returns the new card (the Posted phase follows, see syncPhase).
 */
export function setPublication(card, platform, changes, today) {
  const current = publicationOf(card, platform)
  const next = { ...current, ...changes }
  if ('date' in changes) next.verified = true
  if (next.status === 'posted' && !next.date) { next.date = today; next.verified = true }
  const publications = { ...(card.publications || cleanPublications(card)), [platform]: next }
  return syncPhase({ ...card, publications })
}

/** Confirms a carried-over date as right. */
export const confirmDate = (card, platform) => ({ ...card, publications: { ...(card.publications || {}), [platform]: { ...publicationOf(card, platform), verified: true } } })

/**
 * Keeps the Posted phase in step with the platforms: Posted when every platform is posted; back to Scheduled when one
 * isn't (a platform was added, or one was marked not posted). Ideas without platforms keep the phase you picked.
 */
export function syncPhase(card) {
  if (!platformsOf(card).length) return card
  const all = isFullyPosted(card)
  if (all && card.phase !== 'posted') return { ...card, phase: 'posted' }
  if (!all && card.phase === 'posted') return { ...card, phase: 'scheduled' }
  return card
}

/**
 * Sets the phase. Picking Posted marks every platform posted (today, unless it already has a date). Moving a fully
 * posted idea out of Posted marks its platforms Scheduled again (their dates are kept, in case it's moved back).
 */
export function applyPhase(card, phase, today) {
  const platforms = platformsOf(card)
  if (!platforms.length || phase === card.phase) return { ...card, phase }
  const publications = { ...(card.publications || cleanPublications(card)) }
  if (phase === 'posted') {
    for (const id of platforms) {
      const item = publicationOf(card, id)
      if (item.status !== 'posted') publications[id] = { ...item, status: 'posted', date: item.date || today, verified: item.date ? item.verified : true }
    }
  } else if (card.phase === 'posted' && isFullyPosted(card)) {
    for (const id of platforms) publications[id] = { ...publicationOf(card, id), status: 'scheduled' }
  }
  return { ...card, publications, phase }
}
