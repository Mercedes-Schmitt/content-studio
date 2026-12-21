// The API's view of a content idea: field names (snake_case, as outside apps expect), how each maps to the stored
// card, how it's checked, and the compact and full shapes returned. Every list of allowed values and every length
// limit comes from shared/plannerFields.mjs, the same source the website and its save check use.
import { EFFORTS, FOOTAGE, LIMITS, PHASES, PILLARS, PLATFORMS, PRIORITIES, TYPES, ids, writingLabels } from '../../shared/plannerFields.mjs'
import { shotProgress } from '../../shared/ideaBank.mjs'

// group: where the field sits in a full idea. creative: holds writing that a replace would lose. append: can be
// added to with "append" instead of replaced. clearable: may be set to null to clear it.
export const IDEA_FIELDS = [
  { name: 'title', key: 'title', group: 'concept', type: 'string', max: LIMITS.title, clearable: false },
  { name: 'inspiration', key: 'inspiration', group: 'concept', type: 'string', max: LIMITS.inspiration, creative: true },
  { name: 'destination', key: 'destination', group: 'concept', type: 'string', max: LIMITS.destination },
  { name: 'series_id', key: 'seriesId', group: 'concept', type: 'series' },
  { name: 'content_pillar', key: 'pillar', group: 'concept', type: 'enum', values: ids(PILLARS) },
  { name: 'estimated_effort', key: 'effort', group: 'concept', type: 'enum', values: ids(EFFORTS) },
  { name: 'hooks', key: 'hooks', group: 'creative', type: 'strings', max: LIMITS.hook, maxItems: LIMITS.hooks, creative: true, append: true },
  { name: 'preferred_hook', key: 'preferredHook', group: 'creative', type: 'string', max: LIMITS.hook },
  { name: 'caption', key: 'caption', group: 'creative', type: 'string', max: LIMITS.caption, creative: true },
  { name: 'script', key: 'script', group: 'creative', type: 'string', max: LIMITS.script, creative: true },
  { name: 'music', key: 'music', group: 'creative', type: 'string', max: LIMITS.music, creative: true },
  { name: 'content_types', key: 'types', group: 'production', type: 'enums', values: ids(TYPES) },
  { name: 'footage_status', key: 'footage', group: 'production', type: 'enum', values: ids(FOOTAGE) },
  { name: 'shot_list', key: 'shots', group: 'production', type: 'shots', max: LIMITS.shot, maxItems: LIMITS.shots, creative: true, append: true },
  { name: 'notes', key: 'notes', group: 'production', type: 'string', max: LIMITS.notes, creative: true, append: true },
  { name: 'platforms', key: 'platforms', group: 'publishing', type: 'enums', values: ids(PLATFORMS), append: true },
  { name: 'phase', key: 'phase', group: 'publishing', type: 'enum', values: ids(PHASES), clearable: false },
  { name: 'priority', key: 'priority', group: 'publishing', type: 'enum', values: ids(PRIORITIES), clearable: false },
  { name: 'target_post_date', key: 'postDate', group: 'publishing', type: 'date' },
  { name: 'idea_date', key: 'ideaDate', group: 'publishing', type: 'date' },
]
export const FIELD = Object.fromEntries(IDEA_FIELDS.map((field) => [field.name, field]))
export const GROUPS = ['concept', 'creative', 'production', 'publishing']

// Set by the system, never by a client.
export const PROTECTED_FIELDS = ['id', 'ref', 'rank', 'version', 'created_at', 'updated_at', 'kind', 'created', 'updated', 'created_by', 'owner', 'user_id']

/** An API error: code (machine-readable), message (for people), status, and optional per-field details. */
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}
export const fieldError = (field, code, message) => ({ field, code, message })

const blankOf = (field) => (['strings', 'enums', 'shots'].includes(field.type) ? [] : '')
const isBlank = (value) => (Array.isArray(value) ? value.length === 0 : value === '' || value === null || value === undefined)
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

/**
 * Checks one value for a field and returns it in stored form (trimmed text, ids...). null clears a clearable field.
 * context: { seriesIds: Set, newId }. Returns { value } or { error }.
 */
