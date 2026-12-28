// Performance analytics: snapshots of how a post is doing, recorded per platform and kept as history. Stored on the
// idea as
//   analytics: { tiktok: [snapshot, ...], blog: [...] }
// snapshot: { id, capturedAt, createdAt, updatedAt, source, metrics: { views: 1200, ... }, notes, scope? }
// scope (Instagram only): whether the numbers are Instagram's alone or Facebook and Instagram combined. Snapshots with
// different scopes are never compared as if they measured the same thing.
// capturedAt: when the numbers were read ("YYYY-MM-DDTHH:MM", studio time). For a screenshot, when it was taken.
// createdAt / updatedAt: when the record was typed in or changed (ISO timestamps), kept apart from capturedAt.
// metrics: only the ones recorded. A metric that isn't there is unknown, never zero.
//
// Rules (the same on the website, in the save check and in the API):
// - Only a platform marked Posted, with a published date that isn't in the future, can have analytics.
// - A capture time can't be before the published date or in the future.
// - Every snapshot is kept; adding one never replaces another. Snapshots can be corrected or deleted.
// - The same capture time twice, or the same numbers twice on the same day, is a duplicate and refused.
// - Snapshots are cumulative readings of one post: they're compared over time, never added up.
// - Publishing details that would leave analytics invalid (unposting, a later date, removing the platform) are refused
//   until the analytics are dealt with (analyticsConflicts).
import { PLATFORMS, ids } from './plannerFields.mjs'
import { publicationOf, publishedAt } from './publishing.mjs'
import { daysBetween } from './dates.mjs'

const COUNT_MAX = 1_000_000_000_000
// unit: count (whole number), seconds, percent (0-100). api: the name the API uses.
export const METRICS = [
  { key: 'views', api: 'views', label: 'Views', unit: 'count', group: 'reach' },
  { key: 'reach', api: 'accounts_reached', label: 'Unique viewers / accounts reached', short: 'Reached', unit: 'count', group: 'reach' },
  { key: 'profileVisits', api: 'profile_visits', label: 'Profile visits', unit: 'count', group: 'reach' },
  { key: 'nonFollowerPercent', api: 'non_follower_percent', label: 'Non-followers', unit: 'percent', group: 'reach' },
  { key: 'likes', api: 'likes', label: 'Likes', unit: 'count', group: 'engagement' },
  { key: 'comments', api: 'comments', label: 'Comments', unit: 'count', group: 'engagement' },
  { key: 'shares', api: 'shares', label: 'Shares', unit: 'count', group: 'engagement' },
  { key: 'saves', api: 'saves', label: 'Saves', unit: 'count', group: 'engagement' },
  { key: 'reposts', api: 'reposts', label: 'Reposts', unit: 'count', group: 'engagement' },
  { key: 'avgWatch', api: 'average_watch_time_seconds', label: 'Average watch time', unit: 'seconds', max: 86_400, group: 'watch' },
  { key: 'totalWatch', api: 'total_watch_time_seconds', label: 'Total watch time', unit: 'seconds', max: 100_000_000_000, group: 'watch' },
  { key: 'duration', api: 'video_duration_seconds', label: 'Video duration', unit: 'seconds', max: 86_400, group: 'watch' },
  { key: 'skipRate', api: 'skip_rate_percent', label: 'Skip rate', unit: 'percent', group: 'watch' },
  { key: 'retention3s', api: 'retention_3s_percent', label: 'First 3-second retention', short: '3-sec retention', unit: 'percent', group: 'watch' },
  { key: 'completionRate', api: 'completion_rate_percent', label: 'Completion rate', unit: 'percent', group: 'watch' },
  { key: 'followersGained', api: 'followers_gained', label: 'Followers gained', unit: 'count', group: 'followers' },
  { key: 'linkClicks', api: 'link_clicks', label: 'Link clicks', unit: 'count', group: 'followers' },
]
export const METRIC = Object.fromEntries(METRICS.map((metric) => [metric.key, metric]))
export const METRIC_GROUPS = [
  { id: 'reach', label: 'Reach' },
  { id: 'engagement', label: 'Engagement' },
  { id: 'watch', label: 'Watch time' },
  { id: 'followers', label: 'Followers and clicks' },
]
// Where the numbers came from. Automatic integrations would be added here later.
export const SOURCES = [
  { id: 'manual', label: 'Typed in' },
  { id: 'screenshot', label: 'From a screenshot' },
]
// Instagram's numbers can be its own or combined with Facebook's (a crossposted reel): which one a snapshot holds.
export const SCOPES = [
  { id: 'instagram', label: 'Instagram only' },
  { id: 'facebook-instagram', label: 'Facebook + Instagram combined' },
]
export const SCOPED_PLATFORMS = ['ig-reel', 'ig-post']
const SCOPE_IDS = SCOPES.map((scope) => scope.id)
export const NOTES_MAX = 2000
export const SNAPSHOTS_MAX = 500 // per platform, far more than anyone records by hand

