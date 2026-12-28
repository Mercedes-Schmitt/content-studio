// Builds docs/api/openapi.json from the API's own field definitions (server/api/fields.mjs, which take their allowed
// values and limits from shared/plannerFields.mjs), so the documentation can't drift from what the API accepts.
//   npm run api:docs          writes the file
//   npm run api:docs -- --check  fails if the committed file is out of date (run by the tests)
import { readFileSync, writeFileSync } from 'node:fs'
import { ARTICLE_STATUSES } from '../server/api/articles.mjs'
import { ACCOUNT_STATUSES } from '../server/api/accounts.mjs'
import { ACCOUNT_PLATFORMS, DISPLAY_NAME_MAX, HANDLE_MAX, PROFILE_URL_MAX } from '../shared/accounts.mjs'
import { ACCOUNT_METRICS, ACCOUNT_NOTES_MAX, ACCOUNT_SOURCES, ACTIVITY_BUCKETS, BREAKDOWNS, INTERACTIONS, RANKED_MAX, RANKED_NAME_MAX, UTC_OFFSETS, WEEKDAYS } from '../shared/accountAnalytics.mjs'
import { IDEA_FIELDS, GROUPS, PROTECTED_FIELDS, SUMMARY_FIELDS } from '../server/api/fields.mjs'
import { IDEA_PUBLICATION_STATUSES, PUBLICATION_STATUSES, REEL_DISTRIBUTIONS, URL_MAX } from '../shared/publishing.mjs'
import { PLATFORMS } from '../shared/plannerFields.mjs'
import { METRICS, NOTES_MAX, RATES, SCOPES, SOURCES } from '../shared/analytics.mjs'
import { BATCH_MAX } from '../server/api/analytics.mjs'
import { MOVES_MAX } from '../server/api/backlog.mjs'
const PLATFORM_IDS = PLATFORMS.map((p) => p.id)
const PUBLICATION_STATUS_IDS = PUBLICATION_STATUSES.map((s) => s.id)
import { LIST_PARAMS, MAX_BATCH, MAX_PAGE_SIZE, PAGE_SIZE } from '../server/api/ideas.mjs'
import { PREVIEW_MINUTES } from '../server/api/preview.mjs'
import { MAX_BODY } from '../server/api/handler.mjs'

const OUT = new URL('../docs/api/openapi.json', import.meta.url)
const ref = (name) => ({ $ref: `#/components/schemas/${name}` })
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'], ...(schema.enum && { enum: [...schema.enum, null] }) })
const json = (schema, description = '') => ({ description, content: { 'application/json': { schema } } })

const SHOT = { type: 'object', additionalProperties: false, required: ['text'], properties: { id: { type: 'string', maxLength: 64 }, text: { type: 'string', maxLength: 300 }, done: { type: 'boolean' } } }

// The value schema for one field, as it is accepted on input.
function valueSchema(field) {
  switch (field.type) {
    case 'string': return { type: 'string', maxLength: field.max }
    case 'enum': return { type: 'string', enum: field.values }
    case 'enums': return { type: 'array', items: { type: 'string', enum: field.values }, uniqueItems: true }
    case 'date': return { type: 'string', format: 'date' }
    case 'number': return { type: 'number', minimum: field.min, maximum: field.max, description: field.name === 'production_hours' ? 'Hours spent making it (filming, editing and writing together), to weigh effort against results. null clears it.' : undefined }
    case 'series': return { type: 'string', description: 'A series id from GET /api/v1/content-metadata.' }
    case 'strings': return { type: 'array', items: { type: 'string', maxLength: field.max }, maxItems: field.maxItems }
    case 'shots': return { type: 'array', maxItems: field.maxItems, items: { oneOf: [{ type: 'string', maxLength: field.max }, { ...SHOT, properties: { ...SHOT.properties, text: { type: 'string', maxLength: field.max } } }] } }
    case 'publications': return { type: 'array', items: PUBLICATION_INPUT }
    default: throw new Error(field.type)
  }
}
// Publication details for one platform: as sent (only what changes) and as returned.
const PUBLICATION_INPUT = {
  type: 'object', additionalProperties: false, required: ['platform'],
  properties: {
    platform: { type: 'string', enum: PLATFORM_IDS, description: 'Must be one of the idea’s platforms (after this request).' },
    status: { type: 'string', enum: PUBLICATION_STATUS_IDS, description: 'posted with no published_date (and none recorded) uses today.' },
    published_date: { type: ['string', 'null'], format: 'date', description: 'When it actually went out on this platform. Not after today. null clears it.' },
    published_time: { type: ['string', 'null'], pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'The time of day it went out (24-hour, studio time), e.g. 18:30. Makes post ages exact to the hour. null clears it.' },
    url: { type: ['string', 'null'], maxLength: URL_MAX, description: 'Link to the post (https://...). null clears it.' },
    distribution: { type: ['string', 'null'], enum: [...REEL_DISTRIBUTIONS.map((d) => d.id), null], description: 'ig-reel only: regular, trial-only (shown to non-followers only) or trial-shared (a trial reel later shared to everyone). null clears it.' },
    account_id: { type: ['string', 'null'], description: 'The social media account it goes out on (an id from GET /api/v1/accounts), on the right platform: an Instagram account for ig-reel and ig-post, TikTok for tiktok, YouTube for yt-short and yt-long. Not for blog. Archived accounts can’t be picked. null unlinks it.' },
  },
}
const PUBLICATION_OUTPUT = {
  type: 'object', additionalProperties: false, required: ['platform', 'status', 'published_date', 'published_time', 'url', 'date_verified'],
  properties: {
    platform: { type: 'string', enum: PLATFORM_IDS },
    status: { type: 'string', enum: PUBLICATION_STATUS_IDS },
    published_date: { type: ['string', 'null'], format: 'date', description: 'Only while status is posted.' },
    published_time: { type: ['string', 'null'], description: 'The time of day it went out (studio time, HH:MM), when known.' },
    url: { type: ['string', 'null'] },
    distribution: { type: ['string', 'null'], enum: [...REEL_DISTRIBUTIONS.map((d) => d.id), null], description: 'ig-reel only: how the reel was distributed.' },
    account_id: { type: ['string', 'null'], description: 'Not for blog: the account it goes out on, or null if not linked yet.' },
    account_handle: { type: ['string', 'null'], description: 'That account’s handle (without @), for showing. Use account_id to refer to it: handles can change.' },
    date_verified: { type: ['boolean', 'null'], description: 'false: carried over from the target post date when per-platform publishing was introduced, not confirmed yet. null when there is no date.' },
    analytics_snapshots: { type: 'integer', description: 'How many performance snapshots this platform has (in full ideas). See GET /api/v1/content-ideas/{id}/analytics.' },
  },
}

