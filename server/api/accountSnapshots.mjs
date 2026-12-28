// Account analytics through the API: reading an account's snapshots, and working out a new snapshot or a correction.
// The rules are in shared/accountAnalytics.mjs, the same ones the website uses. Nothing here talks to the database.
import {
  ACCOUNT_METRICS, ACCOUNT_NOTES_MAX, ACCOUNT_SOURCES, BREAKDOWNS, accountSnapshotProblems, breakdownsFor, checkAccountMetric, checkBreakdown, inputBreakdownsFor, inputMetricsFor,
  accountSnapshotsOf, addAccountSnapshot, metricsFor, periodDays, updateAccountSnapshot,
} from '../../shared/accountAnalytics.mjs'
import { localNow } from '../../shared/dates.mjs'
import { cleanCards } from '../planner.mjs'
import { ApiError, fieldError } from './fields.mjs'
import { studioTime } from './analytics.mjs'

const CONTROL = ['mode', 'preview_token', 'user_approved']
const BY_API = Object.fromEntries(ACCOUNT_METRICS.map((metric) => [metric.api, metric]))
const SOURCE_IDS = ACCOUNT_SOURCES.map((item) => item.id)
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

// A card as the API returns it (active times use utc_offset; null when not recorded).
function breakdownOut(card, value) {
  if (value === undefined || value === null) return null
  if (card.kind !== 'times' && card.kind !== 'clock') return value
  return { utc_offset: value.utcOffset || null, peaks: value.peaks || [], levels: value.levels || null }
}

/** One snapshot as the API returns it: every metric the platform has (null = not recorded). */
export function accountSnapshotOut(account, snapshot) {
  return {
    id: snapshot.id,
    captured_at: snapshot.capturedAt,
    period_start: snapshot.periodStart || null,
    period_end: snapshot.periodEnd || null,
    period_days: periodDays(snapshot.periodStart, snapshot.periodEnd),
    source: snapshot.source,
    // Every metric the platform asks for (null = not recorded), plus any no-longer-asked-for one this snapshot has.
    metrics: Object.fromEntries(metricsFor(account.platform).filter((metric) => metric.availability !== 'legacy' || snapshot.metrics[metric.key] !== undefined).map((metric) => [metric.api, snapshot.metrics[metric.key] ?? null])),
    breakdowns: Object.fromEntries(breakdownsFor(account.platform).filter((card) => card.availability !== 'legacy' || snapshot.breakdowns?.[card.key] !== undefined).map((card) => [card.api, breakdownOut(card, snapshot.breakdowns?.[card.key])])),
    notes: snapshot.notes || null,
    created_at: snapshot.createdAt || null,
    updated_at: snapshot.updatedAt || null,
  }
}

/** The cards an account's platform shows, for the API: [{ name, label, kind, options?, availability }]. */
export const accountBreakdownsOut = (platform) => breakdownsFor(platform).filter((card) => card.availability !== 'legacy').map((card) => ({
  name: card.api, label: card.label, kind: card.kind, ...(card.options && { options: card.options.map((option) => option.id) }), ...(card.columns && { columns: card.columns.map((column) => column.id) }), availability: card.availability === 'yes' ? 'always' : 'sometimes',
}))

/** The metrics an account can have, for the API: [{ name, label, unit, point_in_time, availability }]. */
export const accountMetricsOut = (platform) => metricsFor(platform).filter((metric) => metric.availability !== 'legacy').map((metric) => ({
  name: metric.api, label: metric.label, unit: { signed: 'signed_count', usd: 'usd' }[metric.unit] || metric.unit, point_in_time: Boolean(metric.pointInTime), availability: metric.availability === 'yes' ? 'always' : 'sometimes',
}))

/** Filters for reading snapshots: captured_from / captured_to (dates, both included). */
export function parseAccountSnapshotQuery(params) {
  const details = []
  for (const key of params.keys()) if (!['captured_from', 'captured_to'].includes(key)) details.push(fieldError(key, 'unknown_parameter', 'Supported: captured_from, captured_to.'))
  const from = params.get('captured_from')
  const to = params.get('captured_to')
  if (from !== null && !isDate(from)) details.push(fieldError('captured_from', 'invalid_date', 'Use a date like 2026-12-01.'))
  if (to !== null && !isDate(to)) details.push(fieldError('captured_to', 'invalid_date', 'Use a date like 2026-12-31.'))
  if (details.length) throw new ApiError(400, 'invalid_request', 'Some parameters aren’t valid.', details)
  return { from, to }
}

