// What each API operation does, as plain functions over the cards already loaded: listing and searching, building a
// new idea, and working out an update. Nothing here talks to the database, so all of it is unit-tested directly.
import { cleanCards } from '../planner.mjs'
import { IDEA_DEFAULTS, EXTRA_DEFAULTS, RANK_STEP, bottomRank, matchesSearch, rankNumbers, seriesNameProblem } from '../../shared/ideaBank.mjs'
import { PRIORITIES, isDonePhase } from '../../shared/plannerFields.mjs'
import { analyticsConflicts } from '../../shared/analytics.mjs'
import { accountPlatformFor, accountsForPublication, withAutoAccounts } from '../../shared/accounts.mjs'
import { IDEA_PUBLICATION_STATUSES, applyPhase, ideaPublicationStatus, setPublication, syncPhase } from '../../shared/publishing.mjs'
import { ApiError, FIELD, IDEA_FIELDS, PROTECTED_FIELDS, SUMMARY_FIELDS, checkPublications, checkValue, dedupe, dupKey, fieldError, norm, publicationsOut } from './fields.mjs'

export const MAX_BATCH = 20
export const PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100
const REF = /^IDEA-\d{3,}$/i

/** Turns rows from the database into { card, ref, version, createdAt, updatedAt }, cleaned like every other read. */
export function toRows(dbRows) {
  const meta = new Map(dbRows.map((row) => [row.id, row]))
  const cards = cleanCards(dbRows.map((row) => row.data))
  // position: the idea's rank # in the backlog (1 = top), the same number the website shows.
  const positions = rankNumbers(cards.filter((card) => card.kind === 'content'))
  return cards.map((card) => {
    const row = meta.get(card.id)
    return { card: { ...EXTRA_DEFAULTS, ...card }, ref: row.ref || null, version: row.version, position: positions.get(card.id) ?? null, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString() }
  })
}
export const ideasOf = (rows) => rows.filter((row) => row.card.kind === 'content')
export const accountsOfRows = (rows) => rows.filter((row) => row.card.kind === 'account').map((row) => row.card)
export const seriesOfRows = (rows) => rows.filter((row) => row.card.kind === 'series').map((row) => ({ id: row.card.id, name: row.card.title })).sort((a, b) => a.name.localeCompare(b.name))

/** Finds an idea by its internal id or its reference (IDEA-012, any case). */
export function findIdea(rows, idOrRef) {
  const key = String(idOrRef || '').trim()
  if (REF.test(key)) return ideasOf(rows).find((row) => row.ref?.toUpperCase() === key.toUpperCase()) || null
  return ideasOf(rows).find((row) => row.card.id === key) || null
}

// ---- Listing --------------------------------------------------------------------------------------------------

const ENUM_FILTERS = { platform: 'platforms', phase: 'phase', priority: 'priority', content_type: 'content_types', content_pillar: 'content_pillar', footage_status: 'footage_status', estimated_effort: 'estimated_effort' }
const DATE_FILTERS = ['post_date_from', 'post_date_to', 'created_from', 'created_to', 'updated_from', 'updated_to']
const OTHER_PARAMS = ['q', 'ref', 'destination', 'series_id', 'account_id', 'publication_status', 'scheduled', 'sort', 'order', 'limit', 'cursor', 'include_total', 'fields', 'updated_since']
export const LIST_PARAMS = [...Object.keys(ENUM_FILTERS), ...DATE_FILTERS, ...OTHER_PARAMS]
export const SORTS = { rank: (row) => row.position ?? Infinity, created: (row) => row.createdAt, updated: (row) => row.updatedAt, post_date: (row) => row.card.postDate || '', priority: (row) => PRIORITIES.findIndex((p) => p.id === row.card.priority) }
const DATEISH = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/

const b64 = (text) => btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (text) => decodeURIComponent(escape(atob(text.replace(/-/g, '+').replace(/_/g, '/'))))

