// Account analytics: snapshots of how a whole account is doing (followers, views, reach...), kept as history on the
// account card, separately from each post's analytics. Stored as
//   snapshots: [{ id, capturedAt, periodStart, periodEnd, createdAt, updatedAt, source, metrics, breakdowns, notes }]
// capturedAt: when the numbers were read ("YYYY-MM-DDTHH:MM", studio time), like a post's snapshots.
// periodStart / periodEnd: the reporting period the numbers cover ("YYYY-MM-DD", both included), e.g. the app's
// "Last 7 days". The follower total is as of the capture time; every other number covers the period.
// metrics: only the ones recorded, and only ones the account's platform has. A missing metric is unknown, never zero.
// breakdowns: audience and content splits the platform shows (see BREAKDOWNS), only the ones recorded:
//   shares:  { women: 61.5, men: 37, other: 1.5 }           (percent of the whole, fixed options)
//   ranked:  [{ name: 'Singapore', percent: 22.4 }, ...]     (the app's top list, most first)
//   times:   { utcOffset: '+08:00', peaks: [{ days: ['tue', 'wed'], from: 3, to: 6 }], levels: { sun: [80, 81, ...8] } }
//            (as Instagram shows it: the time zone it lists, the "most active" day and time ranges, and optionally
//            each day's histogram: 8 three-hour bars from 12a to 9p, as the raw numbers the app shows)
//
// Rules (the same on the website, in the save check and in the API):
// - A capture time can't be in the future. The period can't end after the capture date or start after it ends.
// - A period is needed whenever a number other than the follower total is recorded.
// - Every snapshot is kept; adding one never replaces another. Snapshots can be corrected (or deleted on the website).
// - The same capture time twice, or the same numbers and period twice on the same day, is a duplicate and refused.
// - Account numbers are never worked out by adding up posts' numbers (that would double-count reach).
import { checkMetric, formatMetric, parseMetricInput } from './analytics.mjs'
import { CITIES, findCity, findCountry } from './places.mjs'