export function checkValue(field, raw, path, context = {}) {
  const bad = (code, message) => ({ error: fieldError(path, code, message) })
  if (raw === null) return field.clearable === false ? bad('not_clearable', `${field.name} can't be cleared.`) : { value: blankOf(field) }
  switch (field.type) {
    case 'string': {
      if (typeof raw !== 'string') return bad('invalid_type', `${field.name} must be text.`)
      const value = raw.trim()
      if (field.name === 'title' && !value) return bad('required', 'title can’t be empty.')
      if (value.length > field.max) return bad('too_long', `${field.name} can be at most ${field.max} characters.`)
      return { value }
    }
    case 'enum':
      if (typeof raw !== 'string' || !field.values.includes(raw)) return bad('invalid_value', `${field.name} must be one of: ${field.values.join(', ')}.`)
      return { value: raw }
    case 'enums': {
      if (!Array.isArray(raw) || raw.some((item) => !field.values.includes(item))) return bad('invalid_value', `${field.name} must be a list of: ${field.values.join(', ')}.`)
      return { value: field.values.filter((value) => raw.includes(value)) }
    }
    case 'date':
      if (typeof raw !== 'string' || !isDate(raw)) return bad('invalid_date', `${field.name} must be a date like 2027-01-31.`)
      return { value: raw }
    case 'series':
      if (typeof raw !== 'string' || !raw.trim()) return bad('invalid_type', 'series_id must be a series id (see GET /api/v1/content-metadata) or null.')
      if (context.seriesIds && !context.seriesIds.has(raw.trim())) return bad('unknown_series', 'No series has that id. Create it first with POST /api/v1/series.')
      return { value: raw.trim() }
    case 'strings': {
      if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) return bad('invalid_type', `${field.name} must be a list of text.`)
      const value = raw.map((item) => item.trim()).filter(Boolean)
      if (value.some((item) => item.length > field.max)) return bad('too_long', `Each of ${field.name} can be at most ${field.max} characters.`)
      if (value.length > field.maxItems) return bad('too_many', `${field.name} can have at most ${field.maxItems} items.`)
      return { value: dedupe(value) }
    }
    case 'shots': {
      if (!Array.isArray(raw)) return bad('invalid_type', 'shot_list must be a list of { "text": "...", "done": false }.')
      const value = []
      for (const [index, item] of raw.entries()) {
        const text = typeof item === 'string' ? item : item?.text
        if (typeof text !== 'string' || !text.trim()) return bad('invalid_type', `shot_list[${index}] needs text.`)
        if (text.trim().length > field.max) return bad('too_long', `Each shot can be at most ${field.max} characters.`)
        if (item?.done !== undefined && typeof item.done !== 'boolean') return bad('invalid_type', `shot_list[${index}].done must be true or false.`)
        const id = typeof item?.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : context.newId()
        value.push({ id, text: text.trim(), done: item?.done === true })
      }
      if (value.length > field.maxItems) return bad('too_many', `shot_list can have at most ${field.maxItems} items.`)
      return { value }
    }
    default:
      return bad('invalid_field', 'Unsupported field.')
  }
}

export const norm = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
// Keeps the first of any items that only differ in case or spacing.
export function dedupe(list, key = (item) => norm(item)) {
  const seen = new Set()
  return list.filter((item) => { const k = key(item); if (seen.has(k)) return false; seen.add(k); return true })
}

/**
 * The duplicate check: same title and destination once case and spacing are ignored. Platforms aren't part of it any
 * more: one idea covers every platform it's for. Matches studio_dup_key in the SQL.
 */
export const dupKey = (card) => `${norm(card.title)}|${norm(card.destination)}`

// ---- What's returned ---------------------------------------------------------------------------------------------

const emptyToNull = (value) => (isBlank(value) ? null : value)

// The fields a list returns (and the ones `fields=` may choose from). id and ref always come back.
export const SUMMARY_FIELDS = ['rank', 'title', 'destination', 'series_id', 'platforms', 'phase', 'priority', 'content_types', 'content_pillar', 'footage_status',
  'estimated_effort', 'target_post_date', 'created_at', 'updated_at', 'version', 'has_hooks', 'has_caption', 'has_script', 'has_shot_list']

/** A short version of an idea for lists: empty fields are left out to keep responses small. */
export function summary(row, fields = SUMMARY_FIELDS) {
  const { card } = row
  const all = {
    rank: row.position,
    title: card.title,
    destination: card.destination,
    series_id: card.seriesId,
    platforms: card.platforms,
    phase: card.phase,
    priority: card.priority,
    content_types: card.types,
    content_pillar: card.pillar,
    footage_status: card.footage,
    estimated_effort: card.effort,
    target_post_date: card.postDate,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    version: row.version,
    has_hooks: card.hooks.length > 0,
    has_caption: Boolean(card.caption),
    has_script: Boolean(card.script),
    has_shot_list: card.shots.length > 0,
  }
  const out = { id: card.id, ref: row.ref }
  for (const name of fields) if (!isBlank(all[name])) out[name] = all[name]
  return out
}

/** The whole idea, grouped the way the idea page shows it. fields: only these (by API name), if given. */
export function detail(row, seriesNames, fields = null) {
  const { card } = row
  const out = { id: card.id, ref: row.ref, rank: row.position ?? null, version: row.version, created_at: row.createdAt, updated_at: row.updatedAt }
  for (const group of GROUPS) {
    const part = {}
    for (const field of IDEA_FIELDS.filter((item) => item.group === group)) {
      if (fields && !fields.includes(field.name)) continue
      const value = card[field.key]
      if (field.name === 'series_id') part.series = card.seriesId ? { id: card.seriesId, name: seriesNames[card.seriesId] || null } : null
      else part[field.name] = Array.isArray(value) ? value : emptyToNull(value)
      if (field.name === 'shot_list') part.shot_list_progress = shotProgress(card.shots)
    }
    if (Object.keys(part).length) out[group] = part
  }
  return out
}

/** Every value the API accepts, from the same lists the website uses. */
export function metadataValues() {
  const list = (items) => items.map((item) => ({ id: item.id, label: item.label }))
  return {
    platforms: list(PLATFORMS),
    phases: list(PHASES),
    priorities: list(PRIORITIES),
    content_types: list(TYPES),
    content_pillars: list(PILLARS),
    footage_statuses: list(FOOTAGE),
    estimated_efforts: list(EFFORTS),
    // Platforms whose caption and script the website shows under other names (blog: article draft and outline).
    field_labels: writingLabels(),
    limits: Object.fromEntries(IDEA_FIELDS.filter((field) => field.max).map((field) => [field.name, field.maxItems ? { max_items: field.maxItems, max_length: field.max } : { max_length: field.max }])),
  }
}