/** Reads and checks the list's query string. Throws ApiError(400) listing every problem. */
export function parseListQuery(params) {
  const errors = []
  for (const key of params.keys()) if (!LIST_PARAMS.includes(key)) errors.push(fieldError(key, 'unknown_parameter', `Unknown parameter. Supported: ${LIST_PARAMS.join(', ')}.`))
  const get = (key) => params.get(key)?.trim() || ''
  const query = { q: get('q'), ref: get('ref'), destination: get('destination'), seriesId: get('series_id'), accountId: get('account_id'), enums: {}, dates: {} }

  for (const [param, fieldName] of Object.entries(ENUM_FILTERS)) {
    if (!get(param)) continue
    const values = get(param).split(',').map((value) => value.trim()).filter(Boolean)
    const allowed = [...FIELD[fieldName].values, ...(param === 'platform' ? ['none'] : [])]
    const wrong = values.filter((value) => !allowed.includes(value))
    if (wrong.length) errors.push(fieldError(param, 'invalid_value', `Must be one or more (comma-separated) of: ${allowed.join(', ')}.`))
    query.enums[param] = values
  }
  for (const param of [...DATE_FILTERS, 'updated_since']) {
    if (!get(param)) continue
    if (!DATEISH.test(get(param)) || Number.isNaN(Date.parse(get(param)))) errors.push(fieldError(param, 'invalid_date', 'Must be a date (2027-01-31) or a timestamp (2027-01-31T10:00:00Z).'))
    query.dates[param === 'updated_since' ? 'updated_from' : param] = get(param)
  }
  query.publication = get('publication_status') ? get('publication_status').split(',').map((value) => value.trim()).filter(Boolean) : []
  const pubIds = IDEA_PUBLICATION_STATUSES.map((status) => status.id)
  if (query.publication.some((value) => !pubIds.includes(value))) errors.push(fieldError('publication_status', 'invalid_value', `Must be one or more (comma-separated) of: ${pubIds.join(', ')}.`))
  if (get('scheduled') && !['true', 'false'].includes(get('scheduled'))) errors.push(fieldError('scheduled', 'invalid_value', 'Must be true or false.'))
  query.scheduled = get('scheduled') ? get('scheduled') === 'true' : null

  query.sort = get('sort') || 'updated'
  if (!SORTS[query.sort]) errors.push(fieldError('sort', 'invalid_value', `Must be one of: ${Object.keys(SORTS).join(', ')}.`))
  query.order = get('order') || (['priority', 'post_date', 'rank'].includes(query.sort) ? 'asc' : 'desc')
  if (!['asc', 'desc'].includes(query.order)) errors.push(fieldError('order', 'invalid_value', 'Must be asc or desc.'))
  query.limit = get('limit') ? Number(get('limit')) : PAGE_SIZE
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > MAX_PAGE_SIZE) errors.push(fieldError('limit', 'invalid_value', `Must be a whole number from 1 to ${MAX_PAGE_SIZE}.`))
  query.includeTotal = get('include_total') === 'true'
  query.fields = get('fields') ? get('fields').split(',').map((name) => name.trim()).filter(Boolean) : SUMMARY_FIELDS
  const unknownFields = query.fields.filter((name) => !SUMMARY_FIELDS.includes(name))
  if (unknownFields.length) errors.push(fieldError('fields', 'invalid_value', `Unknown fields: ${unknownFields.join(', ')}. Supported: ${SUMMARY_FIELDS.join(', ')}.`))

  // The cursor remembers where the last page ended, and the filters and sort it was for.
  query.signature = b64(JSON.stringify([query.q, query.ref, query.destination, query.seriesId, query.accountId, query.enums, query.dates, query.scheduled, query.publication, query.sort, query.order]))
  if (get('cursor')) {
    try {
      const cursor = JSON.parse(unb64(get('cursor')))
      if (cursor.s !== query.signature || typeof cursor.i !== 'string') throw new Error()
      query.after = cursor
    } catch {
      errors.push(fieldError('cursor', 'invalid_cursor', 'This cursor is for a different search or is damaged. Start again without a cursor.'))
    }
  }
  if (errors.length) throw new ApiError(400, 'invalid_request', 'Some parameters are not valid.', errors)
  return query
}

const inRange = (value, from, to) => (!from || (value && value >= from)) && (!to || (value && value <= (to.length === 10 ? `${to}￿` : to)))

