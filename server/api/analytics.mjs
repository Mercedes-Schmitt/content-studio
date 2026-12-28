// Analytics through the API: reading an idea's performance snapshots, and working out a new snapshot or a correction
// to one. Separate from updating the idea itself, so recording numbers never touches its creative content. The rules
// (who can have analytics, capture times, duplicates, calculated rates) are in shared/analytics.mjs, the same ones the
// website uses. Nothing here talks to the database.
import {
  METRICS, NOTES_MAX, SCOPES, SCOPED_PLATFORMS, SOURCES, addSnapshot, ageLabel, calculatedRates, eligibility, isDateTime, postAge, postAgeHours, snapshotProblems, snapshotsOf, updateSnapshot, checkMetric,
} from '../../shared/analytics.mjs'
import { localNow } from '../../shared/dates.mjs'
import { PLATFORMS, ids } from '../../shared/plannerFields.mjs'
import { publicationOf } from '../../shared/publishing.mjs'
import { cleanCards } from '../planner.mjs'
import { ApiError, PROTECTED_FIELDS, fieldError } from './fields.mjs'
import { findIdea } from './ideas.mjs'

const CONTROL = ['mode', 'preview_token', 'user_approved']
const BY_API = Object.fromEntries(METRICS.map((metric) => [metric.api, metric]))
const SOURCE_IDS = ids(SOURCES)

/**
 * A capture time as studio time ("YYYY-MM-DDTHH:MM"). Accepts studio time with or without seconds
 * ("2026-12-20T14:30", "2026-12-20T14:30:00"), or a full timestamp with Z or an offset, converted to studio time.
 * Returns null if it isn't a real date and time.
 */
export function studioTime(raw, timeZone) {
  if (typeof raw !== 'string') return null
  const plain = raw.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2}(\.\d+)?)?$/)
  if (plain) return isDateTime(plain[1]) ? plain[1] : null
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) return null
  const at = new Date(raw)
  return Number.isNaN(at.getTime()) ? null : localNow(timeZone, at)
}

/** One snapshot as the API returns it: every metric (null = not recorded), the calculated rates, and the post's age. */
export function snapshotOut(card, platform, snapshot) {
  const days = postAge(card, platform, snapshot.capturedAt)
  const hours = postAgeHours(card, platform, snapshot.capturedAt)
  return {
    id: snapshot.id,
    platform,
    captured_at: snapshot.capturedAt,
    post_age_days: days,
    post_age_hours: hours,
    post_age: ageLabel(days, hours),
    source: snapshot.source,
    scope: SCOPED_PLATFORMS.includes(platform) ? snapshot.scope || null : null,
    metrics: Object.fromEntries(METRICS.map((metric) => [metric.api, snapshot.metrics[metric.key] ?? null])),
    calculated: Object.fromEntries(calculatedRates(snapshot.metrics).map((rate) => [rate.id, { value: rate.value, unit: rate.unit, value_percent: rate.unit === 'percent' ? rate.value : null, formula: rate.formula, denominator: rate.denominator, ...(rate.reason && { unavailable_reason: rate.reason }) }])),
    notes: snapshot.notes || null,
    created_at: snapshot.createdAt || null,
    updated_at: snapshot.updatedAt || null,
  }
}

/** A platform's analytics: whether it can have any, and its snapshots (latest capture first). */
export function platformAnalyticsOut(card, platform, today) {
  const allowed = eligibility(card, platform, today)
  const publication = publicationOf(card, platform)
  const snapshots = snapshotsOf(card, platform).map((snapshot) => snapshotOut(card, platform, snapshot))
  return {
    platform,
    publication_status: publication.status,
    published_date: publication.status === 'posted' ? publication.date || null : null,
    published_time: publication.status === 'posted' && publication.date ? publication.time || null : null,
    eligible: allowed.eligible,
    ...(!allowed.eligible && { unavailable_reason: allowed.reason }),
    snapshot_count: snapshots.length,
    latest_snapshot_id: snapshots[0]?.id || null,
    snapshots,
  }
}