const PLATFORM_IDS = ids(PLATFORMS)
const SOURCE_IDS = ids(SOURCES)
const platformName = (id) => PLATFORMS.find((platform) => platform.id === id)?.label || id

const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
/** A capture time: "YYYY-MM-DDTHH:MM", a real date and time. */
export const isDateTime = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value) && isDate(value.slice(0, 10))

/**
 * Checks one metric value. null, undefined or '' mean not recorded (returned as null, never 0).
 * Returns { value } or { error }.
 */
export function checkMetric(metric, raw) {
  if (raw === null || raw === undefined || raw === '') return { value: null }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { error: `${metric.label} must be a number.` }
  if (raw < 0) return { error: `${metric.label} can’t be negative.` }
  if (metric.unit === 'count') {
    if (!Number.isInteger(raw)) return { error: `${metric.label} must be a whole number.` }
    if (raw > COUNT_MAX) return { error: `${metric.label} is too large.` }
    return { value: raw }
  }
  if (metric.unit === 'percent' && raw > 100) return { error: `${metric.label} is a percentage, from 0 to 100.` }
  if (metric.unit === 'seconds' && raw > metric.max) return { error: `${metric.label} is too long (it’s in seconds).` }
  return { value: Math.round(raw * 100) / 100 }
}

/** The metrics with a value, cleaned. Bad values are dropped. */
function cleanMetrics(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const metric of METRICS) {
    const result = checkMetric(metric, raw[metric.key])
    if (!result.error && result.value !== null) out[metric.key] = result.value
  }
  return out
}

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/** Cleans what was saved: well-formed snapshots only, oldest first, for known platforms. */
export function cleanAnalytics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const platform of PLATFORM_IDS) {
    if (!Array.isArray(raw[platform])) continue
    const seen = new Set()
    const list = []
    for (const item of raw[platform].slice(0, SNAPSHOTS_MAX)) {
      const id = text(item?.id, 64)
      if (!id || seen.has(id) || !isDateTime(item.capturedAt)) continue
      seen.add(id)
      list.push({
        id,
        capturedAt: item.capturedAt,
        createdAt: text(item.createdAt, 40),
        updatedAt: text(item.updatedAt, 40),
        source: SOURCE_IDS.includes(item.source) ? item.source : 'manual',
        metrics: cleanMetrics(item.metrics),
        notes: text(item.notes, NOTES_MAX),
        ...(SCOPED_PLATFORMS.includes(platform) && SCOPE_IDS.includes(item.scope) && { scope: item.scope }),
      })
    }
    list.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.createdAt.localeCompare(b.createdAt))
    if (list.length) out[platform] = list
  }
  return out
}

/** A platform's snapshots, latest capture first. */
export const snapshotsOf = (card, platform) => [...(card.analytics?.[platform] || [])].reverse()
export const snapshotCount = (card, platform) => (card.analytics?.[platform] || []).length

/**
 * Whether a platform can have analytics now: { eligible, reason }. reason explains what's missing, for people.
 */
export function eligibility(card, platform, today) {
  if (!(card.platforms || []).includes(platform)) return { eligible: false, code: 'not_a_platform', reason: `This idea isn’t for ${platformName(platform)}.` }
  const publication = publicationOf(card, platform)
  if (publication.status !== 'posted') return { eligible: false, code: 'not_posted', reason: `Analytics can be added once ${platformName(platform)} is marked Posted under Publishing.` }
  if (!publication.date) return { eligible: false, code: 'no_published_date', reason: `Add the date it was published on ${platformName(platform)} first, so each snapshot knows how old the post was.` }
  if (today && publication.date > today) return { eligible: false, code: 'future_published_date', reason: `The published date for ${platformName(platform)} is in the future.` }
  return { eligible: true, code: 'eligible', reason: '' }
}

/** How old the post was when the numbers were read, in whole days (0 = the day it was published). */
export function postAge(card, platform, capturedAt) {
  const { date } = publicationOf(card, platform)
  return date && isDateTime(capturedAt) ? daysBetween(date, capturedAt.slice(0, 10)) : null
}
/**
 * How old the post was in whole hours, when its publication time is known (otherwise null). Never below 0.
 */