// availability per platform: 'yes' (the app shows it) or 'maybe' (only sometimes). Left out: the app doesn't have it.
// 'legacy': no longer asked for (recorded another way now), but values already saved are kept and shown.
// pointInTime: a running total as of the capture time, not a count for the period.
// section: where it sits on platforms whose snapshot view has sections (TikTok: Overview, Viewers, Followers).
// unit: count, seconds, signed (a whole number that can be below zero, like net followers), or usd (money, 2 decimals).
const TT_OVERVIEW = { tiktok: 'overview' }
const TT_VIEWERS = { tiktok: 'viewers' }
const TT_FOLLOWERS = { tiktok: 'followers' }
export const ACCOUNT_METRICS = [
  { key: 'followers', api: 'followers', label: 'Total followers', labels: { youtube: 'Total subscribers' }, unit: 'count', pointInTime: true, section: TT_FOLLOWERS, platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'legacy' } },
  { key: 'netFollowers', api: 'net_followers', label: 'Net followers', unit: 'signed', section: TT_FOLLOWERS, platforms: { tiktok: 'yes' } },
  { key: 'followersGained', api: 'followers_gained', label: 'Followers gained', labels: { youtube: 'Subscribers gained' }, unit: 'count', platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'followersLost', api: 'followers_lost', label: 'Followers lost', labels: { youtube: 'Subscribers lost' }, unit: 'count', platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'views', api: 'views', label: 'Views', labels: { tiktok: 'Post views' }, unit: 'count', section: TT_OVERVIEW, platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'yes' } },
  { key: 'reach', api: 'accounts_reached', label: 'Accounts reached', labels: { tiktok: 'Total viewers', youtube: 'Unique viewers' }, unit: 'count', section: TT_VIEWERS, platforms: { instagram: 'yes', tiktok: 'yes', youtube: 'legacy' } },
  { key: 'newViewers', api: 'new_viewers', label: 'New viewers', unit: 'count', section: TT_VIEWERS, platforms: { tiktok: 'yes' } },
  { key: 'profileVisits', api: 'profile_visits', label: 'Profile visits', labels: { tiktok: 'Profile views' }, unit: 'count', section: TT_OVERVIEW, platforms: { instagram: 'yes', tiktok: 'yes' } },
  // Instagram: likes, comments, shares, saves, reposts and replies are recorded per content type (interactionsByContentType).
  { key: 'likes', api: 'likes', label: 'Likes', unit: 'count', section: TT_OVERVIEW, platforms: { instagram: 'legacy', tiktok: 'yes', youtube: 'yes' } },
  { key: 'comments', api: 'comments', label: 'Comments', unit: 'count', section: TT_OVERVIEW, platforms: { instagram: 'legacy', tiktok: 'yes', youtube: 'legacy' } },
  { key: 'shares', api: 'shares', label: 'Shares', unit: 'count', section: TT_OVERVIEW, platforms: { instagram: 'legacy', tiktok: 'yes', youtube: 'yes' } },
  { key: 'rewards', api: 'estimated_rewards_usd', label: 'Est. rewards (USD)', unit: 'usd', section: TT_OVERVIEW, platforms: { tiktok: 'yes' } },
  { key: 'saves', api: 'saves', label: 'Saves', unit: 'count', platforms: { instagram: 'legacy', tiktok: 'legacy' } },
  { key: 'reposts', api: 'reposts', label: 'Reposts', unit: 'count', platforms: { instagram: 'legacy', tiktok: 'legacy' } },
  { key: 'replies', api: 'replies', label: 'Replies', labels: { instagram: 'Replies (stories)' }, unit: 'count', platforms: { instagram: 'legacy' } },
  { key: 'watchTime', api: 'watch_time_seconds', label: 'Watch time', unit: 'seconds', max: 100_000_000_000, platforms: { instagram: 'legacy', tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'returningViewers', api: 'returning_viewers', label: 'Returning viewers', unit: 'count', platforms: { instagram: 'legacy', tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'linkClicks', api: 'external_link_clicks', label: 'External link clicks', unit: 'count', platforms: { instagram: 'maybe', tiktok: 'legacy', youtube: 'legacy' } },
]
// Platforms whose snapshot view is split the way their app is (the rest show numbers, then cards).
export const PLATFORM_SECTIONS = {
  tiktok: [{ id: 'overview', label: 'Overview' }, { id: 'viewers', label: 'Viewers' }, { id: 'followers', label: 'Followers' }],
}
/** Where a metric or card sits on a platform with sections ('' when the platform has none). */
export const sectionOf = (item, platform) => item.section?.[platform] || ''

const COUNT_LIMIT = 1_000_000_000_000
/** A value for people: "$1,234.50" for USD, "+12" / "−3" for signed counts, otherwise like a post's metric. */
export function formatAccountMetric(metric, value) {
  if (value === null || value === undefined) return ''
  if (metric.unit === 'usd') return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (metric.unit === 'signed') return value > 0 ? `+${value.toLocaleString('en-US')}` : value < 0 ? `−${Math.abs(value).toLocaleString('en-US')}` : '0'
  return formatMetric(metric, value)
}
/** What was typed for an account metric: "$12.40" or "12.4" for USD, "+12", "-3" or "1.2K" for signed counts. */
export function parseAccountMetricInput(metric, typed) {
  if (metric.unit !== 'signed' && metric.unit !== 'usd') return parseMetricInput(metric, typed)
  const text = String(typed ?? '').trim().replace(/[,\s]/g, '').replace(/^\$/, '').replace('−', '-')
  if (!text) return { value: null }
  if (metric.unit === 'usd') {
    if (!/^\d+(\.\d+)?$/.test(text)) return { error: `${metric.label}: type an amount like 12.40.` }
    return checkAccountMetric(metric, Number(text))
  }
  const match = text.toLowerCase().match(/^([+-])?(\d+(?:\.\d+)?)(k|m)?$/)
  if (!match) return { error: `${metric.label}: type a whole number like 25, +25 or -3.` }
  const value = Math.round(Number(match[2]) * ({ k: 1e3, m: 1e6 }[match[3]] || 1)) * (match[1] === '-' ? -1 : 1)
  return checkAccountMetric(metric, value)
}
/** Checks one account metric value: like a post's (checkMetric), plus signed counts and USD amounts. */
export function checkAccountMetric(metric, raw) {
  if (metric.unit !== 'signed' && metric.unit !== 'usd') return checkMetric(metric, raw)
  if (raw === null || raw === undefined || raw === '') return { value: null }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { error: `${metric.label} must be a number.` }
  if (metric.unit === 'signed') {
    if (!Number.isInteger(raw)) return { error: `${metric.label} must be a whole number.` }
    if (Math.abs(raw) > COUNT_LIMIT) return { error: `${metric.label} is too large.` }
    return { value: raw }
  }
  if (raw < 0) return { error: `${metric.label} can’t be negative.` }
  if (raw > COUNT_LIMIT) return { error: `${metric.label} is too large.` }
  return { value: Math.round(raw * 100) / 100 }
}
export const ACCOUNT_METRIC = Object.fromEntries(ACCOUNT_METRICS.map((metric) => [metric.key, metric]))
export const ACCOUNT_SOURCES = [
  { id: 'manual', label: 'Typed in' },
  { id: 'screenshot', label: 'From a screenshot' },
]
// Audience and content splits ("cards"). Each platform shows a different set (availability as for metrics).
// kind: shares (fixed options, percentages of the whole), ranked (a top list of names with percentages), times, or
// matrix (a count for each option and column, e.g. likes on Reels).
export const WEEKDAYS = [
  { id: 'mon', label: 'Mon' }, { id: 'tue', label: 'Tue' }, { id: 'wed', label: 'Wed' }, { id: 'thu', label: 'Thu' },
  { id: 'fri', label: 'Fri' }, { id: 'sat', label: 'Sat' }, { id: 'sun', label: 'Sun' },
]
export const RANKED_MAX = 10
export const TIME_ROWS_MAX = 14
// The histogram's bars: three hours each, starting at these hours (12a, 3a, ... 9p).
export const ACTIVITY_BUCKETS = [0, 3, 6, 9, 12, 15, 18, 21]
// Time zones as the apps list them: "GMT+8" is stored as "+08:00".
export const UTC_OFFSETS = ['-12:00', '-11:00', '-10:00', '-09:30', '-09:00', '-08:00', '-07:00', '-06:00', '-05:00', '-04:00', '-03:30', '-03:00', '-02:00', '-01:00',
  '+00:00', '+01:00', '+02:00', '+03:00', '+03:30', '+04:00', '+04:30', '+05:00', '+05:30', '+05:45', '+06:00', '+06:30', '+07:00', '+08:00', '+08:45', '+09:00',
  '+09:30', '+10:00', '+10:30', '+11:00', '+12:00', '+12:45', '+13:00', '+14:00']
/** "+08:00" → "GMT+8", "+05:30" → "GMT+5:30", "+00:00" → "GMT". */
export function offsetLabel(offset) {
  if (!offset) return ''
  if (offset === '+00:00') return 'GMT'
  const [h, m] = offset.slice(1).split(':')
  return `GMT${offset[0]}${Number(h)}${m === '00' ? '' : `:${m}`}`
}
/** "3 AM", "12 PM", "12 AM" (24 = midnight at the end of the day). */
export const clockLabel = (hour) => { const h = hour % 24; return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}` }
/** "12a", "3p": the histogram's labels. */
export const bucketLabel = (hour) => `${hour % 12 === 0 ? 12 : hour % 12}${hour < 12 ? 'a' : 'p'}`
export const INTERACTIONS = [
  { id: 'likes', label: 'Likes' }, { id: 'comments', label: 'Comments' }, { id: 'reposts', label: 'Reposts' },
  { id: 'shares', label: 'Shares' }, { id: 'saves', label: 'Saves' }, { id: 'replies', label: 'Replies', onlyFor: ['stories'] },
]
export const VIEWER_TYPES = [{ id: 'followers', label: 'Followers' }, { id: 'non_followers', label: 'Non-followers' }]
/** The interactions a content type has (replies are only for stories). */
export const columnsFor = (card, row) => card.columns.filter((column) => !column.onlyFor || column.onlyFor.includes(row))
export const RANKED_NAME_MAX = 60
const GENDERS = [{ id: 'women', label: 'Women' }, { id: 'men', label: 'Men' }, { id: 'other', label: 'Other / not specified' }]
const YOUTUBE_AGES = [{ id: '18-24', label: '18–24' }, { id: '25-34', label: '25–34' }, { id: '35-44', label: '35–44' }]
const TIKTOK_AGES = [{ id: '18-24', label: '18–24' }, { id: '25-34', label: '25–34' }, { id: '35-44', label: '35–44' }, { id: '45-54', label: '45–54' }, { id: '55+', label: '55+' }]
// "clock" cards (TikTok's most active times): peak ranges at 15-minute steps over the whole week, and optionally 24
// hourly bars (the raw numbers the app shows): { utcOffset: '+08:00', peaks: [{ from: '15:15', to: '16:00' }], levels: [24 numbers] }.
export const QUARTER_HOURS = Array.from({ length: 97 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`) // 00:00 … 24:00
/** "15:15" → "3:15 PM"; "24:00" → "12:00 AM". */
export function quarterLabel(time) {
  const [h, m] = time.split(':').map(Number)
  const hour = h % 24
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(m).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}
export const BREAKDOWNS = [
  { key: 'activeTimes', api: 'active_times', label: 'When followers are most active', labels: { youtube: 'When your viewers are on YouTube' }, kind: 'times', platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'topCountries', api: 'top_countries', label: 'Top countries', labels: { youtube: 'Geography (countries)' }, kind: 'ranked', places: 'countries', platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'yes' } },
  { key: 'topCities', api: 'top_cities', label: 'Top cities', kind: 'ranked', places: 'cities', platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'topLanguages', api: 'top_languages', label: 'Top languages', kind: 'ranked', platforms: { tiktok: 'legacy', youtube: 'legacy' } },
  { key: 'ageRanges', api: 'age_ranges', label: 'Age ranges', kind: 'shares', options: [
    { id: '13-17', label: '13–17' }, { id: '18-24', label: '18–24' }, { id: '25-34', label: '25–34' }, { id: '35-44', label: '35–44' },
    { id: '45-54', label: '45–54' }, { id: '55-64', label: '55–64' }, { id: '65+', label: '65+' },
  ], optionsByPlatform: { youtube: YOUTUBE_AGES }, platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'yes' } },
  { key: 'gender', api: 'gender', label: 'Gender', kind: 'shares', options: GENDERS, platforms: { instagram: 'yes', tiktok: 'legacy', youtube: 'yes' } },
  { key: 'viewsByContentType', api: 'views_by_content_type', label: 'Views by content type', kind: 'shares', options: [
    { id: 'reels', label: 'Reels' }, { id: 'stories', label: 'Stories' }, { id: 'posts', label: 'Posts' }, { id: 'videos', label: 'Videos' }, { id: 'live', label: 'Live' },
  ], optionsByPlatform: { youtube: [{ id: 'videos', label: 'Videos' }, { id: 'shorts', label: 'Shorts' }, { id: 'live', label: 'Live' }, { id: 'posts', label: 'Posts' }] },
  // Instagram gives views per content type as counts, split into followers and non-followers.
  byPlatform: { instagram: { kind: 'matrix', columns: VIEWER_TYPES } }, platforms: { instagram: 'yes', youtube: 'legacy' } },
  // Counts of each interaction for each content type: { reels: { likes: 1200, comments: 40 }, stories: { replies: 9 } }.
  { key: 'interactionsByContentType', api: 'interactions_by_content_type', label: 'Interactions by content type', kind: 'matrix', options: [
    { id: 'reels', label: 'Reels' }, { id: 'stories', label: 'Stories' }, { id: 'posts', label: 'Posts' }, { id: 'videos', label: 'Videos' }, { id: 'live', label: 'Live' },
  ], columns: INTERACTIONS, platforms: { instagram: 'yes' } },
  // TikTok, laid out like its analytics tabs.
  { key: 'trafficSources', api: 'traffic_sources', label: 'Traffic sources', kind: 'shares', options: [
    { id: 'for_you', label: 'For You' }, { id: 'search', label: 'Search' }, { id: 'profile', label: 'Personal profile' }, { id: 'following', label: 'Following' }, { id: 'sound', label: 'Sound' },
  ], section: TT_OVERVIEW, platforms: { tiktok: 'yes' } },
  { key: 'searchQueries', api: 'search_queries', label: 'Search queries', kind: 'ranked', section: TT_OVERVIEW, platforms: { tiktok: 'yes' } },
  { key: 'viewerGender', api: 'viewer_gender', label: 'Viewer gender', kind: 'shares', options: GENDERS, section: TT_VIEWERS, platforms: { tiktok: 'yes' } },
  { key: 'viewerAge', api: 'viewer_age', label: 'Viewer age', kind: 'shares', options: TIKTOK_AGES, section: TT_VIEWERS, platforms: { tiktok: 'yes' } },
  { key: 'viewerCountries', api: 'viewer_countries', label: 'Viewer locations (countries)', kind: 'ranked', places: 'countries', section: TT_VIEWERS, platforms: { tiktok: 'yes' } },
  { key: 'viewerActiveTimes', api: 'viewer_active_times', label: 'When viewers are most active (last 7 days)', kind: 'clock', section: TT_VIEWERS, platforms: { tiktok: 'yes' } },
  { key: 'followerGender', api: 'follower_gender', label: 'Follower gender', kind: 'shares', options: GENDERS, section: TT_FOLLOWERS, platforms: { tiktok: 'yes' } },
  { key: 'followerAge', api: 'follower_age', label: 'Follower age', kind: 'shares', options: TIKTOK_AGES, section: TT_FOLLOWERS, platforms: { tiktok: 'yes' } },
  { key: 'followerCountries', api: 'follower_countries', label: 'Follower locations (countries)', kind: 'ranked', places: 'countries', section: TT_FOLLOWERS, platforms: { tiktok: 'yes' } },
  { key: 'followerActiveTimes', api: 'follower_active_times', label: 'When followers are most active', kind: 'clock', section: TT_FOLLOWERS, platforms: { tiktok: 'yes' } },
]
export const BREAKDOWN = Object.fromEntries(BREAKDOWNS.map((item) => [item.key, item]))
/** The cards to ask for on a platform (not legacy ones), plus any legacy ones a snapshot being corrected has. */
export const inputBreakdownsFor = (platform, existing = {}) => breakdownsFor(platform).filter((card) => card.availability !== 'legacy' || existing[card.key] !== undefined)
/** The cards an account's platform has (legacy ones too, so saved values are kept), with that platform's label, options and availability. */
export const breakdownsFor = (platform) => BREAKDOWNS.filter((item) => item.platforms[platform])
  .map((item) => ({ ...item, ...item.byPlatform?.[platform], label: item.labels?.[platform] || item.label, options: item.optionsByPlatform?.[platform] || item.options, availability: item.platforms[platform] }))