// ---- Analytics ----
const metricSchema = (metric, nullable) => ({
  type: nullable ? [metric.unit === 'count' ? 'integer' : 'number', 'null'] : (metric.unit === 'count' ? 'integer' : 'number'),
  minimum: 0,
  ...(metric.unit === 'percent' && { maximum: 100 }),
  ...(metric.max && { maximum: metric.max }),
  description: `${metric.label}${metric.unit === 'seconds' ? ' (seconds)' : metric.unit === 'percent' ? ' (percent, 0-100)' : ' (whole number)'}.`,
})
const METRICS_INPUT = { type: 'object', additionalProperties: false, description: 'Only the metrics you have. Leave a metric out (or null) when it is unknown: it is never treated as zero.', properties: Object.fromEntries(METRICS.map((metric) => [metric.api, metricSchema(metric, true)])) }
const METRICS_OUTPUT = { type: 'object', additionalProperties: false, required: METRICS.map((metric) => metric.api), description: 'Every metric; null = not recorded.', properties: Object.fromEntries(METRICS.map((metric) => [metric.api, metricSchema(metric, true)])) }
const CAPTURED_AT = { type: 'string', description: 'When the numbers were read (for a screenshot, when it was taken). Studio time as YYYY-MM-DDTHH:MM (see timezone), or a timestamp with Z or an offset (converted to studio time). Not before the published date, not in the future.', examples: ['2026-12-20T14:30', '2026-12-20T06:30:00Z'] }
const SCOPE_INPUT = { type: ['string', 'null'], enum: [...SCOPES.map((scope) => scope.id), null], description: 'Instagram (ig-reel, ig-post) only: instagram if the numbers are Instagram\'s alone, facebook-instagram if they combine Facebook and Instagram. Refused for other platforms.' }
const SOURCE = { type: 'string', enum: SOURCES.map((source) => source.id), description: 'Where the numbers came from: manual (typed in) or screenshot.' }
const ANALYTICS_CONTROL = { mode: CONTROL_MODE(), preview_token: { type: 'string', description: 'From the preview. Required to commit.' }, user_approved: { type: 'boolean', const: true, description: 'Required to commit. Send it only after the person approved the preview.' } }
function CONTROL_MODE() { return { type: 'string', enum: ['preview', 'commit'], default: 'preview', description: 'preview (default) changes nothing; commit applies a previewed, approved request.' } }
const SNAPSHOT_OUTPUT = {
  type: 'object', additionalProperties: false, required: ['id', 'platform', 'captured_at', 'post_age_days', 'post_age_hours', 'post_age', 'source', 'scope', 'metrics', 'calculated', 'notes', 'created_at', 'updated_at'],
  properties: {
    id: { type: ['string', 'null'], description: 'null in a preview.' },
    platform: { type: 'string', enum: PLATFORM_IDS },
    captured_at: { type: 'string', description: 'Studio time, YYYY-MM-DDTHH:MM.' },
    post_age_days: { type: ['integer', 'null'], description: 'Days from the published date to the capture date (0 = the day it was published).' },
    post_age_hours: { type: ['integer', 'null'], description: 'Whole hours from publication to capture, when the publication time is known (otherwise null).' },
    post_age: { type: 'string', description: 'The post\'s age in words: hours in the first two days when the time is known, otherwise days.' },
    source: SOURCE,
    scope: { type: ['string', 'null'], enum: [...SCOPES.map((scope) => scope.id), null], description: 'Instagram only: whether the numbers are Instagram\'s alone or Facebook and Instagram combined. Never compare snapshots with different scopes. null for other platforms, or not recorded.' },
    metrics: METRICS_OUTPUT,
    calculated: {
      type: 'object', additionalProperties: false, required: RATES.map((rate) => rate.id),
      description: 'Worked out from this snapshot only. value is null (with unavailable_reason) when a number is missing or the denominator is zero. unit says what value is: percent, or per_1000_views. value_percent repeats value for percentages (null otherwise).',
      properties: Object.fromEntries(RATES.map((rate) => [rate.id, {
        type: 'object', additionalProperties: false, required: ['value', 'unit', 'value_percent', 'formula', 'denominator'], description: `${rate.label}: ${rate.formula}.`,
        properties: { value: { type: ['number', 'null'] }, unit: { type: 'string', enum: ['percent', 'per_1000_views'] }, value_percent: { type: ['number', 'null'] }, formula: { type: 'string' }, denominator: { type: 'string', description: 'The metric divided by.' }, unavailable_reason: { type: 'string' } },
      }])),
    },
    notes: { type: ['string', 'null'] },
    created_at: { type: ['string', 'null'], format: 'date-time', description: 'When the record was entered (not when the numbers were read).' },
    updated_at: { type: ['string', 'null'], format: 'date-time', description: 'When it was last corrected.' },
  },
}
const IDEA_PUBLICATION_STATUS = { type: 'string', enum: IDEA_PUBLICATION_STATUSES.map((status) => status.id), description: 'Worked out from the platforms: posted on every platform, partially-posted on some, scheduled (none posted, one scheduled) or not-posted.' }
// What a field holds when that isn't obvious from its name.
const FIELD_NOTES = {
  publications: 'Where the idea has been published, one entry per platform it is for. Updates change only the platforms and fields sent (a platform not listed is left alone). Adding a platform never changes the others.',
  phase: 'Creative phase. "posted" follows the platforms: it is set when every platform is posted. Setting it marks every platform posted (today unless a date is recorded); moving away from it marks them scheduled.',
  platforms: 'Every platform the idea is for: none, one or several (each once). "blog" is an article on the blog. The idea still has one phase, post date, caption, script and shot list.',
  caption: 'The post caption. On an idea only for the blog (platforms ["blog"]), the article draft (the website labels it "Article draft").',
  script: 'The script or voice over. On an idea only for the blog, the article outline (the website labels it "Article outline").',
}
// The single "platform" from before ideas could have several, still accepted from older apps.
const OLD_PLATFORM = (update) => ({
  type: update ? 'string' : ['string', 'null'], enum: [...IDEA_FIELDS.find((f) => f.name === 'platforms').values, ...(update ? [] : [null])], deprecated: true,
  description: update ? 'Deprecated: use platforms or append.platforms. Adds this platform (never removes one). Not allowed with platforms.' : 'Deprecated: use platforms. The same as "platforms": ["this id"]. Not allowed with platforms.',
})
const inputProperties = (clearing) => Object.fromEntries(IDEA_FIELDS.map((field) => {
  const schema = valueSchema(field)
  const description = [
    FIELD_NOTES[field.name],
    field.creative && 'Creative content.',
    field.append && 'Can also be added to with "append".',
    clearing && field.clearable !== false && 'null clears it.',
  ].filter(Boolean).join(' ')
  return [field.name, { ...(clearing && field.clearable !== false ? { oneOf: [schema, { type: 'null' }] } : schema), ...(description && { description }) }]
}))

// What a full idea returns for each field (empty text comes back as null).
function outputSchema(field) {
  if (field.name === 'series_id') return nullable({ type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: ['string', 'null'] } } })
  if (field.type === 'shots') return { type: 'array', items: { ...SHOT, required: ['id', 'text', 'done'] } }
  if (field.type === 'publications') return { type: 'array', items: PUBLICATION_OUTPUT }
  const schema = valueSchema(field)
  return schema.type === 'array' ? schema : nullable(schema)
}
const groupSchema = (group) => {
  const properties = {}
  for (const field of IDEA_FIELDS.filter((item) => item.group === group)) {
    properties[field.name === 'series_id' ? 'series' : field.name] = outputSchema(field)
    if (field.name === 'publications') {
      properties.publication_status = IDEA_PUBLICATION_STATUS
      properties.blog_article = nullable({
        type: 'object', additionalProperties: false, required: ['slug', 'url'],
        description: 'The blog article this idea is linked to, set on the website (Blog Articles page). Read-only. url is where it is, or will be once published.',
        properties: { slug: { type: 'string', description: 'The article\'s file name in the site, e.g. how-i-save-hundreds-on-accommodation.' }, url: { type: 'string', format: 'uri' } },
      })
    }
    if (field.name === 'shot_list') properties.shot_list_progress = { type: 'object', additionalProperties: false, required: ['done', 'total'], properties: { done: { type: 'integer' }, total: { type: 'integer' } } }
  }
  return { type: 'object', additionalProperties: false, properties }
}

const summaryProperties = () => {
  const byName = Object.fromEntries(IDEA_FIELDS.map((field) => [field.name, field]))
  const out = { id: { type: 'string' }, ref: { type: ['string', 'null'], description: 'Permanent human-readable reference, e.g. IDEA-012.' } }
  for (const name of SUMMARY_FIELDS) {
    if (byName[name]) out[name] = valueSchema(byName[name])
    else if (name === 'created_at' || name === 'updated_at') out[name] = { type: 'string', format: 'date-time' }
    else if (name === 'version') out[name] = { type: ['integer', 'null'] }
    else if (name === 'publication_status') out[name] = IDEA_PUBLICATION_STATUS
    else if (name === 'rank') out[name] = { type: ['integer', 'null'], description: 'Position in your active backlog (1 = top), as shown on the website. Null for an idea posted on all its platforms: posted ideas aren\'t ranked. Changes when ideas are re-ranked (POST /api/v1/backlog/rank); use ref to refer to an idea permanently.' }
    else out[name] = { type: 'boolean' }
  }
  return out
}