/** An account's analytics: what it can record, and its snapshots (latest capture first), optionally by capture date. */
export function accountAnalyticsOut(row, { from = null, to = null } = {}, timeZone) {
  const account = row.card
  const snapshots = accountSnapshotsOf(account)
    .filter((item) => (!from || item.capturedAt.slice(0, 10) >= from) && (!to || item.capturedAt.slice(0, 10) <= to))
  return {
    account_id: account.id, platform: account.platform, handle: account.handle, version: row.version, timezone: timeZone,
    available_metrics: accountMetricsOut(account.platform),
    available_breakdowns: accountBreakdownsOut(account.platform),
    snapshot_count: (account.snapshots || []).length,
    snapshots: snapshots.map((item) => accountSnapshotOut(account, item)),
  }
}

function checkKeys(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send the snapshot as a JSON object.')
  return Object.keys(body).filter((key) => !allowed.includes(key) && !CONTROL.includes(key)).map((key) => fieldError(key, 'unknown_field', `Supported: ${allowed.join(', ')}.`))
}

// existing: the metrics of the snapshot being corrected (a legacy metric it has may still be changed).
function readFields(body, account, timeZone, existing = {}, existingBreakdowns = {}) {
  const errors = []
  const fields = {}
  if ('captured_at' in body) {
    const value = studioTime(body.captured_at, timeZone)
    if (!value) errors.push(fieldError('captured_at', 'invalid_date', `captured_at must be a date and time: studio time like 2026-12-28T09:30 (${timeZone}), or a timestamp with Z or an offset.`))
    else fields.capturedAt = value
  }
  for (const [name, key] of [['period_start', 'periodStart'], ['period_end', 'periodEnd']]) {
    if (!(name in body)) continue
    if (body[name] === null) fields[key] = ''
    else if (!isDate(body[name])) errors.push(fieldError(name, 'invalid_date', `${name} must be a date like 2026-12-22, or null.`))
    else fields[key] = body[name]
  }
  if ('source' in body) {
    if (!SOURCE_IDS.includes(body.source)) errors.push(fieldError('source', 'invalid_value', `source must be one of: ${SOURCE_IDS.join(', ')}.`))
    else fields.source = body.source
  }
  if ('notes' in body) {
    if (body.notes !== null && typeof body.notes !== 'string') errors.push(fieldError('notes', 'invalid_type', 'notes must be text or null.'))
    else if ((body.notes || '').trim().length > ACCOUNT_NOTES_MAX) errors.push(fieldError('notes', 'too_long', `notes can be at most ${ACCOUNT_NOTES_MAX} characters.`))
    else fields.notes = (body.notes || '').trim()
  }
  if ('metrics' in body) {
    if (!body.metrics || typeof body.metrics !== 'object' || Array.isArray(body.metrics)) errors.push(fieldError('metrics', 'invalid_type', 'metrics must be an object, e.g. { "followers": 12400, "views": 80500 }.'))
    else {
      const available = inputMetricsFor(account.platform, existing)
      fields.metrics = {}
      for (const [name, raw] of Object.entries(body.metrics)) {
        const metric = BY_API[name]
        if (!metric) { errors.push(fieldError(`metrics.${name}`, 'unknown_field', `Unknown metric. For ${account.platform}: ${available.map((item) => item.api).join(', ')}.`)); continue }
        if (!available.some((item) => item.key === metric.key)) { errors.push(fieldError(`metrics.${name}`, 'not_available', `${name} isn’t a ${account.platform} account metric. For ${account.platform}: ${available.map((item) => item.api).join(', ')}.`)); continue }
        const result = checkAccountMetric(metric, raw)
        if (result.error) errors.push(fieldError(`metrics.${name}`, 'invalid_value', result.error))
        else fields.metrics[metric.key] = result.value
      }
    }
  }
  if ('breakdowns' in body) {
    if (!body.breakdowns || typeof body.breakdowns !== 'object' || Array.isArray(body.breakdowns)) errors.push(fieldError('breakdowns', 'invalid_type', 'breakdowns must be an object, e.g. { "gender": { "women": 60, "men": 40 } }.'))
    else {
      const available = inputBreakdownsFor(account.platform, existingBreakdowns)
      fields.breakdowns = {}
      for (const [name, raw] of Object.entries(body.breakdowns)) {
        const known = BREAKDOWNS.find((card) => card.api === name)
        const card = available.find((item) => item.api === name)
        if (!known) { errors.push(fieldError(`breakdowns.${name}`, 'unknown_field', `Unknown breakdown. For ${account.platform}: ${available.map((item) => item.api).join(', ')}.`)); continue }
        if (!card) { errors.push(fieldError(`breakdowns.${name}`, 'not_available', `${name} isn’t shown for ${account.platform} accounts. For ${account.platform}: ${available.map((item) => item.api).join(', ')}.`)); continue }
        const result = checkBreakdown(card, raw)
        if (result.error) errors.push(fieldError(`breakdowns.${name}`, 'invalid_value', result.error))
        else fields.breakdowns[card.key] = result.value
      }
    }
  }
  return { fields, errors }
}