// A histogram bar: the raw number the app shows (a whole number, 0 or more).
const isBar = (bar) => Number.isInteger(bar) && bar >= 0 && bar <= 1_000_000_000_000
const percentOf = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value * 100) / 100 : null)

/**
 * The place as listed, for a card of real places: a country ("spain" → "Spain") or a city ("Madrid, Spain"; a city
 * name alone works when only one city on the list has it). '' if it isn't one.
 */
export function findPlace(card, typed) {
  if (card.places === 'countries') return findCountry(typed)
  if (card.places !== 'cities') return String(typed ?? '').trim()
  const exact = findCity(typed)
  if (exact) return exact
  const name = String(typed ?? '').trim().toLocaleLowerCase('en')
  const matches = CITIES.filter((city) => city.slice(0, city.lastIndexOf(', ')).toLocaleLowerCase('en') === name)
  return matches.length === 1 ? matches[0] : ''
}

/**
 * Checks one card's value. Returns { value } (null when empty) or { error }. Shares can't add up to more than 100%.
 * strict: false when reading what's already stored, so a place saved before the lists existed is kept as it was.
 */
export function checkBreakdown(card, raw, { strict = true } = {}) {
  if (raw === null || raw === undefined) return { value: null }
  if (card.kind === 'shares') {
    if (typeof raw !== 'object' || Array.isArray(raw)) return { error: `${card.label}: send percentages by option, e.g. { "${card.options[0].id}": 40 }.` }
    const out = {}
    for (const [id, value] of Object.entries(raw)) {
      if (!card.options.some((option) => option.id === id)) return { error: `${card.label}: unknown option “${id}”. Use: ${card.options.map((option) => option.id).join(', ')}.` }
      if (value === null || value === '') continue
      const percent = percentOf(value)
      if (percent === null) return { error: `${card.label}: each value is a percentage from 0 to 100.` }
      out[id] = percent
    }
    const total = Object.values(out).reduce((sum, value) => sum + value, 0)
    if (total > 100.5) return { error: `${card.label} adds up to ${Math.round(total * 10) / 10}%, more than 100%.` }
    return { value: Object.keys(out).length ? out : null }
  }
  if (card.kind === 'matrix') {
    if (typeof raw !== 'object' || Array.isArray(raw)) return { error: `${card.label}: send counts by content type, e.g. { "reels": { "likes": 1200 } }.` }
    const out = {}
    for (const [row, cells] of Object.entries(raw)) {
      const option = card.options.find((item) => item.id === row)
      if (!option) return { error: `${card.label}: unknown content type “${row}”. Use: ${card.options.map((item) => item.id).join(', ')}.` }
      if (cells === null) continue
      if (typeof cells !== 'object' || Array.isArray(cells)) return { error: `${card.label}: ${option.label} needs counts like { "likes": 1200 }.` }
      for (const [column, value] of Object.entries(cells)) {
        const col = card.columns.find((item) => item.id === column)
        if (!col) return { error: `${card.label}: unknown column “${column}”. Use: ${card.columns.map((item) => item.id).join(', ')}.` }
        if (!columnsFor(card, row).includes(col)) return { error: `${card.label}: ${col.label.toLowerCase()} are only for ${col.onlyFor.join(', ')}.` }
        if (value === null || value === '') continue
        if (!Number.isInteger(value) || value < 0 || value > 1_000_000_000_000) return { error: `${card.label}: ${option.label} ${col.label.toLowerCase()} must be a whole number.` }
        out[row] = { ...(out[row] || {}), [column]: value }
      }
    }
    return { value: Object.keys(out).length ? out : null }
  }
  if (card.kind === 'clock') {
    if (typeof raw !== 'object' || Array.isArray(raw)) return { error: `${card.label}: send { "utc_offset": "+08:00", "peaks": [{ "from": "15:15", "to": "16:00" }] }.` }
    const utcOffset = raw.utcOffset ?? raw.utc_offset ?? ''
    if (utcOffset && !UTC_OFFSETS.includes(utcOffset)) return { error: `${card.label}: the time zone must be one the apps list, like +08:00 (GMT+8).` }
    const peaks = []
    for (const item of Array.isArray(raw.peaks) ? raw.peaks : []) {
      if (!item || typeof item !== 'object') return { error: `${card.label}: each peak is { "from": "15:15", "to": "16:00" }.` }
      if (!item.from && !item.to) continue
      if (!QUARTER_HOURS.slice(0, 96).includes(item.from) || !QUARTER_HOURS.slice(1).includes(item.to)) return { error: `${card.label}: times are on the quarter hour, like 15:15 (24:00 is midnight at the end of the day).` }
      if (item.to <= item.from) return { error: `${card.label}: ${quarterLabel(item.to)} is before ${quarterLabel(item.from)}.` }
      peaks.push({ from: item.from, to: item.to })
    }
    peaks.sort((a, b) => a.from.localeCompare(b.from))
    for (let i = 1; i < peaks.length; i += 1) if (peaks[i].from < peaks[i - 1].to) return { error: `${card.label}: two peaks overlap (${quarterLabel(peaks[i].from)}).` }
    if (peaks.length > TIME_ROWS_MAX) return { error: `${card.label}: at most ${TIME_ROWS_MAX} peaks.` }
    let levels = null
    if (raw.levels !== undefined && raw.levels !== null) {
      if (!Array.isArray(raw.levels) || raw.levels.length !== 24) return { error: `${card.label}: the histogram has 24 hourly bars.` }
      if (raw.levels.some((bar) => bar !== null && !isBar(bar))) return { error: `${card.label}: each bar is a whole number of 0 or more, as the app shows it.` }
      if (raw.levels.some((bar) => bar !== null)) levels = raw.levels.map((bar) => (bar === null ? null : Math.round(bar)))
    }
    return { value: peaks.length || levels ? { ...(utcOffset && { utcOffset }), peaks, ...(levels && { levels }) } : null }
  }
  if (card.kind === 'ranked') {
    if (!Array.isArray(raw)) return { error: `${card.label}: send a list like [{ "name": "Singapore", "percent": 22 }].` }
    const out = []
    for (const item of raw) {
      let name = typeof item?.name === 'string' ? item.name.trim() : ''
      if (!name && (item?.percent === null || item?.percent === undefined || item?.percent === '')) continue
      if (!name) return { error: `${card.label}: every entry needs a name.` }
      if (card.places) {
        const place = findPlace(card, name)
        if (!place && strict) return { error: `${card.label}: “${name}” isn’t a ${card.places === 'countries' ? 'country' : 'city'} on the list. Pick one from the list${card.places === 'cities' ? ' (City, Country)' : ''}.` }
        if (place) name = place
      }
      if (name.length > RANKED_NAME_MAX) return { error: `${card.label}: names can be at most ${RANKED_NAME_MAX} characters.` }
      const percent = item.percent === null || item.percent === undefined || item.percent === '' ? null : percentOf(item.percent)
      if (item.percent !== null && item.percent !== undefined && item.percent !== '' && percent === null) return { error: `${card.label}: each percent is from 0 to 100.` }
      if (out.some((other) => other.name.toLowerCase() === name.toLowerCase())) return { error: `${card.label}: “${name}” is listed twice.` }
      out.push({ name, percent })
    }
    if (out.length > RANKED_MAX) return { error: `${card.label}: at most ${RANKED_MAX} entries.` }
    const total = out.reduce((sum, item) => sum + (item.percent || 0), 0)
    if (total > 100.5) return { error: `${card.label} adds up to ${Math.round(total * 10) / 10}%, more than 100%.` }
    return { value: out.length ? out : null }
  }
  // times: { utcOffset, peaks: [{ days, from, to }], levels: { day: [8 bars] } }. Earlier shapes ({ days, hours }, or a
  // list of them) still read: each hour becomes a one-hour range, with no time zone recorded.
  let value = raw
  if (Array.isArray(raw) || (raw && typeof raw === 'object' && ('hours' in raw || 'days' in raw) && !('peaks' in raw))) {
    const rows = Array.isArray(raw) ? raw : [raw]
    value = { utcOffset: '', peaks: rows.flatMap((row) => (Array.isArray(row?.hours) ? row.hours : []).map((hour) => ({ days: row.days, from: hour, to: hour + 1 }))) }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: `${card.label}: send { "utc_offset": "+08:00", "peaks": [{ "days": ["tue"], "from": 3, "to": 6 }] }.` }
  const utcOffset = value.utcOffset ?? value.utc_offset ?? ''
  if (utcOffset && !UTC_OFFSETS.includes(utcOffset)) return { error: `${card.label}: the time zone must be one the apps list, like +08:00 (GMT+8).` }
  const peaks = []
  for (const item of Array.isArray(value.peaks) ? value.peaks : []) {
    if (!item || typeof item !== 'object') return { error: `${card.label}: each row is { "days": [...], "from": 3, "to": 6 }.` }
    const days = Array.isArray(item.days) ? item.days : []
    const blank = !days.length && (item.from === null || item.from === undefined || item.from === '') && (item.to === null || item.to === undefined || item.to === '')
    if (blank) continue
    if (days.some((day) => !WEEKDAYS.some((w) => w.id === day))) return { error: `${card.label}: days are ${WEEKDAYS.map((w) => w.id).join(', ')}.` }
    if (!days.length) return { error: `${card.label}: pick the days for each time range.` }
    if (!Number.isInteger(item.from) || !Number.isInteger(item.to) || item.from < 0 || item.from > 23 || item.to < 1 || item.to > 24) return { error: `${card.label}: pick a start and end time for ${days.map((d) => WEEKDAYS.find((w) => w.id === d).label).join(', ')}.` }
    if (item.to <= item.from) return { error: `${card.label}: ${clockLabel(item.to)} is before ${clockLabel(item.from)}. Times run from 12 AM to 12 AM (midnight at the end of the day).` }
    peaks.push({ days: WEEKDAYS.map((w) => w.id).filter((id) => days.includes(id)), from: item.from, to: item.to })
  }
  for (const [i, a] of peaks.entries()) {
    for (const b of peaks.slice(i + 1)) {
      const day = a.days.find((d) => b.days.includes(d))
      if (day && a.from < b.to && b.from < a.to) return { error: `${card.label}: two ranges overlap on ${WEEKDAYS.find((w) => w.id === day).label}. Make each day’s times separate.` }
    }
  }
  if (peaks.length > TIME_ROWS_MAX) return { error: `${card.label}: at most ${TIME_ROWS_MAX} rows.` }
  peaks.sort((a, b) => WEEKDAYS.findIndex((w) => w.id === a.days[0]) - WEEKDAYS.findIndex((w) => w.id === b.days[0]) || a.from - b.from)
  const levels = {}
  if (value.levels !== undefined && value.levels !== null) {
    if (typeof value.levels !== 'object' || Array.isArray(value.levels)) return { error: `${card.label}: levels are by day, e.g. { "sun": [80, 81, 82, 77, 50, 22, 23, 64] }.` }
    for (const [day, bars] of Object.entries(value.levels)) {
      if (!WEEKDAYS.some((w) => w.id === day)) return { error: `${card.label}: days are ${WEEKDAYS.map((w) => w.id).join(', ')}.` }
      if (bars === null) continue
      if (!Array.isArray(bars) || bars.length !== ACTIVITY_BUCKETS.length) return { error: `${card.label}: each day has ${ACTIVITY_BUCKETS.length} bars (12a to 9p).` }
      if (bars.some((bar) => bar !== null && !isBar(bar))) return { error: `${card.label}: each bar is a whole number of 0 or more, as the app shows it.` }
      if (bars.some((bar) => bar !== null)) levels[day] = bars.map((bar) => (bar === null ? null : Math.round(bar)))
    }
  }
  const out = { ...(utcOffset && { utcOffset }), peaks, ...(Object.keys(levels).length && { levels: Object.fromEntries(WEEKDAYS.filter((w) => levels[w.id]).map((w) => [w.id, levels[w.id]])) }) }
  return { value: peaks.length || out.levels ? out : null }
}

