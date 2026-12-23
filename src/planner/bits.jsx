import { PHASES, PLATFORMS, PRIORITIES, TYPES, labelOf } from '../../shared/plannerFields.mjs'
import { EXTRA_DEFAULTS, IDEA_DEFAULTS } from '../../shared/ideaBank.mjs'
import { PUBLICATION_STATUSES, publicationOf } from '../../shared/publishing.mjs'
import { localNow, localToday } from '../../shared/dates.mjs'

export { PHASES, PLATFORMS, PRIORITIES, TYPES, labelOf }

export const RANK = { high: 0, medium: 1, low: 2 }
export const phaseIndex = (id) => PHASES.findIndex((phase) => phase.id === id)
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)
export const now = () => new Date().toISOString()
// Today's date as YYYY-MM-DD, in the studio's timezone once /api/me has said what it is (App sets it), otherwise
// where this browser is.
let studioTimeZone = ''
export const setStudioTimeZone = (timeZone) => { studioTimeZone = timeZone || '' }
export const today = () => {
  if (studioTimeZone) return localToday(studioTimeZone)
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// The date and time now ("YYYY-MM-DDTHH:MM"), in the studio's timezone once known, otherwise this browser's.
export const nowLocal = () => localNow(studioTimeZone || Intl.DateTimeFormat().resolvedOptions().timeZone)
export const studioZone = () => studioTimeZone

export const formatDate = (iso, withYear = false) => {
  if (!iso) return ''
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) })
}

export const blankIdea = (fields = {}) => ({ id: newId(), title: '', ...IDEA_DEFAULTS, ideaDate: today(), ...EXTRA_DEFAULTS, ...fields })

// A copy to make a variation: everything carries over (platforms too) except the phase, which goes back to Concept.
// A copy starts again: not published anywhere and no analytics (those belong to the original's posts).
export const duplicateOf = (card) => ({ ...card, id: newId(), ref: '', version: undefined, phase: 'concept', publications: {}, analytics: {}, article: '', created: '', updated: '' })

/**
 * Every platform an idea is for, as icons (with their names for screen readers), or nothing. With card, each icon
 * also shows where it's published: a green tick for posted, an amber dot for scheduled, nothing for not posted.
 */
export function PlatformIcons({ ids = [], size = 16, card = null }) {
  const list = PLATFORMS.filter((platform) => ids.includes(platform.id))
  if (!list.length) return null
  const statusOf = (id) => (card ? publicationOf(card, id).status : '')
  const describe = list.map((platform) => (card ? `${platform.label}: ${labelOf(PUBLICATION_STATUSES, statusOf(platform.id)).toLowerCase()}` : platform.label)).join(', ')
  return (
    <span className="platform-icons" role="img" aria-label={describe} title={describe}>
      {list.map((platform) => <span key={platform.id} className={`pub-icon pub-${statusOf(platform.id) || 'none'}`}><PlatformIcon id={platform.id} size={size} /></span>)}
    </span>
  )
}

export function PlatformIcon({ id, size = 16 }) {
  const platform = PLATFORMS.find((item) => item.id === id)
  if (!platform) return null
  return (
    <svg className="platform-icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path d={platform.icon.path} fill={platform.icon.color} fillRule={platform.icon.fillRule} />
    </svg>
  )
}

export function TypeTags({ types }) {
  if (!types?.length) return null
  return <span className="type-tags">{types.map((type) => <span key={type} className={`type-tag type-${type}`}>{labelOf(TYPES, type)}</span>)}</span>
}

export function PriorityBadge({ priority }) {
  return <span className={`priority ${priority}`}>{labelOf(PRIORITIES, priority)}</span>
}