export function matchesListQuery(row, query, seriesNames) {
  const { card } = row
  if (query.ref && row.ref?.toUpperCase() !== query.ref.toUpperCase()) return false
  if (query.q && !matchesSearch({ ...card, ref: row.ref }, query.q, seriesNames)) return false
  if (query.destination && norm(card.destination) !== norm(query.destination)) return false
  if (query.seriesId && (card.seriesId || 'none') !== query.seriesId) return false
  // An account: ideas with at least one publication linked to it.
  if (query.accountId && !card.platforms.some((platform) => card.publications?.[platform]?.account === query.accountId)) return false
  const value = { phase: card.phase, priority: card.priority, content_pillar: card.pillar, footage_status: card.footage, estimated_effort: card.effort }
  for (const [param, wanted] of Object.entries(query.enums)) {
    // Lists (an idea's platforms and content types) match if they have any of the values asked for.
    if (param === 'platform') { if (!wanted.some((id) => (id === 'none' ? !card.platforms.length : card.platforms.includes(id)))) return false } else if (param === 'content_type' ? !wanted.some((type) => card.types.includes(type)) : !wanted.includes(value[param])) return false
  }
  const { dates } = query
  if (!inRange(card.postDate, dates.post_date_from, dates.post_date_to)) return false
  if (!inRange(row.createdAt, dates.created_from, dates.created_to)) return false
  if (!inRange(row.updatedAt, dates.updated_from, dates.updated_to)) return false
  // scheduled=true: nothing left to do (Scheduled or Posted); false: still being worked on. phase= picks one exactly.
  if (query.scheduled !== null && isDonePhase(card.phase) !== query.scheduled) return false
  if (query.publication.length && !query.publication.includes(ideaPublicationStatus(card))) return false
  return true
}

/** One page of ideas: filtered and sorted on the server, then cut at the cursor. Ties are broken by id, so pages are stable. */
export function listIdeas(rows, query, seriesNames) {
  const key = SORTS[query.sort]
  const sign = query.order === 'asc' ? 1 : -1
  const order = (value, id, otherValue, otherId) => (value < otherValue ? -1 : value > otherValue ? 1 : 0) * sign || id.localeCompare(otherId)
  const matching = ideasOf(rows).filter((row) => matchesListQuery(row, query, seriesNames)).sort((a, b) => order(key(a), a.card.id, key(b), b.card.id))
  let start = 0
  if (query.after) {
    start = matching.findIndex((row) => order(key(row), row.card.id, query.after.v, query.after.i) > 0)
    if (start === -1) start = matching.length
  }
  const page = matching.slice(start, start + query.limit)
  const last = page[page.length - 1]
  return {
    items: page,
    next_cursor: start + query.limit < matching.length && last ? b64(JSON.stringify({ s: query.signature, v: key(last), i: last.card.id })) : null,
    ...(query.includeTotal && { total: matching.length }),
  }
}

// ---- Shared request checks ----------------------------------------------------------------------------------

const CONTROL = ['mode', 'preview_token', 'user_approved', 'exclude']

/** Rejects system fields and unknown fields in an idea, with the path of each. */
// Before an idea could be for several platforms it had one, sent as "platform". Apps built then still send it, so
// it's still accepted, and it never takes a platform away: creating with "platform": "x" gives platforms ["x"], and an
// update with it adds that platform (as append.platforms would). Sending it with platforms is refused.
const PLATFORM_HELP = 'platform (one id) is the older way to send platforms; send "platforms": [ ... ] instead.'
function withoutOldPlatform(input, path, errors, { update = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !('platform' in input)) return input
  const { platform, ...rest } = input
  const appendHasIt = update && rest.append && typeof rest.append === 'object' && 'platforms' in rest.append
  if ('platforms' in input || appendHasIt) { errors.push(fieldError(`${path}platform`, 'conflicting_fields', `Send platforms or platform, not both. ${PLATFORM_HELP}`)); return rest }
  if (update && platform === null) { errors.push(fieldError(`${path}platform`, 'invalid_value', `To clear platforms send "platforms": null. ${PLATFORM_HELP}`)); return rest }
  if (platform !== null && (typeof platform !== 'string' || !FIELD.platforms.values.includes(platform))) {
    errors.push(fieldError(`${path}platform`, 'invalid_value', `platform must be one of: ${FIELD.platforms.values.join(', ')}.`))
    return rest
  }
  if (!update) return { ...rest, platforms: platform === null ? [] : [platform] }
  return { ...rest, append: { ...(rest.append && typeof rest.append === 'object' && !Array.isArray(rest.append) ? rest.append : {}), platforms: [platform] } }
}