export function postAgeHours(card, platform, capturedAt) {
  const at = publishedAt(card, platform)
  if (at.length !== 16 || !isDateTime(capturedAt)) return null
  const hours = (Date.parse(`${capturedAt}:00Z`) - Date.parse(`${at}:00Z`)) / 3_600_000
  return Math.max(0, Math.floor(hours))
}
/** For people: hours in the first two days when the time is known ("5 hours after posting"), otherwise days. */
export function ageLabel(days, hours = null) {
  if (hours !== null && hours !== undefined && hours < 48) return hours === 0 ? 'within the first hour' : `${hours} hour${hours === 1 ? '' : 's'} after posting`
  return days === null || days === undefined ? '' : days === 0 ? 'posting day' : `${days} day${days === 1 ? '' : 's'} after posting`
}
export const scopeLabel = (scope) => SCOPES.find((item) => item.id === scope)?.label || ''
/** Whether two snapshots measure the same thing (the same scope, or neither has one). */
export const sameScope = (a, b) => (a?.scope || '') === (b?.scope || '')

const sameValues = (a, b) => JSON.stringify(a.metrics) === JSON.stringify(b.metrics) && a.notes === b.notes

/**
 * Checks a snapshot before it's added or changed. snapshot: { capturedAt, source, metrics, notes } (metrics already
 * checked one by one). now: "YYYY-MM-DDTHH:MM" in studio time. replacing: the id of the snapshot being edited.
 * Returns a list of { field, code, message } (empty when it's fine).
 */
export function snapshotProblems(card, platform, snapshot, { now, replacing = null }) {
  const problems = []
  const add = (field, code, message) => problems.push({ field, code, message })
  const today = now.slice(0, 10)
  const allowed = eligibility(card, platform, today)
  if (!allowed.eligible) { add('platform', allowed.code, allowed.reason); return problems }
  const { date } = publicationOf(card, platform)
  const at = publishedAt(card, platform)
  if (!isDateTime(snapshot.capturedAt)) add('captured_at', 'invalid_date', 'The capture time must be a date and time like 2026-12-22T14:30.')
  else if (snapshot.capturedAt.slice(0, 10) < date || (at.length === 16 && snapshot.capturedAt < at)) add('captured_at', 'before_publication', `The capture time can’t be before the post was published (${at.replace('T', ' ')}).`)
  else if (snapshot.capturedAt > now) add('captured_at', 'future_date', 'The capture time can’t be in the future.')
  if (!Object.keys(snapshot.metrics || {}).length && !snapshot.notes) add('metrics', 'empty', 'Record at least one number or a note.')
  if (snapshot.scope && !SCOPED_PLATFORMS.includes(platform)) add('scope', 'not_applicable', 'Scope is only for Instagram (Instagram only, or Facebook + Instagram combined).')
  else if (snapshot.scope && !SCOPE_IDS.includes(snapshot.scope)) add('scope', 'invalid_value', `scope must be one of: ${SCOPE_IDS.join(', ')}.`)
  if (!problems.length) {
    const others = (card.analytics?.[platform] || []).filter((item) => item.id !== replacing)
    const sameTime = others.find((item) => item.capturedAt === snapshot.capturedAt)
    const sameDay = others.find((item) => item.capturedAt.slice(0, 10) === snapshot.capturedAt.slice(0, 10) && sameValues(item, snapshot))
    if (sameTime) add('captured_at', 'duplicate', `There’s already a snapshot captured at ${snapshot.capturedAt.replace('T', ' ')} for ${platformName(platform)}. Edit that one instead.`)
    else if (sameDay) add('metrics', 'duplicate', `A snapshot with exactly these numbers was already captured that day (${sameDay.capturedAt.replace('T', ' ')}).`)
  }
  return problems
}

const withList = (card, platform, list) => {
  const analytics = { ...(card.analytics || {}) }
  if (list.length) analytics[platform] = [...list].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.createdAt.localeCompare(b.createdAt))
  else delete analytics[platform]
  return { ...card, analytics }
}
/** Adds a snapshot (never replacing another). */
export const addSnapshot = (card, platform, snapshot) => withList(card, platform, [...(card.analytics?.[platform] || []), snapshot])
/** Replaces one snapshot (a correction). */
export const updateSnapshot = (card, platform, snapshot) => withList(card, platform, (card.analytics?.[platform] || []).map((item) => (item.id === snapshot.id ? snapshot : item)))
export const deleteSnapshot = (card, platform, id) => withList(card, platform, (card.analytics?.[platform] || []).filter((item) => item.id !== id))

// ---- Calculated rates --------------------------------------------------------------------------------------------

