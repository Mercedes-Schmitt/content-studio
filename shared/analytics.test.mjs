// Performance analytics (shared/analytics.mjs): eligibility, capture times, history, duplicates, missing values,
// calculated rates, typing numbers in, and keeping analytics valid when publishing details change.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addSnapshot, ageLabel, analyticsConflicts, analyticsSaveProblem, calculatedRates, checkMetric, cleanAnalytics, deleteSnapshot, eligibility, formatMetric,
  METRIC, metricInputText, parseMetricInput, postAge, snapshotProblems, snapshotsOf, updateSnapshot,
} from './analytics.mjs'
import { applyPhase, setPublication, syncPhase } from './publishing.mjs'

const NOW = '2026-12-22T15:00'
const TODAY = NOW.slice(0, 10)
const idea = (fields) => ({ kind: 'content', title: 'Idea', phase: 'production', platforms: [], publications: {}, analytics: {}, ...fields })
const posted = (date) => ({ status: 'posted', date, url: '', verified: true })
const snap = (id, capturedAt, metrics = { views: 100 }, extra = {}) => ({ id, capturedAt, createdAt: '2026-12-22T07:00:00.000Z', updatedAt: '2026-12-22T07:00:00.000Z', source: 'manual', metrics, notes: '', ...extra })
// TikTok posted on the 10th, Instagram Reel not posted yet: a partially posted idea.
const partial = () => idea({ platforms: ['tiktok', 'ig-reel'], publications: { tiktok: posted('2026-12-10') } })

test('eligibility: only a platform that is Posted with a published date today or earlier, including on a partially posted idea', () => {
  const card = partial()
  assert.equal(eligibility(card, 'tiktok', TODAY).eligible, true)
  assert.deepEqual([eligibility(card, 'ig-reel', TODAY).eligible, eligibility(card, 'ig-reel', TODAY).code], [false, 'not_posted'])
  assert.equal(eligibility(card, 'blog', TODAY).code, 'not_a_platform')
  assert.equal(eligibility(idea({ platforms: ['tiktok'], publications: { tiktok: posted('') } }), 'tiktok', TODAY).code, 'no_published_date')
  assert.equal(eligibility(idea({ platforms: ['tiktok'], publications: { tiktok: posted('2026-12-23') } }), 'tiktok', TODAY).code, 'future_published_date')
  assert.match(eligibility(card, 'ig-reel', TODAY).reason, /marked Posted/) // a reason people can act on
  // The same rules apply when adding one.
  assert.equal(snapshotProblems(card, 'ig-reel', snap('x', '2026-12-20T10:00'), { now: NOW })[0].code, 'not_posted')
})

test('capture time: not before the published date, not in the future; the post’s age is worked out from it', () => {
  const card = partial()
  assert.deepEqual(snapshotProblems(card, 'tiktok', snap('x', '2026-12-10T00:00'), { now: NOW }), []) // the day it went out
  assert.equal(snapshotProblems(card, 'tiktok', snap('x', '2026-12-09T23:59'), { now: NOW })[0].code, 'before_publication')
  assert.equal(snapshotProblems(card, 'tiktok', snap('x', '2026-12-22T15:01'), { now: NOW })[0].code, 'future_date')
  assert.equal(snapshotProblems(card, 'tiktok', snap('x', '2026-02-30T10:00'), { now: NOW })[0].code, 'invalid_date')
  assert.equal(snapshotProblems(card, 'tiktok', snap('x', '2026-12-12T10:00', {}), { now: NOW })[0].code, 'empty')
  assert.deepEqual(snapshotProblems(card, 'tiktok', snap('x', '2026-12-12T10:00', {}, { notes: 'Only a note' }), { now: NOW }), [])
  assert.deepEqual([postAge(card, 'tiktok', '2026-12-10T08:00'), postAge(card, 'tiktok', '2026-12-17T08:00')], [0, 7])
  assert.deepEqual([ageLabel(0), ageLabel(1), ageLabel(7)], ['posting day', '1 day after posting', '7 days after posting'])
})