/** Reads ?platform= for GET .../analytics. */
export function parseAnalyticsQuery(params) {
  const unknown = [...params.keys()].filter((key) => key !== 'platform')
  if (unknown.length) throw new ApiError(400, 'invalid_request', 'Only "platform" is supported here.', unknown.map((key) => fieldError(key, 'unknown_parameter', 'Unknown parameter.')))
  const platform = params.get('platform')?.trim() || ''
  if (platform && !ids(PLATFORMS).includes(platform)) throw new ApiError(400, 'invalid_request', 'Unknown platform.', [fieldError('platform', 'invalid_value', `Must be one of: ${ids(PLATFORMS).join(', ')}.`)])
  return { platform }
}

// Checks the fields of a snapshot request. Returns { fields: { capturedAt?, source?, metrics?, notes? }, errors }.
// metrics comes back as { key: value | null } for the metrics sent (null = clear it / not recorded).
function readSnapshotFields(body, { timeZone }) {
  const errors = []
  const fields = {}
  if ('captured_at' in body) {
    const value = studioTime(body.captured_at, timeZone)
    if (!value) errors.push(fieldError('captured_at', 'invalid_date', `captured_at must be a date and time: studio time like 2026-12-20T14:30 (${timeZone}), or a timestamp with Z or an offset.`))
    else fields.capturedAt = value
  }
  if ('scope' in body) {
    if (body.scope === null) fields.scope = ''
    else if (!SCOPES.some((scope) => scope.id === body.scope)) errors.push(fieldError('scope', 'invalid_value', `scope must be one of: ${SCOPES.map((scope) => scope.id).join(', ')} (Instagram only), or null.`))
    else fields.scope = body.scope
  }
  if ('source' in body) {
    if (!SOURCE_IDS.includes(body.source)) errors.push(fieldError('source', 'invalid_value', `source must be one of: ${SOURCE_IDS.join(', ')}.`))
    else fields.source = body.source
  }
  if ('notes' in body) {
    if (body.notes !== null && typeof body.notes !== 'string') errors.push(fieldError('notes', 'invalid_type', 'notes must be text or null.'))
    else if ((body.notes || '').trim().length > NOTES_MAX) errors.push(fieldError('notes', 'too_long', `notes can be at most ${NOTES_MAX} characters.`))
    else fields.notes = (body.notes || '').trim()
  }
  if ('metrics' in body) {
    if (!body.metrics || typeof body.metrics !== 'object' || Array.isArray(body.metrics)) errors.push(fieldError('metrics', 'invalid_type', 'metrics must be an object, e.g. { "views": 1200, "likes": 80 }.'))
    else {
      fields.metrics = {}
      for (const [name, raw] of Object.entries(body.metrics)) {
        const metric = BY_API[name]
        if (!metric) { errors.push(fieldError(`metrics.${name}`, 'unknown_field', `Unknown metric. Supported: ${METRICS.map((item) => item.api).join(', ')}.`)); continue }
        const result = checkMetric(metric, raw)
        if (result.error) errors.push(fieldError(`metrics.${name}`, 'invalid_value', result.error))
        else fields.metrics[metric.key] = result.value
      }
    }
  }
  return { fields, errors }
}

function checkKeys(body, allowed) {
  const errors = []
  for (const key of Object.keys(body)) {
    if (PROTECTED_FIELDS.includes(key) || key === 'post_age_days') errors.push(fieldError(key, 'protected_field', `${key} is set by the system.`))
    else if (!allowed.includes(key)) errors.push(fieldError(key, 'unknown_field', `Unknown field. Supported: ${allowed.filter((name) => !CONTROL.includes(name)).join(', ')}.`))
  }
  return errors
}

// Problems from the shared rules, as API errors: not allowed for this platform (409), a duplicate (409), or a bad
// capture time or an empty snapshot (400).
function refuse(problems) {
  const first = problems[0]
  if (['not_a_platform', 'not_posted', 'no_published_date', 'future_published_date'].includes(first.code)) {
    throw new ApiError(409, 'analytics_not_allowed', first.message, problems.map((p) => fieldError(p.field, p.code, p.message)))
  }
  if (first.code === 'duplicate') throw new ApiError(409, 'duplicate_snapshot', first.message, problems.map((p) => fieldError(p.field, p.code, p.message)))
  throw new ApiError(400, 'validation_failed', 'The snapshot isn’t valid.', problems.map((p) => fieldError(p.field, p.code, p.message)))
}

const cleaned = (rows, card) => cleanCards([...rows.filter((item) => item.card.kind === 'series').map((item) => item.card), card]).find((item) => item.id === card.id)