function refuse(problems) {
  const details = problems.map((p) => fieldError(p.field, p.code, p.message))
  if (problems[0].code === 'duplicate') throw new ApiError(409, 'duplicate_snapshot', problems[0].message, details)
  throw new ApiError(400, 'validation_failed', 'The snapshot isn’t valid.', details)
}
const cleaned = (card) => cleanCards([card]).find((item) => item.id === card.id)

/**
 * A new account snapshot. body: { captured_at, period_start?, period_end?, source?, metrics, notes? }. Returns
 * { card, snapshot }.
 */
export function planAccountSnapshotCreate(body, row, { snapshotId, now, timeZone }) {
  const errors = checkKeys(body, ['captured_at', 'period_start', 'period_end', 'source', 'metrics', 'breakdowns', 'notes'])
  if (!('captured_at' in body)) errors.push(fieldError('captured_at', 'required', 'Send when the numbers were read (for a screenshot, when it was taken), e.g. 2026-12-28T09:30.'))
  const { fields, errors: fieldErrors } = readFields(body, row.card, timeZone)
  errors.push(...fieldErrors)
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The snapshot isn’t valid.', errors)
  const nowIso = new Date(now).toISOString()
  const metrics = Object.fromEntries(Object.entries(fields.metrics || {}).filter(([, value]) => value !== null))
  const breakdowns = Object.fromEntries(Object.entries(fields.breakdowns || {}).filter(([, value]) => value !== null))
  const snapshot = { id: snapshotId, capturedAt: fields.capturedAt, periodStart: fields.periodStart || '', periodEnd: fields.periodEnd || '', createdAt: nowIso, updatedAt: nowIso, source: fields.source || 'manual', metrics, breakdowns, notes: fields.notes || '' }
  const problems = accountSnapshotProblems(row.card, snapshot, { now: localNow(timeZone, new Date(now)) })
  if (problems.length) refuse(problems)
  const card = cleaned({ ...addAccountSnapshot(row.card, snapshot), updated: nowIso })
  return { card, snapshot: card.snapshots.find((item) => item.id === snapshotId) }
}

/**
 * A correction: any of { captured_at, period_start, period_end, source, metrics, notes }. Metrics sent change (null
 * clears one); the rest stay. The snapshot keeps its id, so nothing is duplicated. Returns { card, snapshot, changes }.
 */
export function planAccountSnapshotUpdate(body, row, snapshotId, { now, timeZone }) {
  const before = (row.card.snapshots || []).find((item) => item.id === snapshotId)
  if (!before) throw new ApiError(404, 'not_found', 'This account has no snapshot with that id.')
  const errors = checkKeys(body, ['captured_at', 'period_start', 'period_end', 'source', 'metrics', 'breakdowns', 'notes'])
  const { fields, errors: fieldErrors } = readFields(body, row.card, timeZone, before.metrics, before.breakdowns || {})
  errors.push(...fieldErrors)
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The changes aren’t valid.', errors)
  const metrics = { ...before.metrics }
  for (const [key, value] of Object.entries(fields.metrics || {})) { if (value === null) delete metrics[key]; else metrics[key] = value }
  const breakdowns = { ...(before.breakdowns || {}) }
  for (const [key, value] of Object.entries(fields.breakdowns || {})) { if (value === null) delete breakdowns[key]; else breakdowns[key] = value }
  const next = {
    ...before,
    capturedAt: fields.capturedAt ?? before.capturedAt,
    periodStart: fields.periodStart ?? before.periodStart,
    periodEnd: fields.periodEnd ?? before.periodEnd,
    source: fields.source ?? before.source,
    notes: fields.notes ?? before.notes,
    metrics,
    breakdowns,
  }
  const a = accountSnapshotOut(row.card, before)
  const b = accountSnapshotOut(row.card, next)
  const changes = []
  for (const key of ['captured_at', 'period_start', 'period_end', 'source', 'notes']) if (a[key] !== b[key]) changes.push({ field: key, current: a[key], proposed: b[key] })
  for (const name of Object.keys(a.metrics)) if (a.metrics[name] !== b.metrics[name]) changes.push({ field: `metrics.${name}`, current: a.metrics[name], proposed: b.metrics[name] })
  for (const name of Object.keys(a.breakdowns)) if (JSON.stringify(a.breakdowns[name]) !== JSON.stringify(b.breakdowns[name])) changes.push({ field: `breakdowns.${name}`, current: a.breakdowns[name], proposed: b.breakdowns[name] })
  if (!changes.length) return { card: row.card, snapshot: before, changes }
  const problems = accountSnapshotProblems(row.card, next, { now: localNow(timeZone, new Date(now)), replacing: before.id })
  if (problems.length) refuse(problems)
  const nowIso = new Date(now).toISOString()
  const card = cleaned({ ...updateAccountSnapshot(row.card, { ...next, updatedAt: nowIso }), updated: nowIso })
  return { card, snapshot: card.snapshots.find((item) => item.id === snapshotId), changes }
}