test('history: unlimited snapshots, a new one never replaces another, each platform on its own; edits and deletes correct one', () => {
  let card = partial()
  card = { ...card, publications: { ...card.publications, 'ig-reel': posted('2026-12-12') } }
  card = addSnapshot(card, 'tiktok', snap('a', '2026-12-11T09:00', { views: 1000 }))
  card = addSnapshot(card, 'tiktok', snap('b', '2026-12-18T09:00', { views: 9000 }))
  card = addSnapshot(card, 'tiktok', snap('c', '2026-12-14T09:00', { views: 4000 }))
  card = addSnapshot(card, 'ig-reel', snap('r', '2026-12-13T09:00', { views: 300 }))
  assert.deepEqual(snapshotsOf(card, 'tiktok').map((item) => item.id), ['b', 'c', 'a']) // latest capture first
  assert.deepEqual(snapshotsOf(card, 'ig-reel').map((item) => item.id), ['r']) // other platforms untouched
  card = updateSnapshot(card, 'tiktok', { ...snapshotsOf(card, 'tiktok')[1], metrics: { views: 4100 } })
  assert.deepEqual(snapshotsOf(card, 'tiktok').map((item) => item.metrics.views), [9000, 4100, 1000])
  card = deleteSnapshot(card, 'tiktok', 'a')
  assert.deepEqual(snapshotsOf(card, 'tiktok').map((item) => item.id), ['b', 'c'])
  assert.deepEqual(snapshotsOf(card, 'ig-reel').map((item) => item.id), ['r'])
  // Deleting the last one leaves no empty list behind.
  assert.deepEqual(Object.keys(deleteSnapshot(card, 'ig-reel', 'r').analytics), ['tiktok'])
})

test('duplicates: the same capture time, or the same numbers again that day, are refused; editing a snapshot isn’t a duplicate of itself', () => {
  const card = addSnapshot(partial(), 'tiktok', snap('a', '2026-12-11T09:00', { views: 1000, likes: 50 }))
  assert.equal(snapshotProblems(card, 'tiktok', snap('b', '2026-12-11T09:00', { views: 1200 }), { now: NOW })[0].code, 'duplicate')
  assert.equal(snapshotProblems(card, 'tiktok', snap('b', '2026-12-11T21:00', { views: 1000, likes: 50 }), { now: NOW })[0].code, 'duplicate')
  assert.deepEqual(snapshotProblems(card, 'tiktok', snap('b', '2026-12-12T09:00', { views: 1000, likes: 50 }), { now: NOW }), []) // next day: fine
  assert.deepEqual(snapshotProblems(card, 'tiktok', snap('a', '2026-12-11T09:00', { views: 1100, likes: 50 }), { now: NOW, replacing: 'a' }), [])
})

test('missing values stay missing (never zero); bad values are refused or dropped', () => {
  const cleaned = cleanAnalytics({ tiktok: [snap('a', '2026-12-11T09:00', { views: 1000, likes: null, shares: -1, saves: 'lots', reposts: 2.5, skipRate: 140, avgWatch: 12.345 })] })
  assert.deepEqual(cleaned.tiktok[0].metrics, { views: 1000, avgWatch: 12.35 })
  assert.equal('likes' in cleaned.tiktok[0].metrics, false)
  assert.deepEqual(cleanAnalytics({ tiktok: [snap('a', 'yesterday'), snap('', '2026-12-11T09:00')], myspace: [snap('m', '2026-12-11T09:00')] }), {})
  assert.deepEqual(checkMetric(METRIC.views, null), { value: null })
  assert.match(checkMetric(METRIC.views, 1.5).error, /whole number/)
  assert.match(checkMetric(METRIC.nonFollowerPercent, 101).error, /0 to 100/)
  assert.match(checkMetric(METRIC.avgWatch, 90_000).error, /seconds/)
  assert.match(checkMetric(METRIC.likes, -3).error, /negative/)
})

test('calculated rates: each with its denominator; none when a number is missing or the denominator is zero', () => {
  const rates = Object.fromEntries(calculatedRates({ views: 20000, likes: 1000, comments: 100, shares: 300, saves: 600, followersGained: 50, avgWatch: 9, duration: 30 }).map((rate) => [rate.id, rate]))
  assert.deepEqual([rates.engagement_rate.value, rates.save_rate.value, rates.share_rate.value, rates.follower_conversion.value, rates.average_percent_watched.value], [10, 3, 1.5, 0.25, 30])
  assert.equal(rates.engagement_rate.denominator, 'views')
  assert.equal(rates.average_percent_watched.denominator, 'video_duration_seconds')
  assert.match(rates.engagement_rate.formula, /÷ views/)
  const partialRates = Object.fromEntries(calculatedRates({ views: 1000, likes: 40, saves: 10 }).map((rate) => [rate.id, rate]))
  assert.equal(partialRates.engagement_rate.value, null) // comments and shares unknown: not treated as zero
  assert.match(partialRates.engagement_rate.reason, /comments, shares/)
  assert.equal(partialRates.save_rate.value, 1)
  const zero = Object.fromEntries(calculatedRates({ views: 0, saves: 0, avgWatch: 3, duration: 0 }).map((rate) => [rate.id, rate]))
  assert.equal(zero.save_rate.value, null)
  assert.match(zero.save_rate.reason, /Views is 0/)
  assert.equal(zero.average_percent_watched.value, null)
})