/** The recorded cards, cleaned, keeping only the platform's ones. */
export function cleanBreakdowns(raw, platform) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const card of breakdownsFor(platform)) {
    const result = checkBreakdown(card, raw[card.key], { strict: false })
    if (!result.error && result.value !== null) out[card.key] = result.value
  }
  return out
}
/** "18:00" for an hour. */
export const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`

// Reporting periods the apps offer, for the form. Custom: pick both dates.
export const PERIOD_PRESETS = [7, 14, 28, 30, 60, 90]
export const ACCOUNT_SNAPSHOTS_MAX = 2000
export const ACCOUNT_NOTES_MAX = 2000
const SOURCE_IDS = ACCOUNT_SOURCES.map((item) => item.id)

/** The metrics to ask for on a platform (not legacy ones), plus any legacy ones a snapshot being corrected has. */
export const inputMetricsFor = (platform, existing = {}) => metricsFor(platform).filter((metric) => metric.availability !== 'legacy' || existing[metric.key] !== undefined)

/** The metrics an account's platform has (legacy ones included, so saved values are kept), with labels and availability. */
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
    const result = checkAccountMetric(metric, raw[metric.key])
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
      breakdowns: cleanBreakdowns(item.breakdowns, platform),
      notes: text(item.notes, ACCOUNT_NOTES_MAX),
    })
  }
  return list.sort(byCapture)
}
const byCapture = (a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.createdAt.localeCompare(b.createdAt)

/** An account's snapshots, latest capture first. */
export const accountSnapshotsOf = (account) => [...(account.snapshots || [])].reverse()

const samePeriodAndValues = (a, b) => a.periodStart === b.periodStart && a.periodEnd === b.periodEnd && JSON.stringify(a.metrics) === JSON.stringify(b.metrics) && JSON.stringify(a.breakdowns || {}) === JSON.stringify(b.breakdowns || {}) && a.notes === b.notes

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
  const cards = new Set(breakdownsFor(account.platform).map((card) => card.key))
  for (const key of Object.keys(snapshot.breakdowns || {})) if (!cards.has(key)) add(`breakdowns.${BREAKDOWN[key]?.api || key}`, 'not_available', `${BREAKDOWN[key]?.label || key} isn’t shown for ${account.platform} accounts.`)
  if (!Object.keys(snapshot.metrics || {}).length && !Object.keys(snapshot.breakdowns || {}).length && !snapshot.notes) add('metrics', 'empty', 'Record at least one number, card or note.')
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
