import { PHASES, PLATFORMS, PRIORITIES, TYPES, labelOf } from '../../shared/plannerFields.mjs'
import { EXTRA_DEFAULTS, IDEA_DEFAULTS } from '../../shared/ideaBank.mjs'

export { PHASES, PLATFORMS, PRIORITIES, TYPES, labelOf }

export const RANK = { high: 0, medium: 1, low: 2 }
export const phaseIndex = (id) => PHASES.findIndex((phase) => phase.id === id)
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)
export const now = () => new Date().toISOString()
// Today's date where you are (not UTC), as YYYY-MM-DD.
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export const formatDate = (iso, withYear = false) => {
  if (!iso) return ''
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) })
}

export const blankIdea = (fields = {}) => ({ id: newId(), title: '', ...IDEA_DEFAULTS, ideaDate: today(), ...EXTRA_DEFAULTS, ...fields })

// A copy for another platform: everything carries over except the phase (back to Concept) and the platform.
export const duplicateOf = (card) => ({ ...card, id: newId(), ref: '', version: undefined, phase: 'concept', platform: '', created: '', updated: '' })

export function PlatformIcon({ id, size = 16 }) {
  const platform = PLATFORMS.find((item) => item.id === id)
  if (!platform) return null
  return (
    <svg className="platform-icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path d={platform.icon.path} fill={platform.icon.color} />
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