/**
 * A new snapshot. body: { platform, captured_at, source?, metrics, notes? }. captured_at is required: the time the
 * numbers were read (for a screenshot, when it was taken), so history stays accurate when entered later.
 * Returns { card, platform, snapshot }.
 */
export function planAnalyticsCreate(body, row, rows, { snapshotId, now, timeZone }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send the snapshot as a JSON object.')
  const errors = checkKeys(body, ['platform', 'captured_at', 'source', 'scope', 'metrics', 'notes', ...CONTROL])
  if (!ids(PLATFORMS).includes(body.platform)) errors.push(fieldError('platform', body.platform === undefined ? 'required' : 'invalid_value', `platform must be one of: ${ids(PLATFORMS).join(', ')}.`))
  if (!('captured_at' in body)) errors.push(fieldError('captured_at', 'required', 'Send when the numbers were read (for a screenshot, when it was taken), e.g. 2026-12-20T14:30.'))
  const { fields, errors: fieldErrors } = readSnapshotFields(body, { timeZone })
  errors.push(...fieldErrors)
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The snapshot isn’t valid.', errors)

  const nowIso = new Date(now).toISOString()
  const metrics = Object.fromEntries(Object.entries(fields.metrics || {}).filter(([, value]) => value !== null))
  const snapshot = { id: snapshotId, capturedAt: fields.capturedAt, createdAt: nowIso, updatedAt: nowIso, source: fields.source || 'manual', metrics, notes: fields.notes || '', ...(fields.scope && { scope: fields.scope }) }
  const problems = snapshotProblems(row.card, body.platform, snapshot, { now: localNow(timeZone, new Date(now)) })
  if (problems.length) refuse(problems)
  const card = cleaned(rows, { ...addSnapshot(row.card, body.platform, snapshot), updated: nowIso })
  return { card, platform: body.platform, snapshot: card.analytics[body.platform].find((item) => item.id === snapshotId) }
}

/** Finds a snapshot on an idea: { platform, snapshot } or null. */
export function findSnapshot(card, id) {
  for (const [platform, list] of Object.entries(card.analytics || {})) {
    const snapshot = list.find((item) => item.id === id)
    if (snapshot) return { platform, snapshot }
  }
  return null
}

/**
 * A correction to a snapshot. body: any of { captured_at, source, metrics, notes }; metrics sent are changed (null
 * clears one), the others stay. Returns { card, platform, snapshot, changes } (changes: what's different).
 */
export function planAnalyticsUpdate(body, row, rows, snapshotId, { now, timeZone }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send the changes as a JSON object.')
  const found = findSnapshot(row.card, snapshotId)
  if (!found) throw new ApiError(404, 'not_found', 'This idea has no analytics snapshot with that id.')
  const errors = checkKeys(body, ['captured_at', 'source', 'scope', 'metrics', 'notes', ...CONTROL])
  const { fields, errors: fieldErrors } = readSnapshotFields(body, { timeZone })
  errors.push(...fieldErrors)
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The changes aren’t valid.', errors)

  const { platform, snapshot: before } = found
  const metrics = { ...before.metrics }
  for (const [key, value] of Object.entries(fields.metrics || {})) {
    if (value === null) delete metrics[key]
    else metrics[key] = value
  }
  const next = {
    ...before,
    capturedAt: fields.capturedAt ?? before.capturedAt,
    source: fields.source ?? before.source,
    notes: fields.notes ?? before.notes,
    metrics,
  }
  if ('scope' in fields) { if (fields.scope) next.scope = fields.scope; else delete next.scope }
  const beforeOut = snapshotOut(row.card, platform, before)
  const afterOut = snapshotOut(row.card, platform, next)
  const changes = []
  for (const key of ['captured_at', 'source', 'scope', 'notes']) if (beforeOut[key] !== afterOut[key]) changes.push({ field: key, current: beforeOut[key], proposed: afterOut[key] })
  for (const metric of METRICS) {
    if (beforeOut.metrics[metric.api] !== afterOut.metrics[metric.api]) changes.push({ field: `metrics.${metric.api}`, current: beforeOut.metrics[metric.api], proposed: afterOut.metrics[metric.api] })
  }
  if (!changes.length) return { card: row.card, platform, snapshot: before, changes }

  const problems = snapshotProblems(row.card, platform, next, { now: localNow(timeZone, new Date(now)), replacing: before.id })
  if (problems.length) refuse(problems)
  const nowIso = new Date(now).toISOString()
  const card = cleaned(rows, { ...updateSnapshot(row.card, platform, { ...next, updatedAt: nowIso }), updated: nowIso })
  return { card, platform, snapshot: card.analytics[platform].find((item) => item.id === snapshotId), changes }
}