function checkKeys(input, path, allowed) {
  const errors = []
  for (const key of Object.keys(input)) {
    if (PROTECTED_FIELDS.includes(key)) errors.push(fieldError(`${path}${key}`, 'protected_field', `${key} is set by the system and can’t be changed.`))
    else if (!allowed.includes(key)) errors.push(fieldError(`${path}${key}`, 'unknown_field', `Unknown field. Supported: ${allowed.join(', ')}.`))
  }
  return errors
}

const context = (rows, newId) => ({ seriesIds: new Set(rows.filter((row) => row.card.kind === 'series').map((row) => row.card.id)), newId })

/** Platforms of the idea needing an account picked: several active accounts fit and none is linked. */
export const accountsNeeded = (card, accounts) => card.platforms.filter((platform) => accountPlatformFor(platform) && !card.publications?.[platform]?.account && accountsForPublication(accounts, platform).length > 1)

// ---- Creating ideas -----------------------------------------------------------------------------------------

/**
 * Works out the ideas a create request would add. body: one idea, or { ideas: [...] } (at most 20). Only title is
 * required; everything else gets the same defaults as a new idea on the website. Nothing is assigned that wasn't asked for (no post
 * date, never "scheduled" unless sent). Returns proposals with any likely duplicates. Throws ApiError(400) if any idea
 * in the batch is invalid, so a batch is never partly created.
 */
export function planCreate(body, rows, { newId, today, now, exclude = [] }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send one idea as an object, or several as { "ideas": [ ... ] }.')
  const batch = Array.isArray(body.ideas)
  const extra = batch ? Object.keys(body).filter((key) => key !== 'ideas' && !CONTROL.includes(key)) : []
  if (extra.length) throw new ApiError(400, 'invalid_request', 'With "ideas", the only other fields allowed are mode, preview_token, user_approved and exclude.', extra.map((key) => fieldError(key, 'unknown_field', 'Not allowed here.')))
  const inputs = batch ? body.ideas : [Object.fromEntries(Object.entries(body).filter(([key]) => !CONTROL.includes(key)))]
  if (!inputs.length) throw new ApiError(400, 'invalid_request', 'There are no ideas to create.')
  if (inputs.length > MAX_BATCH) throw new ApiError(400, 'too_many', `Create at most ${MAX_BATCH} ideas at a time.`)

  const ctx = context(rows, newId)
  const errors = []
  const proposals = []
  inputs.forEach((sent, index) => {
    const path = batch ? `ideas[${index}].` : ''
    const input = withoutOldPlatform(sent, path, errors)
    if (!input || typeof input !== 'object' || Array.isArray(input)) { errors.push(fieldError(`${path}`.replace(/\.$/, '') || 'body', 'invalid_type', 'Each idea must be an object.')); return }
    const keyErrors = checkKeys(input, path, [...IDEA_FIELDS.map((field) => field.name), 'allow_duplicate'])
    errors.push(...keyErrors)
    if (!('title' in input)) errors.push(fieldError(`${path}title`, 'required', 'title is required.'))
    if ('allow_duplicate' in input && typeof input.allow_duplicate !== 'boolean') errors.push(fieldError(`${path}allow_duplicate`, 'invalid_type', 'Must be true or false.'))
    let card = { id: newId(), title: '', ...IDEA_DEFAULTS, ...EXTRA_DEFAULTS, shots: [], ideaDate: today, created: now, updated: now }
    for (const field of IDEA_FIELDS) {
      if (field.custom || !(field.name in input) || keyErrors.length) continue
      const result = checkValue(field, input[field.name], `${path}${field.name}`, ctx)
      if (result.error) errors.push(result.error)
      else card[field.key] = result.value
    }
    if (card.preferredHook && !card.hooks.includes(card.preferredHook)) errors.push(fieldError(`${path}preferred_hook`, 'not_a_hook', 'preferred_hook must be one of the idea’s hooks.'))
    // Publication details, then the phase: "posted" marks every platform posted (today unless dated); see publishing.mjs.
    if (!keyErrors.length) {
      const wantsPosted = card.phase === 'posted' && card.platforms.length > 0
      if (wantsPosted) card.phase = 'scheduled'
      if ('publications' in input) {
        const result = checkPublications(input.publications, `${path}publications`, { platforms: card.platforms, today, accounts: accountsOfRows(rows) })
        if (result.errors) errors.push(...result.errors)
        else for (const { platform, changes } of result.value) card = setPublication(card, platform, changes, today)
      }
      // Each platform gets your account on its own when exactly one fits (shared/accounts.mjs).
      card = withAutoAccounts(card, null, accountsOfRows(rows))
      card = syncPhase(wantsPosted ? applyPhase(card, 'posted', today) : card)
    }
    proposals.push({ change_id: String(index), card, allowDuplicate: input.allow_duplicate === true })
  })
  if (errors.length) throw new ApiError(400, 'validation_failed', 'Some ideas aren’t valid, so none were created.', errors)

  // Likely duplicates: an existing idea, or an earlier one in the same batch, with the same title and destination.
  const existing = ideasOf(rows)
  const kept = proposals.filter((proposal) => !exclude.includes(proposal.change_id))
  // New ideas join the bottom of the backlog, in the order sent.
  const start = bottomRank(existing.map((row) => row.card))
  kept.forEach((proposal, i) => { proposal.card.rank = start + i * RANK_STEP })
  for (const proposal of kept) {
    const key = dupKey(proposal.card)
    proposal.duplicates = [
      ...existing.filter((row) => dupKey(row.card) === key).map((row) => ({ id: row.card.id, ref: row.ref, title: row.card.title })),
      ...kept.slice(0, kept.indexOf(proposal)).filter((other) => dupKey(other.card) === key).map((other) => ({ change_id: other.change_id, title: other.card.title })),
    ]
  }
  return { proposals, kept, changeIds: proposals.map((proposal) => proposal.change_id) }
}