const CONTROL = {
  mode: { type: 'string', enum: ['preview', 'commit'], default: 'preview', description: 'preview (default) changes nothing; commit applies a previewed, approved request.' },
  preview_token: { type: 'string', description: 'From the preview. Required to commit.' },
  user_approved: { type: 'boolean', const: true, description: 'Required to commit. Send it only after the person approved the preview.' },
  exclude: { type: 'array', items: { type: 'string' }, description: 'change_id values from the preview to leave out when committing.' },
}
const idempotencyHeader = (required) => ({ name: 'Idempotency-Key', in: 'header', required: false, description: required ? 'Required when committing. Retrying with the same key and body returns the first result instead of creating again; the same key with a different body is a 409.' : 'Optional when committing: a retry with the same key returns the first result.', schema: { type: 'string', maxLength: 200 } })
const ACCOUNT_PLATFORM_IDS_LIST = ACCOUNT_PLATFORMS.map((item) => item.id)
function breakdownSchema(card) {
  const where = `Platforms: ${platformsOfMetric(card)}.`
  if (card.byPlatform?.instagram?.kind === 'matrix') {
    // Instagram: counts by followers and non-followers; other platforms: percentages.
    const ids = [...new Set([...card.options, ...Object.values(card.optionsByPlatform || {}).flat()].map((option) => option.id))]
    const counts = { type: 'object', additionalProperties: false, properties: Object.fromEntries(card.byPlatform.instagram.columns.map((column) => [column.id, { type: ['integer', 'null'], minimum: 0 }])) }
    return { type: ['object', 'null'], description: `${card.label}. Instagram: view counts per content type split into followers and non_followers, e.g. { "reels": { "followers": 1200, "non_followers": 8400 } }. YouTube: percent of views per content type. ${where}`, additionalProperties: false, properties: Object.fromEntries(ids.map((id) => [id, { anyOf: [{ type: 'number', minimum: 0, maximum: 100 }, counts, { type: 'null' }] }])) }
  }
  if (card.kind === 'shares') {
    const ids = [...new Set([...card.options, ...Object.values(card.optionsByPlatform || {}).flat()].map((option) => option.id))]
    return { type: ['object', 'null'], description: `${card.label}: percent per option. ${where}`, additionalProperties: false, properties: Object.fromEntries(ids.map((id) => [id, { type: ['number', 'null'], minimum: 0, maximum: 100 }])) }
  }
  if (card.kind === 'matrix') {
    const cells = { type: ['object', 'null'], additionalProperties: false, properties: Object.fromEntries(INTERACTIONS.map((column) => [column.id, { type: ['integer', 'null'], minimum: 0 }])) }
    return { type: ['object', 'null'], description: `${card.label}: a count of each interaction for each content type, e.g. { "reels": { "likes": 1200, "comments": 40 } }. ${where}`, additionalProperties: false, properties: Object.fromEntries(card.options.map((option) => [option.id, cells])) }
  }
  if (card.kind === 'clock') {
    const quarter = { type: 'string', pattern: '^([01]\\d|2[0-3]):(00|15|30|45)$|^24:00$' }
    return {
      type: ['object', 'null'], additionalProperties: false, description: `${card.label}: TikTok's chart for the whole last 7 days. The time zone the app lists, the peak times to the quarter hour (to "24:00" = midnight), and optionally 24 hourly bars (the numbers the app shows). ${where}`,
      properties: {
        utc_offset: { type: ['string', 'null'], enum: [...UTC_OFFSETS, null] },
        peaks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: quarter, to: quarter } } },
        levels: { type: ['array', 'null'], minItems: 24, maxItems: 24, items: { type: ['integer', 'null'], minimum: 0 } },
      },
    }
  }
  if (card.kind === 'ranked') {
    return { type: ['array', 'null'], maxItems: RANKED_MAX, description: `${card.label}, most first. ${where}`, items: { type: 'object', additionalProperties: false, required: ['name', 'percent'], properties: { name: { type: 'string', maxLength: RANKED_NAME_MAX }, percent: { type: ['number', 'null'], minimum: 0, maximum: 100 } } } }
  }
  const day = { type: 'string', enum: WEEKDAYS.map((item) => item.id) }
  return {
    type: ['object', 'null'], additionalProperties: false, description: `${card.label}, as Instagram shows it: the time zone the app lists, the most active day and time ranges, and optionally each day's histogram. ${where}`,
    properties: {
      utc_offset: { type: ['string', 'null'], enum: [...UTC_OFFSETS, null], description: 'The time zone the app says the times are in: "+08:00" for GMT+8.' },
      peaks: { type: 'array', description: 'Most active times: days with a range, from (0-23) up to to (1-24; 24 = midnight). Ranges can’t overlap on the same day.', items: { type: 'object', additionalProperties: false, required: ['days', 'from', 'to'], properties: { days: { type: 'array', minItems: 1, items: day }, from: { type: 'integer', minimum: 0, maximum: 23 }, to: { type: 'integer', minimum: 1, maximum: 24 } } } },
      levels: { type: ['object', 'null'], description: `Optional histogram: for each day, ${ACTIVITY_BUCKETS.length} bars (12a, 3a, 6a, 9a, 12p, 3p, 6p, 9p), each the number the app shows (a whole number, 0 or more) or null.`, additionalProperties: false, properties: Object.fromEntries(WEEKDAYS.map((item) => [item.id, { type: ['array', 'null'], minItems: ACTIVITY_BUCKETS.length, maxItems: ACTIVITY_BUCKETS.length, items: { type: ['integer', 'null'], minimum: 0 } }])) },
    },
  }
}
const platformsOfMetric = (metric) => Object.entries(metric.platforms).filter(([, how]) => how !== 'legacy').map(([id, how]) => (how === 'yes' ? id : `${id} (if shown)`)).join(', ')
const ACCOUNT_SNAPSHOT_INPUT = {
  captured_at: { type: 'string', description: 'When the numbers were read (for a screenshot, when it was taken): studio time like 2026-12-28T09:30, or a timestamp with Z or an offset. Not in the future.' },
  period_start: { type: ['string', 'null'], format: 'date', description: 'First day of the reporting period, e.g. the app’s “Last 7 days”. Needed (with period_end) for any metric other than followers.' },
  period_end: { type: ['string', 'null'], format: 'date', description: 'Last day of the period; not after the capture date.' },
  source: { type: 'string', enum: ACCOUNT_SOURCES.map((item) => item.id) },
  metrics: {
    type: 'object', additionalProperties: false, description: 'Only metrics the account’s platform has (see available_metrics). Leave out or send null for not recorded; never send 0 for unknown.',
    properties: Object.fromEntries(ACCOUNT_METRICS.map((metric) => [metric.api, {
      type: [['count', 'signed'].includes(metric.unit) ? 'integer' : 'number', 'null'], ...(metric.unit !== 'signed' && { minimum: 0 }),
      description: `${metric.label}${metric.pointInTime ? ' (total as of captured_at)' : ''}${metric.unit === 'seconds' ? ', in seconds' : ''}${metric.unit === 'signed' ? ' (can be below zero)' : ''}${metric.unit === 'usd' ? ', in US dollars' : ''}. Platforms: ${platformsOfMetric(metric)}.`,
    }])),
  },
  breakdowns: {
    type: 'object', additionalProperties: false, description: 'Audience and content splits the platform shows (see available_breakdowns). Percentages are of the whole and can’t add up to more than 100. null clears one (on a correction).',
    properties: Object.fromEntries(BREAKDOWNS.map((card) => [card.api, breakdownSchema(card)])),
  },
  notes: { type: ['string', 'null'], maxLength: ACCOUNT_NOTES_MAX },
}
const errors = (...codes) => Object.fromEntries(codes.map((code) => [code, { $ref: `#/components/responses/E${code}` }]))

const LIST_PARAM_DOCS = {
  q: 'Case-insensitive search across reference, title, destination, series name, inspiration, caption, notes and hooks. Every word must match.',
  ref: 'Exact reference, e.g. IDEA-012 (any case).',
  destination: 'Exact destination, ignoring case.',
  series_id: 'A series id, or "none" for ideas without a series.',
  account_id: 'An account id (GET /api/v1/accounts): ideas with at least one publication linked to that account.',
  platform: 'Comma-separated platform ids, or "none" (no platforms). An idea matches if it is for any of them, and is listed once however many it has.',
  phase: 'Comma-separated phase ids.',
  priority: 'Comma-separated priority ids.',
  content_type: 'Ideas with any of these comma-separated content types.',
  content_pillar: 'Comma-separated content pillar ids.',
  footage_status: 'Comma-separated footage status ids.',
  estimated_effort: 'Comma-separated effort ids.',
  post_date_from: 'Target post date on or after (YYYY-MM-DD).',
  post_date_to: 'Target post date on or before (YYYY-MM-DD).',
  created_from: 'Created on or after (date or timestamp).',
  created_to: 'Created on or before.',
  updated_from: 'Updated on or after (use for incremental sync).',
  updated_since: 'Same as updated_from.',
  updated_to: 'Updated on or before.',
  publication_status: 'Comma-separated: not-posted, scheduled, partially-posted, posted (worked out from each platform).',
  scheduled: 'true: nothing left to do (phase "scheduled" or "posted"); false: still being worked on. Use phase=scheduled or phase=posted for just one.',
  sort: 'rank (your backlog order, 1 first), created, updated (default), post_date or priority.',
  order: 'asc or desc (default desc; asc for rank, priority and post_date).',
  limit: `Page size, 1-${MAX_PAGE_SIZE} (default ${PAGE_SIZE}).`,
  cursor: 'next_cursor from the previous page (only valid with the same filters and sort).',
  include_total: 'true to also return the number of matching ideas.',
  fields: `Comma-separated subset of: ${SUMMARY_FIELDS.join(', ')}. id and ref are always returned.`,
}