const ENGAGEMENT = ['likes', 'comments', 'shares', 'saves']
// Each rate: what's divided by what. Shown with its formula so the denominator is always clear.
export const RATES = [
  { id: 'engagement_rate', label: 'Engagement rate', parts: ENGAGEMENT, denominator: 'views', formula: '(likes + comments + shares + saves) ÷ views' },
  { id: 'save_rate', label: 'Save rate', parts: ['saves'], denominator: 'views', formula: 'saves ÷ views' },
  { id: 'share_rate', label: 'Share rate', parts: ['shares'], denominator: 'views', formula: 'shares ÷ views' },
  { id: 'follower_conversion', label: 'Follower conversion', parts: ['followersGained'], denominator: 'views', formula: 'followers gained ÷ views' },
  { id: 'average_percent_watched', label: 'Average % watched', parts: ['avgWatch'], denominator: 'duration', formula: 'average watch time ÷ video duration' },
  { id: 'engagement_rate_by_reach', label: 'Engagement rate by reach', parts: ENGAGEMENT, denominator: 'reach', formula: '(likes + comments + shares + saves) ÷ accounts reached' },
  { id: 'utility_actions_per_1000', label: 'Utility actions per 1,000 views', parts: ['saves', 'shares'], denominator: 'views', scale: 1000, unit: 'per_1000_views', formula: '(saves + shares) ÷ views × 1,000' },
]
const lower = (key) => METRIC[key].label.toLowerCase()

/**
 * The rates that can be worked out from one snapshot's metrics. Each: { id, label, formula, denominator, unit, value,
 * reason }. unit is percent (value is a percentage) or per_1000_views; value has 2 decimals, or is null with a reason
 * when a number is missing or the denominator is zero. Average % watched can be over 100 when people rewatch.
 */
export function calculatedRates(metrics = {}) {
  return RATES.map((rate) => {
    const missing = [...rate.parts, rate.denominator].filter((key) => metrics[key] === undefined || metrics[key] === null)
    const base = { id: rate.id, label: rate.label, formula: rate.formula, denominator: METRIC[rate.denominator].api, unit: rate.unit || 'percent' }
    if (missing.length) return { ...base, value: null, reason: `Needs ${missing.map(lower).join(', ')}.` }
    if (metrics[rate.denominator] === 0) return { ...base, value: null, reason: `${METRIC[rate.denominator].label} is 0, so this can’t be worked out.` }
    const top = rate.parts.reduce((sum, key) => sum + metrics[key], 0)
    return { ...base, value: Math.round((top / metrics[rate.denominator]) * (rate.scale || 100) * 100) / 100, reason: '' }
  })
}

// ---- Keeping analytics valid ----------------------------------------------------------------------------------------

/**
 * Problems an idea's publishing details would cause for the analytics it has: a platform with snapshots that's no
 * longer selected, no longer Posted, has no published date, or a published date after its earliest snapshot.
 * Returns [{ platform, code, message }]; empty when everything is consistent.
 */
export function analyticsConflicts(card) {
  const problems = []
  for (const [platform, list] of Object.entries(card.analytics || {})) {
    if (!list?.length) continue
    const name = platformName(platform)
    const count = `${list.length} analytics snapshot${list.length === 1 ? '' : 's'}`
    const publication = publicationOf(card, platform)
    const earliestAt = list.reduce((min, item) => (item.capturedAt < min ? item.capturedAt : min), list[0].capturedAt)
    const earliest = earliestAt.slice(0, 10)
    const at = publishedAt(card, platform)
    if (!(card.platforms || []).includes(platform)) problems.push({ platform, code: 'platform_removed', message: `${name} has ${count}. Delete them under Performance on the idea page before removing ${name}.` })
    else if (publication.status !== 'posted') problems.push({ platform, code: 'not_posted', message: `${name} has ${count}, so it has to stay Posted. Delete them under Performance on the idea page first.` })
    else if (!publication.date) problems.push({ platform, code: 'no_published_date', message: `${name} has ${count}, so it needs a published date.` })
    else if (publication.date > earliest || (at.length === 16 && at > earliestAt)) problems.push({ platform, code: 'published_after_analytics', message: `${name}’s published date and time can’t be after its earliest analytics snapshot (${earliestAt.replace('T', ' ')}).` })
  }
  return problems
}

/**
 * The check when a whole card is saved (the website): its analytics must be consistent with its publishing details,
 * and any snapshot that's new or changed can't be captured in the future. Returns a message, or ''.
 */