// ---- Batches: several snapshots, across any number of ideas, in one preview and one approval ----------------------

export const BATCH_MAX = 50

/**
 * Several new snapshots at once. body: { snapshots: [{ idea, platform, captured_at, source?, metrics, notes? }],
 * exclude? }. idea is an id or a reference (IDEA-012). Each entry is checked exactly like a single snapshot, in order,
 * against the idea as the earlier entries leave it (so two entries can't record the same moment twice). All or
 * nothing: any problem refuses the whole batch, with every problem listed by entry.
 * snapshotIdFor(index) gives each new snapshot's id. exclude: change_ids (the entry's index as text) to leave out.
 * Returns { entries: [{ change_id, row, platform, snapshot, card }], updates: [{ row, card, platforms }] }.
 */
export function planAnalyticsBatch(body, rows, { snapshotIdFor, now, timeZone, exclude = [] }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send the batch as a JSON object: { "snapshots": [ ... ] }.')
  const errors = checkKeys(body, ['snapshots', 'exclude', ...CONTROL])
  if (!Array.isArray(body.snapshots) || body.snapshots.length === 0) errors.push(fieldError('snapshots', 'required', 'snapshots must be a list of 1 or more snapshots.'))
  else if (body.snapshots.length > BATCH_MAX) errors.push(fieldError('snapshots', 'too_many', `Send at most ${BATCH_MAX} snapshots at a time.`))
  if ('exclude' in body && (!Array.isArray(body.exclude) || body.exclude.some((id) => typeof id !== 'string'))) errors.push(fieldError('exclude', 'invalid_type', 'exclude must be a list of change_id strings from the preview.'))
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The batch isn’t valid.', errors)

  const skip = new Set(exclude)
  const working = new Map() // idea id -> { row (as first read), card (with this batch's snapshots so far), platforms }
  const entries = []
  const problems = []
  let conflicts = 0
  body.snapshots.forEach((raw, index) => {
    const changeId = String(index)
    if (skip.has(changeId)) return
    const at = (field) => `snapshots[${index}]${field ? `.${field}` : ''}`
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push(fieldError(at(), 'invalid_type', 'Each snapshot must be an object.')); return }
    const { idea, ...entry } = raw
    const row = findIdea(rows, idea)
    if (!row) { problems.push(fieldError(at('idea'), idea === undefined ? 'required' : 'not_found', 'Send the idea’s id or reference (e.g. IDEA-012) for each snapshot.')); return }
    const state = working.get(row.card.id) || { row, card: row.card, platforms: new Set() }
    try {
      const plan = planAnalyticsCreate(entry, { ...row, card: state.card }, rows, { snapshotId: snapshotIdFor(index), now, timeZone })
      state.card = plan.card
      state.platforms.add(plan.platform)
      working.set(row.card.id, state)
      entries.push({ change_id: changeId, row, platform: plan.platform, snapshot: plan.snapshot, card: plan.card })
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.status === 409) conflicts += 1
      const details = error.details?.length ? error.details : [fieldError('', error.code, error.message)]
      for (const detail of details) problems.push(fieldError(at(detail.field), detail.code, detail.message))
    }
  })
  if (problems.length) {
    // Only "not allowed" and duplicate problems: a conflict with what's stored (409). Anything malformed: 400.
    const status = conflicts > 0 && problems.every((p) => ['not_a_platform', 'not_posted', 'no_published_date', 'future_published_date', 'duplicate', 'before_publication'].includes(p.code)) ? 409 : 400
    throw new ApiError(status, status === 409 ? 'batch_refused' : 'validation_failed', `Nothing was recorded: ${problems.length === 1 ? 'one snapshot has a problem' : `${problems.length} problems`} (listed by entry). Fix or exclude those entries and preview again.`, problems)
  }
  if (!entries.length) throw new ApiError(400, 'nothing_to_do', 'Every snapshot was excluded.')
  return { entries, updates: [...working.values()].map((state) => ({ row: state.row, card: state.card, platforms: [...state.platforms] })) }
}