export function buildSpec() {
  const missing = LIST_PARAMS.filter((name) => !LIST_PARAM_DOCS[name])
  if (missing.length) throw new Error(`Document these list parameters: ${missing.join(', ')}`)
  const ideaInput = { type: 'object', additionalProperties: false, required: ['title'], properties: { ...inputProperties(false), platform: OLD_PLATFORM(false), allow_duplicate: { type: 'boolean', description: 'Create it even if an idea with the same title and destination exists.' } } }
  const changeSchema = {
    type: 'object', additionalProperties: false, required: ['change_id', 'field', 'action'],
    properties: {
      change_id: { type: 'string', description: 'Use in "exclude" to leave this change out when committing.' },
      field: { type: 'string' },
      action: { type: 'string', enum: ['set', 'replace', 'clear', 'append'] },
      current: { description: 'The value now.' },
      proposed: { description: 'The value after the change.' },
      added: { description: 'What an append adds (items already there are skipped).' },
      replaces_creative_content: { type: 'boolean', description: 'true when existing creative writing would be replaced: make sure the person has seen it.' },
      reason: { type: 'string' },
      platform: { type: 'string', description: 'For a publications change: which platform.' },
    },
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Content Studio API',
      version: '1.0.0',
      description: [
        'Private API for reading and developing content ideas in Content Studio (content.actuallyonmymind.com).',
        'Authentication: `Authorization: Bearer csk_...` (an integration token; see docs/api/README.md).',
        `Writes are two steps: send with "mode": "preview" (nothing changes; you get the result and a preview_token valid ${PREVIEW_MINUTES} minutes), show it to the person, and only after they approve send the same request with "mode": "commit", the preview_token and "user_approved": true.`,
        'A credential or a preview_token is never approval on its own.',
        'Not supported: deleting ideas, renaming or deleting series, publishing to social media.',
        `Requests are limited to ${MAX_BODY / 1024} KB and 120 per minute per credential.`,
        'Optional text fields left empty are omitted from list summaries and null in full ideas.',
        'An idea can be for any number of platforms (platforms: a list of ids, e.g. ["tiktok", "blog"]); it is still one idea with one phase, post date, caption, script and shot list. The older single "platform" field is still accepted on writes (deprecated) and never removes a platform.',
        'Each platform has its own publication details (publications: status, published_date, url). Update one platform at a time without touching the others; publication_status shows the idea as a whole (posted, partially-posted, scheduled or not-posted). Reports use published dates, not target post dates.',
        'Performance analytics are recorded per platform as snapshots (GET/POST /api/v1/content-ideas/{id}/analytics, PATCH .../analytics/{snapshot_id}), separately from the idea\'s other fields. Only a platform marked posted with a published date can have them; each snapshot keeps when the numbers were read (captured_at) apart from when it was entered (created_at). Snapshots are kept as history: they are cumulative readings, so compare them, never add them up. Publishing changes that would leave analytics invalid (unposting, a later published date, removing the platform) are refused with 409 analytics_conflict. Several snapshots across ideas can be recorded together with POST /api/v1/analytics/snapshots (one preview and approval, all or nothing). Deleting a snapshot is done on the website.',
        'Account analytics (GET/POST /api/v1/accounts/{id}/snapshots, PATCH .../snapshots/{snapshot_id}): snapshots of a whole account (total followers as of the capture time; followers gained and lost, views, reach and engagement for a reporting period), kept as history separately from each post’s analytics. Metrics differ by platform. Account numbers are never the sum of posts’ numbers.',
        'Social media accounts (GET/POST /api/v1/accounts, GET/PATCH /api/v1/accounts/{id}): each publication on Instagram, TikTok or YouTube can be linked to the account it goes out on (publications[].account_id), by the account’s permanent id. When exactly one active account fits a platform, a newly added platform is linked to it on its own; with several, pick one. Existing publications are never linked without approval. Accounts are archived, never deleted.',
        'Blog articles (the stories themselves, in the site repo) are listed read-only by GET /api/v1/blog-articles: status (draft, scheduled, published), dates, what blocks a draft, and the linked idea. Publishing or scheduling an article is done on the website.',
        'Blog ideas use the same fields and phases as any other idea. On an idea only for the blog, caption holds the article draft and script the article outline (see field_labels in GET /api/v1/content-metadata).',
      ].join('\n\n'),
    },
    servers: [{ url: 'https://content.actuallyonmymind.com' }, { url: 'http://127.0.0.1:5300', description: 'Local development' }],
    security: [{ integrationToken: [] }],
    paths: {
      '/api/v1/content-ideas': {
        get: {
          operationId: 'listContentIdeas', summary: 'List, search and filter content ideas (compact summaries).',
          parameters: LIST_PARAMS.map((name) => ({ name, in: 'query', required: false, description: LIST_PARAM_DOCS[name], schema: name === 'limit' ? { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: PAGE_SIZE } : { type: 'string' } })),
          responses: { 200: json(ref('IdeaList'), 'One page of ideas.'), ...errors(400, 401, 429, 500, 503) },
        },
        post: {
          operationId: 'createContentIdeas',
          summary: `Create one idea, or up to ${MAX_BATCH} with { "ideas": [...] }. Preview first, then commit.`,
          description: 'Only title is required; other fields get the same defaults as a new idea on the website (phase concept, priority medium, no post date). The whole batch is validated first: if any idea is invalid, none are created. Likely duplicates (same title and destination, ignoring case; platforms do not count) are listed in the preview and block the commit unless that idea has allow_duplicate: true or is excluded.',
          parameters: [idempotencyHeader(true)],
          requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [
            { ...ideaInput, properties: { ...ideaInput.properties, ...CONTROL } },
            { type: 'object', additionalProperties: false, required: ['ideas'], properties: { ideas: { type: 'array', minItems: 1, maxItems: MAX_BATCH, items: ideaInput }, ...CONTROL } },
          ] } } } },
          responses: {
            200: json({ oneOf: [ref('CreatePreview'), ref('CreateCommit')] }, 'A preview, or a replayed commit (same Idempotency-Key and body).'),
            201: json(ref('CreateCommit'), 'Created.'),
            ...errors(400, 401, 403, 409, 413, 429, 500, 503),
          },
        },
      },
      '/api/v1/content-ideas/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, description: 'The internal id or the reference (IDEA-012).', schema: { type: 'string' } }],
        get: {
          operationId: 'getContentIdea', summary: 'Get one idea in full, grouped like the idea page.',
          parameters: [{ name: 'fields', in: 'query', required: false, description: `Only these fields (comma-separated): ${IDEA_FIELDS.map((f) => f.name).join(', ')}.`, schema: { type: 'string' } }],
          responses: { 200: json(ref('IdeaDetail')), ...errors(400, 401, 404, 429, 500, 503) },
        },
        patch: {
          operationId: 'updateContentIdea', summary: 'Change some fields of an idea. Preview first, then commit.',
          description: 'Only the fields sent change. A field sent at the top level replaces the current value (null clears it); "append" adds hooks, notes, shot list items or platforms without replacing what is there, and skips anything already present, so retries are safe. expected_version (from GET) is required: if the idea changed since, the update is refused with 409. Changing target_post_date does not mean the post is scheduled on any platform.',
          parameters: [idempotencyHeader(false)],
          requestBody: { required: true, content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false, required: ['expected_version'],
            properties: {
              expected_version: { type: 'integer', description: 'The version you last read.' },
              ...inputProperties(true),
              platform: OLD_PLATFORM(true),
              append: { type: 'object', additionalProperties: false, properties: Object.fromEntries(IDEA_FIELDS.filter((f) => f.append).map((f) => [f.name, f.name === 'notes' ? { type: 'string', description: 'Added as a new paragraph.' } : valueSchema(f)])) },
              ...CONTROL,
            },
          } } } },
          responses: { 200: json({ oneOf: [ref('UpdatePreview'), ref('UpdateCommit')] }), ...errors(400, 401, 403, 404, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/content-ideas/{id}/analytics': {
        parameters: [{ name: 'id', in: 'path', required: true, description: 'The internal id or the reference (IDEA-012).', schema: { type: 'string' } }],
        get: {
          operationId: 'getIdeaAnalytics', summary: 'Performance snapshots for each of an idea’s platforms, latest capture first, with whether more can be added.',
          parameters: [{ name: 'platform', in: 'query', required: false, description: 'Only this platform.', schema: { type: 'string', enum: PLATFORM_IDS } }],
          responses: { 200: json(ref('IdeaAnalytics')), ...errors(400, 401, 404, 429, 500, 503) },
        },
        post: {
          operationId: 'recordAnalyticsSnapshot', summary: 'Record a new analytics snapshot for one platform. Preview first, then commit.',
          description: 'Adds a snapshot; earlier snapshots are never changed, and nothing else about the idea is touched (no expected_version needed). Only for a platform marked posted with a published date that is not in the future (409 analytics_not_allowed otherwise). A snapshot at the same capture time, or with the same numbers on the same day, is refused (409 duplicate_snapshot). Snapshots are cumulative readings of one post: compare them over time, never add them up.',
          parameters: [idempotencyHeader(true)],
          requestBody: { required: true, content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false, required: ['platform', 'captured_at'],
            properties: { platform: { type: 'string', enum: PLATFORM_IDS }, captured_at: CAPTURED_AT, source: { ...SOURCE, default: 'manual' }, scope: SCOPE_INPUT, metrics: METRICS_INPUT, notes: { type: ['string', 'null'], maxLength: NOTES_MAX, description: 'Qualitative notes about how it performed.' }, ...ANALYTICS_CONTROL },
          } } } },
          responses: {
            200: json({ oneOf: [ref('AnalyticsCreatePreview'), ref('AnalyticsCommit')] }, 'A preview, or a replayed commit (same Idempotency-Key).'),
            201: json(ref('AnalyticsCommit'), 'Recorded.'),
            ...errors(400, 401, 403, 404, 409, 413, 429, 500, 503),
          },
        },
      },
      '/api/v1/backlog/rank': {
        post: {
          operationId: 'rerankBacklog', summary: 'Move one or more ideas to positions in the backlog. Preview the new order first, then commit.',
          description: `Each move puts an idea (id or reference) at an exact position in the active backlog: 1 is the top. The backlog is every idea not yet posted on all its platforms (partly posted ideas are in it; fully posted ones are not, and can't be moved: 409 not_in_backlog). Up to ${MOVES_MAX} moves at once, each idea and each position once. Moved ideas land exactly where asked; every other idea keeps its relative order and shifts around them. The preview returns the whole new order (order, with each idea's previous_position); nothing changes until the person approves and you commit. If the backlog is reordered after the preview, the commit is refused (409 version_conflict): preview again. Only rank changes; no other field is touched.`,
          parameters: [idempotencyHeader(false)],
          requestBody: { required: true, content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false, required: ['moves'],
            properties: {
              moves: { type: 'array', minItems: 1, maxItems: MOVES_MAX, items: { type: 'object', additionalProperties: false, required: ['idea', 'position'], properties: { idea: { type: 'string', description: 'The idea\'s internal id or its reference (IDEA-012).' }, position: { type: 'integer', minimum: 1, description: 'Where it goes: 1 = top of the backlog. At most the number of ideas in the backlog.' } } } },
              ...ANALYTICS_CONTROL,
            },
          } } } },
          responses: { 200: json({ oneOf: [ref('BacklogRankPreview'), ref('BacklogRankCommit')] }), ...errors(400, 401, 403, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/analytics/snapshots': {
        post: {
          operationId: 'recordAnalyticsBatch', summary: 'Record several analytics snapshots across ideas at once. Preview first, then commit.',
          description: `Up to ${BATCH_MAX} new snapshots, for any mix of ideas and platforms, in one preview and one approval. Each entry names its idea (id or reference) and is checked exactly like a single snapshot (recordAnalyticsSnapshot), in order. All or nothing: if any entry has a problem, nothing is recorded and every problem is listed by entry (snapshots[2].metrics.views and so on); fix or exclude those entries and preview again. Metrics left out are not recorded, never zero. Each snapshot keeps its own captured_at, so past readings can be entered later with their real capture times. Earlier snapshots are never changed.`,
          parameters: [idempotencyHeader(true)],
          requestBody: { required: true, content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false, required: ['snapshots'],
            properties: {
              snapshots: {
                type: 'array', minItems: 1, maxItems: BATCH_MAX,
                items: {
                  type: 'object', additionalProperties: false, required: ['idea', 'platform', 'captured_at'],
                  properties: { idea: { type: 'string', description: 'The idea\'s internal id or its reference (IDEA-012).' }, platform: { type: 'string', enum: PLATFORM_IDS }, captured_at: CAPTURED_AT, source: { ...SOURCE, default: 'manual' }, scope: SCOPE_INPUT, metrics: METRICS_INPUT, notes: { type: ['string', 'null'], maxLength: NOTES_MAX, description: 'Qualitative notes about how it performed.' } },
                },
              },
              exclude: { type: 'array', items: { type: 'string' }, description: 'When committing: change_id values from the preview to leave out.' },
              ...ANALYTICS_CONTROL,
            },
          } } } },
          responses: {
            200: json({ oneOf: [ref('AnalyticsBatchPreview'), ref('AnalyticsBatchCommit')] }, 'A preview, or a replayed commit (same Idempotency-Key).'),
            201: json(ref('AnalyticsBatchCommit'), 'Recorded.'),
            ...errors(400, 401, 403, 409, 413, 429, 500, 503),
          },
        },
      },
      '/api/v1/content-ideas/{id}/analytics/{snapshot_id}': {
        parameters: [
          { name: 'id', in: 'path', required: true, description: 'The internal id or the reference (IDEA-012).', schema: { type: 'string' } },
          { name: 'snapshot_id', in: 'path', required: true, description: 'From GET .../analytics.', schema: { type: 'string' } },
        ],
        patch: {
          operationId: 'correctAnalyticsSnapshot', summary: 'Correct an analytics snapshot (an entry error). Preview first, then commit.',
          description: 'Only what is sent changes. In metrics, a metric sent with a number replaces it and null removes it (unknown); metrics left out stay. The same rules as recording apply.',
          parameters: [idempotencyHeader(false)],
          requestBody: { required: true, content: { 'application/json': { schema: {
            type: 'object', additionalProperties: false,
            properties: { captured_at: CAPTURED_AT, source: SOURCE, scope: SCOPE_INPUT, metrics: METRICS_INPUT, notes: { type: ['string', 'null'], maxLength: NOTES_MAX }, ...ANALYTICS_CONTROL },
          } } } },
          responses: { 200: json({ oneOf: [ref('AnalyticsUpdatePreview'), ref('AnalyticsCommit')] }), ...errors(400, 401, 403, 404, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/accounts': {
        get: {
          operationId: 'listAccounts', summary: 'Your social media accounts (Instagram, TikTok, YouTube), active first.',
          parameters: [
            { name: 'platform', in: 'query', required: false, description: `Comma-separated: ${ACCOUNT_PLATFORM_IDS_LIST.join(', ')}.`, schema: { type: 'string' } },
            { name: 'status', in: 'query', required: false, description: `Comma-separated: ${ACCOUNT_STATUSES.join(', ')}. Default: both.`, schema: { type: 'string' } },
          ],
          responses: { 200: json(ref('AccountList')), ...errors(400, 401, 429, 500, 503) },
        },
        post: {
          operationId: 'createAccount', summary: 'Add a social media account. Preview first, then commit. The first account on a platform can also take over that platform’s existing unlinked publications (link_existing_publications: true; the preview lists each).',
          parameters: [idempotencyHeader(true)],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['platform', 'handle'], properties: {
            platform: { type: 'string', enum: ACCOUNT_PLATFORM_IDS_LIST },
            handle: { type: 'string', maxLength: HANDLE_MAX + 1, description: 'With or without the @. Letters, numbers, dots, underscores, hyphens. Must be new on this platform (ignoring case).' },
            display_name: { type: ['string', 'null'], maxLength: DISPLAY_NAME_MAX },
            profile_url: { type: ['string', 'null'], maxLength: PROFILE_URL_MAX },
            link_existing_publications: { type: 'boolean', description: 'Only for the first account on its platform: also link every publication on that platform that has no account yet. Nothing is linked unless this is true and the person approves the listed links.' },
            ...CONTROL,
          } } } } },
          responses: { 200: json({ oneOf: [ref('AccountCreatePreview'), ref('AccountCreateCommit')] }), 201: json(ref('AccountCreateCommit')), ...errors(400, 401, 403, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/accounts/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, description: 'The account id (from GET /api/v1/accounts).', schema: { type: 'string' } }],
        get: { operationId: 'getAccount', summary: 'One account, with every publication linked to it.', responses: { 200: json(ref('Account')), ...errors(400, 401, 404, 429, 500, 503) } },
        patch: {
          operationId: 'updateAccount', summary: 'Edit an account’s handle, display name or profile link, or archive/restore it. The platform can’t change. Linked publications stay linked. Preview first, then commit.',
          parameters: [idempotencyHeader(false)],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['expected_version'], properties: {
            expected_version: { type: 'integer' },
            handle: { type: 'string', maxLength: HANDLE_MAX + 1 },
            display_name: { type: ['string', 'null'], maxLength: DISPLAY_NAME_MAX },
            profile_url: { type: ['string', 'null'], maxLength: PROFILE_URL_MAX },
            archived: { type: 'boolean', description: 'true archives it (history kept; can’t be picked for new publications), false restores it.' },
            ...CONTROL,
          } } } } },
          responses: { 200: json({ oneOf: [ref('AccountUpdatePreview'), ref('AccountUpdateCommit')] }), ...errors(400, 401, 403, 404, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/accounts/{id}/snapshots': {
        parameters: [{ name: 'id', in: 'path', required: true, description: 'The account id.', schema: { type: 'string' } }],
        get: {
          operationId: 'getAccountAnalytics', summary: 'An account’s analytics snapshots (followers, views, reach...), latest capture first, and which metrics its platform has.',
          parameters: [
            { name: 'captured_from', in: 'query', required: false, description: 'Only snapshots captured on or after this date.', schema: { type: 'string', format: 'date' } },
            { name: 'captured_to', in: 'query', required: false, description: 'Only snapshots captured on or before this date.', schema: { type: 'string', format: 'date' } },
          ],
          responses: { 200: json(ref('AccountAnalytics')), ...errors(400, 401, 404, 429, 500, 503) },
        },
        post: {
          operationId: 'recordAccountSnapshot', summary: 'Record an account analytics snapshot. Preview first, then commit. Never replaces another snapshot.',
          parameters: [idempotencyHeader(true)],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['captured_at'], properties: { ...ACCOUNT_SNAPSHOT_INPUT, ...CONTROL } } } } },
          responses: { 200: json({ oneOf: [ref('AccountSnapshotPreview'), ref('AccountSnapshotCommit')] }), 201: json(ref('AccountSnapshotCommit')), ...errors(400, 401, 403, 404, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/accounts/{id}/snapshots/{snapshot_id}': {
        parameters: [
          { name: 'id', in: 'path', required: true, description: 'The account id.', schema: { type: 'string' } },
          { name: 'snapshot_id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        patch: {
          operationId: 'correctAccountSnapshot', summary: 'Correct an account snapshot (it keeps its id, so nothing is duplicated). Only what is sent changes; a metric set to null is cleared. Preview first, then commit.',
          parameters: [idempotencyHeader(false)],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, properties: { ...ACCOUNT_SNAPSHOT_INPUT, ...CONTROL } } } } },
          responses: { 200: json({ oneOf: [ref('AccountSnapshotPreview'), ref('AccountSnapshotCommit')] }), ...errors(400, 401, 403, 404, 409, 413, 429, 500, 503) },
        },
      },
      '/api/v1/blog-articles': {
        get: {
          operationId: 'listBlogArticles', summary: 'Blog articles in the site repo: drafts, scheduled and published stories with their dates, what still blocks a draft, and the linked idea. Read-only.',
          parameters: [{ name: 'status', in: 'query', required: false, description: `Comma-separated: ${ARTICLE_STATUSES.join(', ')}. Default: all.`, schema: { type: 'string' } }],
          responses: { 200: json(ref('BlogArticleList')), ...errors(400, 401, 429, 500, 503) },
        },
      },
      '/api/v1/content-metadata': {
        get: { operationId: 'getContentMetadata', summary: 'Allowed values, limits, series and destinations used so far.', responses: { 200: json(ref('Metadata')), ...errors(401, 429, 500, 503) } },
      },
      '/api/v1/series': {
        post: {
          operationId: 'createSeries', summary: 'Create a series (or get the existing one with the same name, ignoring case). Preview first, then commit.',
          parameters: [idempotencyHeader(true)],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', maxLength: 80 }, ...CONTROL } } } } },
          responses: { 200: json({ oneOf: [ref('SeriesPreview'), ref('SeriesCommit')] }), 201: json(ref('SeriesCommit')), ...errors(400, 401, 403, 409, 413, 429, 500, 503) },
        },
      },
    },
    components: {
      securitySchemes: { integrationToken: { type: 'http', scheme: 'bearer', description: 'An integration token (csk_...). Read-only tokens can call GET endpoints only.' } },
      responses: Object.fromEntries([[400, 'Invalid request (details lists each field).'], [401, 'Missing, wrong, expired or revoked credential.'], [403, 'The credential can only read.'], [404, 'No such idea or account.'], [409, 'Duplicate, version, idempotency or analytics conflict (analytics_conflict, analytics_not_allowed, duplicate_snapshot, batch_refused, duplicate_account).'], [413, 'Request too large.'], [429, 'Too many requests.'], [500, 'Unexpected server error.'], [503, 'Not set up or temporarily unavailable.']]
        .map(([code, description]) => [`E${code}`, json(ref('Error'), description)])),
      schemas: {
        Error: { type: 'object', additionalProperties: false, required: ['error'], properties: { error: { type: 'object', additionalProperties: false, required: ['code', 'message'], properties: {
          code: { type: 'string' }, message: { type: 'string' },
          details: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'code', 'message'], properties: { field: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } } } },
        } } } },
        IdeaSummary: { type: 'object', additionalProperties: false, required: ['id', 'ref'], properties: summaryProperties() },
        IdeaList: { type: 'object', additionalProperties: false, required: ['items', 'next_cursor'], properties: { items: { type: 'array', items: ref('IdeaSummary') }, next_cursor: { type: ['string', 'null'] }, total: { type: 'integer' } } },
        IdeaDetail: {
          type: 'object', additionalProperties: false, required: ['id', 'ref', 'rank', 'version', 'created_at', 'updated_at'],
          properties: { id: { type: 'string' }, ref: { type: ['string', 'null'] }, rank: { type: ['integer', 'null'], description: 'Position in the active backlog (1 = top); null once posted on all its platforms.' }, version: { type: 'integer' }, created_at: { type: 'string', format: 'date-time' }, updated_at: { type: 'string', format: 'date-time' }, ...Object.fromEntries(GROUPS.map((group) => [group, groupSchema(group)])) },
        },
        BlogArticleList: {
          type: 'object', additionalProperties: false, required: ['timezone', 'items'],
          properties: {
            timezone: { type: 'string', description: 'The time zone publish_at is in.' },
            items: { type: 'array', description: 'Unpublished first (oldest date first), then published (newest first).', items: {
              type: 'object', additionalProperties: false,
              required: ['slug', 'title', 'status', 'url', 'date', 'publish_at', 'needs_fact_check', 'ready', 'blocking', 'linked_idea'],
              properties: {
                slug: { type: 'string', description: 'The story’s file name; the same value as an idea’s publishing.blog_article.slug.' },
                title: { type: ['string', 'null'] },
                status: { type: 'string', enum: ARTICLE_STATUSES, description: 'draft: not published and no publish time; scheduled: publishes automatically at publish_at; published: live.' },
                url: { type: ['string', 'null'], description: 'The live address; null until published.' },
                date: { type: ['string', 'null'], description: 'The story’s date (YYYY-MM-DD): the published date once live, otherwise the date in the draft.' },
                publish_at: { type: ['string', 'null'], description: 'Scheduled publish time (YYYY-MM-DDTHH:MM, in timezone); null unless scheduled.' },
                needs_fact_check: { type: 'boolean', description: 'The facts still need confirming before publishing (always false once published).' },
                ready: { type: 'boolean', description: 'Nothing in blocking (always true once published).' },
                blocking: { type: 'array', items: { type: 'string' }, description: 'What still stops a draft being published, e.g. "2 photo placeholders left".' },
                linked_idea: { type: ['object', 'null'], additionalProperties: false, required: ['id', 'ref', 'title'], properties: { id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' } } },
              },
            } },
          },
        },
        Change: changeSchema,
        CreatePreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'preview_token', 'expires_at', 'ideas', 'next_step'],
          properties: {
            mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, next_step: { type: 'string' },
            ideas: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['change_id', 'proposed'], properties: {
              change_id: { type: 'string' }, proposed: { type: 'object', additionalProperties: false, properties: summaryProperties() },
              accounts: { type: 'array', description: 'The accounts its publications will be linked to (set on their own when exactly one account fits a platform).', items: ref('LinkedAccount') },
              possible_duplicates: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' }, change_id: { type: 'string' } } } },
            } } },
            warnings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { change_id: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } } } },
          },
        },
        CreateCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'created'],
          properties: {
            mode: { const: 'commit' }, replayed: { type: 'boolean' }, excluded: { type: 'array', items: { type: 'string' } },
            created: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'ref', 'title', 'phase', 'created_at', 'version'], properties: { id: { type: 'string' }, ref: { type: 'string' }, title: { type: 'string' }, phase: { type: 'string' }, created_at: { type: 'string', format: 'date-time' }, version: { type: 'integer' } } } },
          },
        },
        UpdatePreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'id', 'ref', 'version', 'changes'],
          properties: {
            mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, version: { type: 'integer' },
            changes: { type: 'array', items: ref('Change') }, message: { type: 'string' }, next_step: { type: 'string' },
            skipped: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'reason'], properties: { field: { type: 'string' }, reason: { type: 'string' }, items: { type: 'array' } } } },
            warnings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, platform: { type: 'string' }, message: { type: 'string' } } } },
          },
        },
        UpdateCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'id', 'ref', 'changed_fields', 'updated_at', 'version'],
          properties: { mode: { const: 'commit' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, changed_fields: { type: 'array', items: { type: 'string' } }, updated_at: { type: 'string', format: 'date-time' }, version: { type: 'integer' }, replayed: { type: 'boolean' } },
        },
        Metadata: {
          type: 'object', additionalProperties: false,
          required: ['platforms', 'phases', 'priorities', 'content_types', 'content_pillars', 'footage_statuses', 'estimated_efforts', 'publication_statuses', 'idea_publication_statuses', 'analytics_metrics', 'analytics_sources', 'field_labels', 'limits', 'series', 'destinations'],
          properties: {
            analytics_metrics: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'label', 'unit'], properties: { id: { type: 'string' }, label: { type: 'string' }, unit: { type: 'string', enum: ['count', 'seconds', 'percent'] } } } },
            ...Object.fromEntries(['platforms', 'phases', 'priorities', 'content_types', 'content_pillars', 'footage_statuses', 'estimated_efforts', 'publication_statuses', 'idea_publication_statuses', 'analytics_sources'].map((name) => [name, { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'label'], properties: { id: { type: 'string' }, label: { type: 'string' } } } }])),
            field_labels: { type: 'object', description: 'By platform id: the names the website shows for caption and script on that platform\'s ideas, e.g. blog → Article draft / Article outline. Platforms not listed use Caption / Script.', additionalProperties: { type: 'object', additionalProperties: false, required: ['caption', 'script'], properties: { caption: { type: 'string' }, script: { type: 'string' } } } },
            limits: { type: 'object', additionalProperties: { type: 'object', additionalProperties: false, properties: { max_length: { type: 'integer' }, max_items: { type: 'integer' } } } },
            series: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } } },
            destinations: { type: 'array', items: { type: 'string' } },
          },
        },
        AnalyticsSnapshot: SNAPSHOT_OUTPUT,
        PlatformAnalytics: {
          type: 'object', additionalProperties: false, required: ['platform', 'publication_status', 'published_date', 'published_time', 'eligible', 'snapshot_count', 'latest_snapshot_id', 'snapshots'],
          properties: {
            platform: { type: 'string', enum: PLATFORM_IDS }, publication_status: { type: 'string', enum: PUBLICATION_STATUS_IDS }, published_date: { type: ['string', 'null'], format: 'date' }, published_time: { type: ['string', 'null'], description: 'HH:MM, studio time, when known.' },
            eligible: { type: 'boolean', description: 'Whether a snapshot can be recorded now.' }, unavailable_reason: { type: 'string', description: 'Why not, when eligible is false.' },
            snapshot_count: { type: 'integer' }, latest_snapshot_id: { type: ['string', 'null'] }, snapshots: { type: 'array', items: ref('AnalyticsSnapshot'), description: 'Latest capture first.' },
          },
        },
        IdeaAnalytics: {
          type: 'object', additionalProperties: false, required: ['id', 'ref', 'version', 'timezone', 'platforms'],
          properties: { id: { type: 'string' }, ref: { type: ['string', 'null'] }, version: { type: 'integer' }, timezone: { type: 'string', description: 'Studio timezone: what captured_at times are in.' }, platforms: { type: 'array', items: ref('PlatformAnalytics') } },
        },
        AnalyticsCreatePreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'preview_token', 'expires_at', 'id', 'ref', 'platform', 'proposed', 'existing_snapshots', 'next_step'],
          properties: { mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, platform: { type: 'string' }, proposed: ref('AnalyticsSnapshot'), existing_snapshots: { type: 'integer', description: 'Snapshots this platform has already (kept as they are).' }, next_step: { type: 'string' } },
        },
        AnalyticsUpdatePreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'id', 'ref', 'snapshot_id', 'changes'],
          properties: {
            mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, platform: { type: 'string' }, snapshot_id: { type: 'string' },
            changes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'current', 'proposed'], properties: { field: { type: 'string' }, current: {}, proposed: {} } } },
            proposed: ref('AnalyticsSnapshot'), message: { type: 'string' }, next_step: { type: 'string' },
          },
        },
        AnalyticsCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'id', 'ref', 'version', 'snapshot'],
          properties: { mode: { const: 'commit' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, version: { type: 'integer' }, snapshot: ref('AnalyticsSnapshot'), changed_fields: { type: 'array', items: { type: 'string' } }, unchanged: { type: 'boolean' }, replayed: { type: 'boolean' } },
        },
        BacklogRankPreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'moves', 'order'],
          properties: {
            mode: { const: 'preview' }, preview_token: { type: 'string', description: 'Absent when nothing would change.' }, expires_at: { type: 'string', format: 'date-time' },
            moves: { type: 'array', items: ref('BacklogMove') }, renumbered: { type: 'integer', description: 'How many ideas get a new rank number behind the scenes (usually just the moved ones).' },
            order: { type: 'array', items: ref('BacklogPosition'), description: 'The whole backlog in its new order.' },
            message: { type: 'string' }, next_step: { type: 'string' },
          },
        },
        BacklogRankCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'moves', 'order', 'renumbered'],
          properties: { mode: { const: 'commit' }, moves: { type: 'array', items: ref('BacklogMove') }, renumbered: { type: 'integer' }, order: { type: 'array', items: ref('BacklogPosition') }, unchanged: { type: 'boolean' }, replayed: { type: 'boolean' } },
        },
        BacklogMove: {
          type: 'object', additionalProperties: false, required: ['id', 'ref', 'title', 'from', 'to'],
          properties: { id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' }, from: { type: 'integer', description: 'Position before.' }, to: { type: 'integer', description: 'Position after.' } },
        },
        BacklogPosition: {
          type: 'object', additionalProperties: false, required: ['position', 'id', 'ref', 'title', 'previous_position', 'moved'],
          properties: { position: { type: 'integer' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' }, previous_position: { type: 'integer' }, moved: { type: 'boolean', description: 'True for the ideas this request moves; the rest only shift.' } },
        },
        AnalyticsBatchPreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'preview_token', 'expires_at', 'snapshots', 'ideas', 'next_step'],
          properties: {
            mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' },
            snapshots: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['change_id', 'id', 'ref', 'title', 'platform', 'proposed', 'existing_snapshots'], properties: { change_id: { type: 'string', description: 'The entry\'s position in the request, as text. Use it in exclude.' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' }, platform: { type: 'string' }, proposed: ref('AnalyticsSnapshot'), existing_snapshots: { type: 'integer', description: 'Snapshots this platform already had before this batch.' } } } },
            ideas: { type: 'integer', description: 'How many different ideas the batch touches.' },
            next_step: { type: 'string' },
          },
        },
        AnalyticsBatchCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'recorded'],
          properties: {
            mode: { const: 'commit' },
            recorded: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['change_id', 'id', 'ref', 'version', 'snapshot'], properties: { change_id: { type: 'string' }, id: { type: 'string' }, ref: { type: ['string', 'null'] }, version: { type: ['integer', 'null'] }, snapshot: ref('AnalyticsSnapshot') } } },
            excluded: { type: 'array', items: { type: 'string' } }, replayed: { type: 'boolean' },
          },
        },
        LinkedAccount: { type: 'object', additionalProperties: false, required: ['platform', 'account_id', 'account_handle'], properties: { platform: { type: 'string', enum: PLATFORM_IDS }, account_id: { type: 'string' }, account_handle: { type: 'string' } } },
        Account: {
          type: 'object', additionalProperties: false,
          required: ['id', 'platform', 'handle', 'display_name', 'profile_url', 'status', 'archived_at', 'linked_publications', 'snapshot_count', 'last_captured_at', 'version', 'created_at', 'updated_at'],
          properties: {
            id: { type: 'string', description: 'Permanent: publications point to this, so a handle change keeps them linked.' },
            platform: { type: 'string', enum: ACCOUNT_PLATFORM_IDS_LIST, description: 'instagram (covers ig-reel and ig-post), tiktok, or youtube (covers yt-short and yt-long).' },
            handle: { type: 'string', description: 'Without the @.' },
            display_name: { type: ['string', 'null'] },
            profile_url: { type: ['string', 'null'] },
            status: { type: 'string', enum: ACCOUNT_STATUSES, description: 'archived: history kept, but it can’t be picked for new publications.' },
            archived_at: { type: ['string', 'null'] },
            linked_publications: { type: 'integer', description: 'How many publications are linked to it.' },
            snapshot_count: { type: 'integer', description: 'How many account analytics snapshots it has (GET /api/v1/accounts/{id}/snapshots).' },
            last_captured_at: { type: ['string', 'null'], description: 'When its latest snapshot was captured (studio time).' },
            version: { type: 'integer' }, created_at: { type: 'string', format: 'date-time' }, updated_at: { type: 'string', format: 'date-time' },
            publications: { type: 'array', description: 'GET /api/v1/accounts/{id} only: each publication linked to it.', items: { type: 'object', additionalProperties: false, required: ['idea_id', 'ref', 'title', 'platform', 'status', 'published_date'], properties: {
              idea_id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' }, platform: { type: 'string', enum: PLATFORM_IDS }, status: { type: 'string', enum: PUBLICATION_STATUS_IDS }, published_date: { type: ['string', 'null'], format: 'date' },
            } } },
          },
        },
        AccountSnapshot: {
          type: 'object', additionalProperties: false, required: ['id', 'captured_at', 'period_start', 'period_end', 'period_days', 'source', 'metrics', 'breakdowns', 'notes', 'created_at', 'updated_at'],
          properties: {
            id: { type: ['string', 'null'] },
            captured_at: { type: 'string', description: 'When the numbers were read (studio time, YYYY-MM-DDTHH:MM).' },
            period_start: { type: ['string', 'null'], format: 'date', description: 'First day of the reporting period (included).' },
            period_end: { type: ['string', 'null'], format: 'date', description: 'Last day of the reporting period (included).' },
            period_days: { type: ['integer', 'null'] },
            source: { type: 'string', enum: ACCOUNT_SOURCES.map((item) => item.id) },
            metrics: { type: 'object', description: 'Every metric the account’s platform has; null = not recorded (never zero). followers is the total as of captured_at; the others cover the period.', additionalProperties: { type: ['number', 'null'] } },
            breakdowns: { type: 'object', description: 'Every card the platform shows; null = not recorded.', additionalProperties: true },
            notes: { type: ['string', 'null'] }, created_at: { type: ['string', 'null'] }, updated_at: { type: ['string', 'null'] },
          },
        },
        AccountAnalytics: {
          type: 'object', additionalProperties: false, required: ['account_id', 'platform', 'handle', 'version', 'timezone', 'available_metrics', 'available_breakdowns', 'snapshot_count', 'snapshots'],
          properties: {
            account_id: { type: 'string' }, platform: { type: 'string' }, handle: { type: 'string' }, version: { type: 'integer' }, timezone: { type: 'string' },
            available_metrics: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'label', 'unit', 'point_in_time', 'availability'], properties: {
              name: { type: 'string' }, label: { type: 'string' }, unit: { type: 'string', enum: ['count', 'seconds', 'signed_count', 'usd'] }, point_in_time: { type: 'boolean' }, availability: { type: 'string', enum: ['always', 'sometimes'], description: 'sometimes: the app only shows it for some accounts or periods.' },
            } } },
            available_breakdowns: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'label', 'kind', 'availability'], properties: {
              name: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string', enum: ['shares', 'ranked', 'times', 'matrix', 'clock'] }, options: { type: 'array', items: { type: 'string' } }, columns: { type: 'array', items: { type: 'string' } }, availability: { type: 'string', enum: ['always', 'sometimes'] },
            } } },
            snapshot_count: { type: 'integer', description: 'All snapshots, before any captured_from/captured_to filter.' },
            snapshots: { type: 'array', description: 'Latest capture first. Each is a separate reading: compare them, never add them up (periods may overlap).', items: ref('AccountSnapshot') },
          },
        },
        AccountSnapshotPreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'account_id'],
          properties: { mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, account_id: { type: 'string' }, snapshot_id: { type: 'string' }, proposed: ref('AccountSnapshot'), existing_snapshots: { type: 'integer' }, changes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'current', 'proposed'], properties: { field: { type: 'string' }, current: {}, proposed: {} } } }, message: { type: 'string' }, next_step: { type: 'string' } },
        },
        AccountSnapshotCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'account_id', 'version', 'snapshot'],
          properties: { mode: { const: 'commit' }, account_id: { type: 'string' }, version: { type: 'integer' }, snapshot: ref('AccountSnapshot'), changed_fields: { type: 'array', items: { type: 'string' } }, unchanged: { type: 'boolean' }, replayed: { type: 'boolean' } },
        },
        AccountList: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: ref('Account') } } },
        AccountCreatePreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'preview_token', 'expires_at', 'account', 'first_for_platform', 'links', 'next_step'],
          properties: {
            mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, next_step: { type: 'string' },
            account: { type: 'object', additionalProperties: false, required: ['platform', 'handle', 'display_name', 'profile_url'], properties: { platform: { type: 'string' }, handle: { type: 'string' }, display_name: { type: ['string', 'null'] }, profile_url: { type: ['string', 'null'] } } },
            first_for_platform: { type: 'boolean' },
            links: { type: 'array', description: 'With link_existing_publications: each existing publication that would be linked to the new account.', items: { type: 'object', additionalProperties: false, required: ['change_id', 'idea_id', 'ref', 'title', 'platform'], properties: { change_id: { type: 'string' }, idea_id: { type: 'string' }, ref: { type: ['string', 'null'] }, title: { type: 'string' }, platform: { type: 'string', enum: PLATFORM_IDS } } } },
            warnings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, message: { type: 'string' } } } },
          },
        },
        AccountCreateCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'account', 'linked_ideas'],
          properties: {
            mode: { const: 'commit' }, replayed: { type: 'boolean' }, excluded: { type: 'array', items: { type: 'string' } },
            account: { type: 'object', additionalProperties: false, required: ['id', 'version', 'created_at'], properties: { id: { type: 'string' }, version: { type: 'integer' }, created_at: { type: 'string', format: 'date-time' }, platform: { type: 'string' }, handle: { type: 'string' }, label: { type: 'string' } } },
            linked_ideas: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'ref', 'version', 'fields'], properties: { id: { type: 'string' }, ref: { type: ['string', 'null'] }, version: { type: 'integer' }, fields: { type: 'array', items: { type: 'string' } } } } },
          },
        },
        AccountUpdatePreview: {
          type: 'object', additionalProperties: false, required: ['mode', 'id', 'version', 'changes'],
          properties: { mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, id: { type: 'string' }, version: { type: 'integer' }, changes: { type: 'array', items: ref('Change') }, message: { type: 'string' }, next_step: { type: 'string' } },
        },
        AccountUpdateCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'id', 'changed_fields', 'updated_at', 'version'],
          properties: { mode: { const: 'commit' }, id: { type: 'string' }, changed_fields: { type: 'array', items: { type: 'string' } }, updated_at: { type: 'string', format: 'date-time' }, version: { type: 'integer' }, replayed: { type: 'boolean' } },
        },
        SeriesPreview: {
          type: 'object', additionalProperties: false, required: ['mode'],
          properties: { mode: { const: 'preview' }, preview_token: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' }, proposed: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } } }, existing: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, name: { type: 'string' } } }, message: { type: 'string' }, next_step: { type: 'string' } },
        },
        SeriesCommit: {
          type: 'object', additionalProperties: false, required: ['mode', 'series'],
          properties: { mode: { const: 'commit' }, series: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' }, name: { type: 'string' } } }, existing: { type: 'boolean' }, replayed: { type: 'boolean' } },
        },
      },
    },
    'x-protected-fields': PROTECTED_FIELDS,
  }
}

const text = `${JSON.stringify(buildSpec(), null, 2)}\n`
if (process.argv.includes('--check')) {
  let current = ''
  try { current = readFileSync(OUT, 'utf8') } catch { /* missing */ }
  if (current !== text) { console.error('docs/api/openapi.json is out of date: run npm run api:docs'); process.exit(1) }
} else if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(OUT, text)
  console.log('Wrote docs/api/openapi.json')
}
