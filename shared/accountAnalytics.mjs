// Account analytics: snapshots of how a whole account is doing (followers, views, reach...), kept as history on the
// account card, separately from each post's analytics. Stored as
//   snapshots: [{ id, capturedAt, periodStart, periodEnd, createdAt, updatedAt, source, metrics, notes }]
// capturedAt: when the numbers were read ("YYYY-MM-DDTHH:MM", studio time), like a post's snapshots.
// periodStart / periodEnd: the reporting period the numbers cover ("YYYY-MM-DD", both included), e.g. the app's
// "Last 7 days". The follower total is as of the capture time; every other number covers the period.
// metrics: only the ones recorded, and only ones the account's platform has. A missing metric is unknown, never zero.
//
// Rules (the same on the website, in the save check and in the API):
// - A capture time can't be in the future. The period can't end after the capture date or start after it ends.
// - A period is needed whenever a number other than the follower total is recorded.
// - Every snapshot is kept; adding one never replaces another. Snapshots can be corrected (or deleted on the website).
// - The same capture time twice, or the same numbers and period twice on the same day, is a duplicate and refused.
// - Account numbers are never worked out by adding up posts' numbers (that would double-count reach).
import { checkMetric } from './analytics.mjs'

// availability per platform: 'yes' (the app shows it) or 'maybe' (only sometimes). Left out: the app doesn't have it.
// pointInTime: a running total as of the capture time, not a count for the period.
export const ACCOUNT_METRICS = [
  { key: 'followers', api: 'followers', label: 'Total followers', labels: { youtube: 'Total subscribers' }, unit: 'count', pointInTime: true, platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'followersGained', api: 'followers_gained', label: 'Followers gained', labels: { youtube: 'Subscribers gained' }, unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'followersLost', api: 'followers_lost', label: 'Followers lost', labels: { youtube: 'Subscribers lost' }, unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'views', api: 'views', label: 'Views', unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'reach', api: 'accounts_reached', label: 'Accounts reached', labels: { tiktok: 'Unique viewers', youtube: 'Unique viewers' }, unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'profileVisits', api: 'profile_visits', label: 'Profile visits', labels: { tiktok: 'Profile views' }, unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes' } },
  { key: 'likes', api: 'likes', label: 'Likes', unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'comments', api: 'comments', label: 'Comments', unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'shares', api: 'shares', label: 'Shares', unit: 'count', platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'saves', api: 'saves', label: 'Saves', unit: 'count', platforms: { instagram: 'yes', tiktok: 'maybe' } },
  { key: 'watchTime', api: 'watch_time_seconds', label: 'Watch time', unit: 'seconds', max: 100_000_000_000, platforms: { instagram: 'maybe', tiktok: 'yes', youtube: 'yes' } },
  { key: 'returningViewers', api: 'returning_viewers', label: 'Returning viewers', unit: 'count', platforms: { instagram: 'maybe', tiktok: 'maybe', youtube: 'yes' } },
  { key: 'linkClicks', api: 'external_link_clicks', label: 'External link clicks', unit: 'count', platforms: { instagram: 'maybe', tiktok: 'maybe', youtube: 'maybe' } },
]
export const ACCOUNT_METRIC = Object.fromEntries(ACCOUNT_METRICS.map((metric) => [metric.key, metric]))
export const ACCOUNT_SOURCES = [
  { id: 'manual', label: 'Typed in' },
  { id: 'screenshot', label: 'From a screenshot' },
]
// Reporting periods the apps offer, for the form. Custom: pick both dates.
export const PERIOD_PRESETS = [7, 14, 28, 30, 60, 90]
export const ACCOUNT_SNAPSHOTS_MAX = 2000
export const ACCOUNT_NOTES_MAX = 2000
const SOURCE_IDS = ACCOUNT_SOURCES.map((item) => item.id)

/** The metrics an account's platform has, each with its label for that platform and its availability. */
export const metricsFor = (platform) => ACCOUNT_METRICS.filter((metric) => metric.platforms[platform])
  .map((metric) => ({ ...metric, label: metric.labels?.[platform] || metric.label, availability: metric.platforms[platform] }))
export const metricLabel = (key, platform) => ACCOUNT_METRIC[key]?.labels?.[platform] || ACCOUNT_METRIC[key]?.label || key

const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
export const isDateTime = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value) && isDate(value.slice(0, 10))
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/** Days in a period, both ends included (7 for a week). null without both dates. */
export const periodDays = (start, end) => (isDate(start) && isDate(end) ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1 : null)
/** The start of an n-day period ending on `end`. */
export const periodStartFor = (end, days) => new Date(Date.parse(`${end}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10)
/** For people: "Last 7 days (Dec 22 – Dec 28)" style, or the two dates. */
export function periodLabel(start, end) {
  const days = periodDays(start, end)
  if (!days) return ''
  const fmt = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return `${days} day${days === 1 ? '' : 's'}: ${fmt(start)} – ${fmt(end)}`
}

/** The metrics with a value, cleaned, keeping only those the platform has. */
function cleanMetrics(raw, platform) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const metric of metricsFor(platform)) {
    const result = checkMetric(metric, raw[metric.key])
    if (!result.error && result.value !== null) out[metric.key] = result.value
  }
  return out
}

/** Cleans an account's saved snapshots: well-formed ones only, oldest capture first. */
export function cleanAccountSnapshots(raw, platform) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const list = []
  for (const item of raw.slice(0, ACCOUNT_SNAPSHOTS_MAX)) {
    const id = text(item?.id, 64)
    if (!id || seen.has(id) || !isDateTime(item.capturedAt)) continue
    seen.add(id)
    const period = isDate(item.periodStart) && isDate(item.periodEnd) && item.periodStart <= item.periodEnd
    list.push({
      id,
      capturedAt: item.capturedAt,
      periodStart: period ? item.periodStart : '',
      periodEnd: period ? item.periodEnd : '',
      createdAt: text(item.createdAt, 40),
      updatedAt: text(item.updatedAt, 40),
      source: SOURCE_IDS.includes(item.source) ? item.source : 'manual',
      metrics: cleanMetrics(item.metrics, platform),
      notes: text(item.notes, ACCOUNT_NOTES_MAX),
    })
  }
  return list.sort(byCapture)
}
const byCapture = (a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.createdAt.localeCompare(b.createdAt)

/** An account's snapshots, latest capture first. */
export const accountSnapshotsOf = (account) => [...(account.snapshots || [])].reverse()

const samePeriodAndValues = (a, b) => a.periodStart === b.periodStart && a.periodEnd === b.periodEnd && JSON.stringify(a.metrics) === JSON.stringify(b.metrics) && a.notes === b.notes

/**
 * Checks a snapshot before it's added or changed. snapshot: { capturedAt, periodStart, periodEnd, metrics, notes }
 * (metrics already checked one by one). now: "YYYY-MM-DDTHH:MM" in studio time. replacing: the id being corrected.
 * Returns [{ field, code, message }] (empty when it's fine).
 */
export function accountSnapshotProblems(account, snapshot, { now, replacing = null }) {
  const problems = []
  const add = (field, code, message) => problems.push({ field, code, message })
  const available = new Set(metricsFor(account.platform).map((metric) => metric.key))
  for (const key of Object.keys(snapshot.metrics || {})) if (!available.has(key)) add(`metrics.${ACCOUNT_METRIC[key]?.api || key}`, 'not_available', `${metricLabel(key, account.platform)} isn’t a ${account.platform} account metric.`)
  if (!isDateTime(snapshot.capturedAt)) add('captured_at', 'invalid_date', 'The capture time must be a date and time like 2026-12-28T09:30.')
  else if (snapshot.capturedAt > now) add('captured_at', 'future_date', 'The capture time can’t be in the future.')
  const hasStart = Boolean(snapshot.periodStart)
  const hasEnd = Boolean(snapshot.periodEnd)
  if (hasStart !== hasEnd) add(hasStart ? 'period_end' : 'period_start', 'incomplete_period', 'Give both the first and last day of the reporting period.')
  else if (hasStart && (!isDate(snapshot.periodStart) || !isDate(snapshot.periodEnd))) add('period_start', 'invalid_date', 'Period dates must be dates like 2026-12-22.')
  else if (hasStart && snapshot.periodStart > snapshot.periodEnd) add('period_start', 'invalid_period', 'The period can’t start after it ends.')
  else if (hasStart && isDateTime(snapshot.capturedAt) && snapshot.periodEnd > snapshot.capturedAt.slice(0, 10)) add('period_end', 'period_after_capture', 'The period can’t end after the day the numbers were read.')
  const periodMetrics = Object.keys(snapshot.metrics || {}).filter((key) => !ACCOUNT_METRIC[key]?.pointInTime)
  if (periodMetrics.length && !hasStart && !hasEnd) add('period_start', 'period_required', `Say which reporting period ${periodMetrics.map((key) => metricLabel(key, account.platform).toLowerCase()).join(', ')} cover${periodMetrics.length === 1 ? 's' : ''} (for example the last 7 days).`)
  if (!Object.keys(snapshot.metrics || {}).length && !snapshot.notes) add('metrics', 'empty', 'Record at least one number or a note.')
  if (!problems.length) {
    const others = (account.snapshots || []).filter((item) => item.id !== replacing)
    const sameTime = others.find((item) => item.capturedAt === snapshot.capturedAt)
    const sameDay = others.find((item) => item.capturedAt.slice(0, 10) === snapshot.capturedAt.slice(0, 10) && samePeriodAndValues(item, { periodStart: '', periodEnd: '', notes: '', ...snapshot }))
    if (sameTime) add('captured_at', 'duplicate', `There’s already a snapshot captured at ${snapshot.capturedAt.replace('T', ' ')}. Correct that one instead.`)
    else if (sameDay) add('metrics', 'duplicate', `A snapshot with exactly these numbers was already captured that day (${sameDay.capturedAt.replace('T', ' ')}).`)
  }
  return problems
}

const withList = (account, list) => ({ ...account, snapshots: [...list].sort(byCapture) })
/** Adds a snapshot (never replacing another). */
export const addAccountSnapshot = (account, snapshot) => withList(account, [...(account.snapshots || []), snapshot])
/** Replaces one snapshot (a correction): same id, so no duplicate is created. */
export const updateAccountSnapshot = (account, snapshot) => withList(account, (account.snapshots || []).map((item) => (item.id === snapshot.id ? snapshot : item)))
export const deleteAccountSnapshot = (account, id) => withList(account, (account.snapshots || []).filter((item) => item.id !== id))

/**
 * The check when an account is saved from the website: no two snapshots at the same capture time, and no new or
 * changed one captured in the future. Returns a message, or ''.
 */
export function accountSnapshotSaveProblem(before, after, now) {
  const list = after.snapshots || []
  const times = list.map((item) => item.capturedAt)
  const twice = times.find((time, index) => times.indexOf(time) !== index)
  if (twice) return `Two snapshots for @${after.handle} are captured at the same time (${twice.replace('T', ' ')}).`
  const old = new Map((before?.snapshots || []).map((item) => [item.id, JSON.stringify(item)]))
  for (const item of list) {
    if (old.get(item.id) === JSON.stringify(item)) continue
    if (item.capturedAt > now) return `A snapshot for @${after.handle} is captured in the future (${item.capturedAt.replace('T', ' ')}).`
  }
  return ''
}