// ---- Updating an idea ---------------------------------------------------------------------------------------

const APPENDABLE = IDEA_FIELDS.filter((field) => field.append).map((field) => field.name)

/**
 * Works out an update. body: fields to set (null clears), plus optional { append: { hooks, notes, shot_list } }.
 * Fields not sent are untouched. Appending skips anything already there, so a retried append adds nothing twice.
 * Returns the new card and a list of changes, each with an id that can be left out with "exclude" when committing.
 */
export function planUpdate(body, row, rows, { newId, now, today, exclude = [] }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send the changes as a JSON object.')
  const aliasErrors = []
  body = withoutOldPlatform(body, '', aliasErrors, { update: true })
  const errors = [...aliasErrors, ...checkKeys(body, '', [...IDEA_FIELDS.map((field) => field.name), 'expected_version', 'append', ...CONTROL])]
  if (!Number.isInteger(body.expected_version)) errors.push(fieldError('expected_version', 'required', 'Send the version you last read (GET the idea to see it), so newer changes are never overwritten.'))
  const append = body.append ?? {}
  if (typeof append !== 'object' || Array.isArray(append)) errors.push(fieldError('append', 'invalid_type', 'append must be an object.'))
  else {
    for (const key of Object.keys(append)) if (!APPENDABLE.includes(key)) errors.push(fieldError(`append.${key}`, 'not_appendable', `Only these can be appended to: ${APPENDABLE.join(', ')}.`))
    for (const key of Object.keys(append)) if (key in body) errors.push(fieldError(`append.${key}`, 'set_and_append', `${key} is both set and appended; send one or the other.`))
  }
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The update isn’t valid.', errors)

  const ctx = context(rows, newId)
  const before = row.card
  let card = { ...before }
  const changes = []
  const skipped = []
  const isOff = (id) => exclude.includes(id)

  for (const field of IDEA_FIELDS) {
    if (field.custom || field.name === 'phase' || !(field.name in body) || isOff(field.name)) continue // publications and phase: below
    const result = checkValue(field, body[field.name], field.name, ctx)
    if (result.error) { errors.push(result.error); continue }
    const same = JSON.stringify(result.value) === JSON.stringify(before[field.key])
    if (same) { skipped.push({ field: field.name, reason: 'unchanged' }); continue }
    card[field.key] = result.value
    const had = Array.isArray(before[field.key]) ? before[field.key].length > 0 : Boolean(before[field.key])
    const empty = Array.isArray(result.value) ? !result.value.length : !result.value
    changes.push({ change_id: field.name, field: field.name, action: empty ? 'clear' : had ? 'replace' : 'set', current: before[field.key], proposed: result.value, ...(field.creative && had && { replaces_creative_content: true }) })
  }

  if (typeof append === 'object' && !Array.isArray(append)) {
    if ('hooks' in append && !isOff('append.hooks')) {
      const result = checkValue(FIELD.hooks, append.hooks, 'append.hooks', ctx)
      if (result.error) errors.push(result.error)
      else {
        const known = new Set(card.hooks.map(norm))
        const added = result.value.filter((hook) => !known.has(norm(hook)))
        if (result.value.length > added.length) skipped.push({ field: 'append.hooks', reason: 'already_there', items: result.value.filter((hook) => known.has(norm(hook))) })
        if (card.hooks.length + added.length > FIELD.hooks.maxItems) errors.push(fieldError('append.hooks', 'too_many', `An idea can have at most ${FIELD.hooks.maxItems} hooks; it has ${card.hooks.length}.`))
        else if (added.length) { card.hooks = [...card.hooks, ...added]; changes.push({ change_id: 'append.hooks', field: 'hooks', action: 'append', added }) }
      }
    }
    if ('platforms' in append && !isOff('append.platforms')) {
      const result = checkValue(FIELD.platforms, append.platforms, 'append.platforms', ctx)
      if (result.error) errors.push(result.error)
      else {
        const added = result.value.filter((id) => !card.platforms.includes(id))
        if (result.value.length > added.length) skipped.push({ field: 'append.platforms', reason: 'already_there', items: result.value.filter((id) => card.platforms.includes(id)) })
        if (added.length) {
          card.platforms = FIELD.platforms.values.filter((id) => card.platforms.includes(id) || added.includes(id))
          changes.push({ change_id: 'append.platforms', field: 'platforms', action: 'append', added })
        }
      }
    }
    if ('notes' in append && !isOff('append.notes')) {
      if (typeof append.notes !== 'string' || !append.notes.trim()) errors.push(fieldError('append.notes', 'invalid_type', 'append.notes must be text.'))
      else if (norm(card.notes).includes(norm(append.notes))) skipped.push({ field: 'append.notes', reason: 'already_there' })
      else {
        const notes = card.notes ? `${card.notes}\n\n${append.notes.trim()}` : append.notes.trim()
        if (notes.length > FIELD.notes.max) errors.push(fieldError('append.notes', 'too_long', `Notes can be at most ${FIELD.notes.max} characters in total.`))
        else { card.notes = notes; changes.push({ change_id: 'append.notes', field: 'notes', action: 'append', added: append.notes.trim() }) }
      }
    }
    if ('shot_list' in append && !isOff('append.shot_list')) {
      const result = checkValue(FIELD.shot_list, append.shot_list, 'append.shot_list', ctx)
      if (result.error) errors.push(result.error)
      else {
        const known = new Set(card.shots.map((shot) => norm(shot.text)))
        const added = dedupe(result.value, (shot) => norm(shot.text)).filter((shot) => !known.has(norm(shot.text)))
        if (result.value.length > added.length) skipped.push({ field: 'append.shot_list', reason: 'already_there' })
        if (card.shots.length + added.length > FIELD.shot_list.maxItems) errors.push(fieldError('append.shot_list', 'too_many', `An idea can have at most ${FIELD.shot_list.maxItems} shots.`))
        else if (added.length) { card.shots = [...card.shots, ...added]; changes.push({ change_id: 'append.shot_list', field: 'shot_list', action: 'append', added }) }
      }
    }
  }

  // Publication details per platform (only the platforms and fields sent change), then the phase. Picking Posted marks
  // every platform posted; otherwise Posted follows the platforms (see shared/publishing.mjs). Each platform whose
  // details end up different is one change, so it can be left out with "exclude": ["publications.tiktok"].
  if ('publications' in body) {
    const result = checkPublications(body.publications, 'publications', { platforms: card.platforms, today, accounts: accountsOfRows(rows), current: before })
    if (result.errors) errors.push(...result.errors)
    else for (const { platform, changes: fields } of result.value) if (!isOff(`publications.${platform}`)) card = setPublication(card, platform, fields, today)
  }
  // A platform added in this update gets your account on its own when exactly one fits.
  card = withAutoAccounts(card, before, accountsOfRows(rows))
  if ('phase' in body && !isOff('phase')) {
    const result = checkValue(FIELD.phase, body.phase, 'phase', ctx)
    if (result.error) errors.push(result.error)
    else if (result.value === card.phase && result.value === before.phase) skipped.push({ field: 'phase', reason: 'unchanged' })
    else card = applyPhase(card, result.value, today)
  } else card = syncPhase(card)
  // A platform with nothing recorded (not posted, no link) counts as no record, so adding a platform isn't a change.
  const outOf = (item, platform) => {
    const entry = publicationsOut(item, accountsOfRows(rows)).find((one) => one.platform === platform)
    return entry && (entry.status !== 'not-posted' || entry.url || entry.account_id) ? entry : null
  }
  for (const platform of card.platforms) {
    const was = outOf(before, platform)
    const after = outOf(card, platform)
    if (JSON.stringify(was) === JSON.stringify(after)) continue
    changes.push({ change_id: `publications.${platform}`, field: 'publications', platform, action: before.platforms.includes(platform) ? 'replace' : 'set', current: was, proposed: after })
  }
  if (card.phase !== before.phase) {
    changes.push({ change_id: 'phase', field: 'phase', action: 'replace', current: before.phase, proposed: card.phase, ...(!('phase' in body) && { reason: 'follows the platforms: Posted only when every platform is posted' }) })
  }

  // The preferred hook must be one of the hooks the idea ends up with.
  if ('preferred_hook' in body && !isOff('preferred_hook') && card.preferredHook && !card.hooks.includes(card.preferredHook)) {
    errors.push(fieldError('preferred_hook', 'not_a_hook', 'preferred_hook must be one of the idea’s hooks (existing or added in this update).'))
  } else if (card.preferredHook && !card.hooks.includes(card.preferredHook)) {
    changes.push({ change_id: 'preferred_hook', field: 'preferred_hook', action: 'clear', current: before.preferredHook, proposed: '', reason: 'its hook was removed' })
    card.preferredHook = ''
  }
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The update isn’t valid.', errors)
  // Publishing details can't change in a way that leaves recorded analytics invalid (unposting, a later published
  // date, removing the platform). The analytics have to be dealt with first.
  const conflicts = analyticsConflicts(card)
  if (conflicts.length) {
    throw new ApiError(409, 'analytics_conflict', `${conflicts[0].message} Nothing was changed.`,
      conflicts.map((item) => fieldError(item.code === 'platform_removed' ? 'platforms' : `publications.${item.platform}`, item.code, item.message)))
  }

  card.updated = now
  const [clean] = cleanCards([...rows.filter((item) => ['series', 'account'].includes(item.card.kind)).map((item) => item.card), card]).filter((item) => item.id === card.id)
  return { card: clean, changes, skipped, changeIds: changes.map((change) => change.change_id) }
}

// ---- Series ---------------------------------------------------------------------------------------------------

/** A series to create, or the existing one with the same name (ignoring case). */
export function planSeries(body, rows, { newId, now }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send { "name": "..." }.')
  const errors = checkKeys(body, '', ['name', ...CONTROL])
  if (typeof body.name !== 'string') errors.push(fieldError('name', 'required', 'name is required.'))
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The series isn’t valid.', errors)
  const cards = rows.map((row) => row.card)
  const existing = cards.find((card) => card.kind === 'series' && norm(card.title) === norm(body.name))
  if (existing) return { existing: { id: existing.id, name: existing.title } }
  const problem = seriesNameProblem(cards, body.name)
  if (problem) throw new ApiError(400, 'validation_failed', problem, [fieldError('name', 'invalid_value', problem)])
  return { card: { id: newId(), kind: 'series', title: body.name.trim(), notes: '', priority: 'medium', created: now, updated: now } }
}