test('keeping analytics valid: unposting, a later published date, clearing it or removing the platform are conflicts', () => {
  const card = addSnapshot(partial(), 'tiktok', snap('a', '2026-12-12T09:00'))
  assert.deepEqual(analyticsConflicts(card), [])
  const code = (next) => analyticsConflicts(next).map((item) => item.code)
  assert.deepEqual(code(setPublication(card, 'tiktok', { status: 'scheduled' }, TODAY)), ['not_posted'])
  assert.deepEqual(code(setPublication(card, 'tiktok', { date: '2026-12-13' }, TODAY)), ['published_after_analytics'])
  assert.deepEqual(code(setPublication(card, 'tiktok', { date: '2026-12-11' }, TODAY)), []) // earlier is fine
  assert.deepEqual(code({ ...card, publications: { tiktok: { ...posted('') } } }), ['no_published_date'])
  assert.deepEqual(code(syncPhase({ ...card, platforms: ['ig-reel'] })), ['platform_removed'])
  // Moving a fully posted idea out of the Posted phase would mark its platforms Scheduled: also a conflict.
  const all = { ...card, platforms: ['tiktok'], phase: 'posted' }
  assert.deepEqual(code(applyPhase(all, 'production', TODAY)), ['not_posted'])
  // A platform without analytics can still change freely.
  assert.deepEqual(code(setPublication(card, 'ig-reel', { status: 'scheduled' }, TODAY)), [])
  assert.match(analyticsConflicts(setPublication(card, 'tiktok', { status: 'scheduled' }, TODAY))[0].message, /TikTok has 1 analytics snapshot/)
})

test('the whole-card save check: conflicts, two snapshots at one time, and new snapshots in the future are refused; old ones are left alone', () => {
  const before = addSnapshot(partial(), 'tiktok', snap('a', '2026-12-12T09:00'))
  assert.equal(analyticsSaveProblem(before, before, NOW), '')
  assert.match(analyticsSaveProblem(before, setPublication(before, 'tiktok', { status: 'not-posted' }, TODAY), NOW), /stay Posted/)
  assert.match(analyticsSaveProblem(before, addSnapshot(before, 'tiktok', snap('b', '2026-12-23T09:00')), NOW), /in the future/)
  assert.match(analyticsSaveProblem(before, addSnapshot(before, 'tiktok', snap('b', '2026-12-12T09:00', { views: 5 })), NOW), /same time/)
  // An unchanged snapshot is never re-checked against the clock.
  assert.equal(analyticsSaveProblem(before, before, '2026-12-01T00:00'), '')
})

test('typing numbers in the way platforms show them, and showing them back', () => {
  const read = (key, text) => parseMetricInput(METRIC[key], text)
  assert.deepEqual([read('views', '12,400'), read('views', '12.4K'), read('views', '1.2m'), read('views', ''), read('views', '  ')], [{ value: 12400 }, { value: 12400 }, { value: 1200000 }, { value: null }, { value: null }])
  assert.match(read('views', '12.4567K').error, /whole number/)
  assert.match(read('views', 'abc').error, /12.4K/)
  assert.deepEqual([read('avgWatch', '9.4'), read('avgWatch', '1:05'), read('totalWatch', '2h 5m'), read('totalWatch', '1d 2h'), read('duration', '0:31')], [{ value: 9.4 }, { value: 65 }, { value: 7500 }, { value: 93600 }, { value: 31 }])
  assert.match(read('avgWatch', '1:75').error, /type a number/)
  assert.deepEqual([read('skipRate', '45%'), read('skipRate', '45.5')], [{ value: 45 }, { value: 45.5 }])
  assert.deepEqual([formatMetric(METRIC.views, 18250), formatMetric(METRIC.avgWatch, 9.4), formatMetric(METRIC.totalWatch, 7500), formatMetric(METRIC.skipRate, 45), formatMetric(METRIC.views, undefined)], ['18,250', '9.4s', '2h 05m', '45%', ''])
  // What the edit form shows reads back to exactly the same value.
  for (const [key, value] of [['totalWatch', 7505], ['totalWatch', 65.5], ['avgWatch', 9.4], ['views', 18250], ['skipRate', 12.5]]) {
    assert.deepEqual(parseMetricInput(METRIC[key], metricInputText(METRIC[key], value)), { value }, `${key} ${value}`)
  }
})