export function analyticsSaveProblem(before, after, now) {
  const conflict = analyticsConflicts(after)[0]
  if (conflict) return conflict.message
  const old = new Map(Object.values(before?.analytics || {}).flat().map((item) => [item.id, JSON.stringify(item)]))
  for (const [platform, list] of Object.entries(after.analytics || {})) {
    const times = list.map((item) => item.capturedAt)
    const twice = times.find((time, index) => times.indexOf(time) !== index)
    if (twice) return `Two ${platformName(platform)} analytics snapshots are captured at the same time (${twice.replace('T', ' ')}).`
    for (const item of list) {
      if (old.get(item.id) === JSON.stringify(item)) continue
      if (item.capturedAt > now) return `A ${platformName(platform)} analytics snapshot is captured in the future (${item.capturedAt.replace('T', ' ')}).`
    }
  }
  return ''
}

// ---- Typing numbers in (the website) ----------------------------------------------------------------------------------

const SUFFIX = { k: 1e3, m: 1e6, b: 1e9 }
/** Seconds from "45", "45.5", "1:05", "1:02:03", "1h 2m 3s", "2m", "3d 4h". null if it can't be read. */
function readDuration(text) {
  const clean = text.trim().toLowerCase()
  if (/^\d+(\.\d+)?s?$/.test(clean)) return Number(clean.replace('s', ''))
  if (/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(clean)) {
    const parts = clean.split(':').map(Number)
    if (parts.slice(1).some((part) => part >= 60)) return null
    return parts.reduce((total, part) => total * 60 + part, 0)
  }
  const units = { d: 86_400, h: 3600, m: 60, s: 1 }
  const pieces = [...clean.matchAll(/(\d+(?:\.\d+)?)\s*(d|h|m|s)/g)]
  if (!pieces.length || clean.replace(/(\d+(?:\.\d+)?)\s*(d|h|m|s)|\s+/g, '') !== '') return null
  return pieces.reduce((total, [, value, unit]) => total + Number(value) * units[unit], 0)
}

/**
 * Reads what was typed for a metric, the way platforms show it: counts like "12,400", "12.4K" or "1.2M"; durations
 * like "12.5" (seconds), "1:05" or "2h 5m"; percentages like "45" or "45%". Blank is not recorded (null).
 * Returns { value } or { error }, checked like any other value (checkMetric).
 */
export function parseMetricInput(metric, typed) {
  const text = String(typed ?? '').trim()
  if (!text) return { value: null }
  let value = null
  if (metric.unit === 'count') {
    const match = text.replace(/[,\s]/g, '').toLowerCase().match(/^(\d+(?:\.\d+)?)([kmb])?$/)
    if (match) value = Math.round(Number(match[1]) * (SUFFIX[match[2]] || 1) * 1000) / 1000
  } else if (metric.unit === 'percent') {
    const match = text.replace(/\s/g, '').match(/^(\d+(?:\.\d+)?)%?$/)
    if (match) value = Number(match[1])
  } else value = readDuration(text)
  if (value === null || Number.isNaN(value)) {
    const example = metric.unit === 'count' ? '12400 or 12.4K' : metric.unit === 'percent' ? '45 or 45%' : '12.5, 1:05 or 2h 5m'
    return { error: `${metric.label}: type a number like ${example}.` }
  }
  return checkMetric(metric, value)
}

/** A duration for people: "12.5s", "1m 05s", "3h 02m", "2d 4h". */
export function formatDuration(seconds) {
  if (seconds < 60) return `${Math.round(seconds * 10) / 10}s`
  const whole = Math.round(seconds)
  const [d, h, m, s] = [Math.floor(whole / 86_400), Math.floor((whole % 86_400) / 3600), Math.floor((whole % 3600) / 60), whole % 60]
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`
  return `${m}m ${String(s).padStart(2, '0')}s`
}

/** A metric's value for people (blank when it wasn't recorded). */
export function formatMetric(metric, value) {
  if (value === null || value === undefined) return ''
  if (metric.unit === 'count') return value.toLocaleString('en-US')
  if (metric.unit === 'percent') return `${value}%`
  return formatDuration(value)
}

/** A metric's value as it would be typed back into the form (parseMetricInput reads it the same). */
export function metricInputText(metric, value) {
  if (value === null || value === undefined) return ''
  if (metric.unit !== 'seconds' || value < 60 || !Number.isInteger(value)) return String(value)
  // Whole seconds of a minute or more: "1h 2m 5s", exactly (never rounded, so editing a snapshot keeps its value).
  const parts = [[Math.floor(value / 3600), 'h'], [Math.floor((value % 3600) / 60), 'm'], [value % 60, 's']]
  return parts.filter(([n]) => n).map(([n, unit]) => `${n}${unit}`).join(' ')
}
