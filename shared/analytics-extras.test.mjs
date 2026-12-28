// The per-post additions (Dec 27): publication time and Reel distribution, analytics scope, the new metrics and rates,
// post age in hours, and production time.
import test from 'node:test'
import assert from 'node:assert/strict'
import { METRIC, ageLabel, analyticsConflicts, calculatedRates, checkMetric, cleanAnalytics, postAge, postAgeHours, sameScope, snapshotProblems } from './analytics.mjs'
import { cleanPublications, publishedAt, setPublication } from './publishing.mjs'
import { cleanCards } from '../server/planner.mjs'

const reel = (publication, analytics = {}) => ({ id: 'r', kind: 'content', title: 'Reel', platforms: ['ig-reel', 'tiktok'], phase: 'scheduled', publications: { 'ig-reel': { status: 'posted', date: '2026-12-20', url: '', verified: true, ...publication } }, analytics })
const snap = (fields) => ({ id: 's', capturedAt: '2026-12-21T09:00', createdAt: '', updatedAt: '', source: 'manual', metrics: { views: 10 }, notes: '', ...fields })

test('publication time and Reel distribution: kept only when valid and where they apply', () => {
  const clean = cleanPublications({ platforms: ['ig-reel', 'tiktok'], publications: {
    'ig-reel': { status: 'posted', date: '2026-12-20', time: '18:30', distribution: 'trial-shared' },
    tiktok: { status: 'posted', date: '2026-12-20', time: '25:00', distribution: 'trial-only' },
  } })
  assert.deepEqual([clean['ig-reel'].time, clean['ig-reel'].distribution], ['18:30', 'trial-shared'])
  assert.equal('time' in clean.tiktok, false) // not a real time
  assert.equal('distribution' in clean.tiktok, false) // only for Instagram Reels
  assert.equal('time' in cleanPublications({ platforms: ['tiktok'], publications: { tiktok: { status: 'scheduled', time: '10:00' } } }).tiktok, false) // no date, no time
  assert.equal(publishedAt(reel({ time: '18:30' }), 'ig-reel'), '2026-12-20T18:30')
  assert.equal(publishedAt(reel({}), 'ig-reel'), '2026-12-20')
  // Clearing the time (an empty value) drops it when saved.
  const cleared = cleanCards([setPublication(reel({ time: '18:30' }), 'ig-reel', { time: '' }, '2026-12-27')])[0]
  assert.equal('time' in cleared.publications['ig-reel'], false)
})

test('post age: hours in the first two days when the time is known, otherwise days', () => {
  const timed = reel({ time: '18:30' })
  assert.equal(postAgeHours(timed, 'ig-reel', '2026-12-20T18:45'), 0)
  assert.equal(postAgeHours(timed, 'ig-reel', '2026-12-21T09:00'), 14)
  assert.equal(postAgeHours(reel({}), 'ig-reel', '2026-12-21T09:00'), null)
  assert.equal(ageLabel(postAge(timed, 'ig-reel', '2026-12-20T18:45'), 0), 'within the first hour')
  assert.equal(ageLabel(1, 14), '14 hours after posting')
  assert.equal(ageLabel(3, 62), '3 days after posting')
  assert.equal(ageLabel(1, null), '1 day after posting')
})

test('capture times can’t be before the publication time, and a later publication time conflicts with existing snapshots', () => {
  const timed = reel({ time: '18:30' })
  const now = { now: '2026-12-27T10:00' }
  assert.equal(snapshotProblems(timed, 'ig-reel', snap({ capturedAt: '2026-12-20T17:00' }), now)[0].code, 'before_publication')
  assert.deepEqual(snapshotProblems(timed, 'ig-reel', snap({ capturedAt: '2026-12-20T19:00' }), now), [])
  const withSnapshot = reel({ time: '20:00' }, { 'ig-reel': [snap({ capturedAt: '2026-12-20T19:00' })] })
  assert.equal(analyticsConflicts(withSnapshot)[0].code, 'published_after_analytics')
  assert.deepEqual(analyticsConflicts(reel({ time: '18:00' }, { 'ig-reel': [snap({ capturedAt: '2026-12-20T19:00' })] })), [])
})

test('scope: Instagram only, kept on Instagram snapshots, refused elsewhere, and never compared across scopes', () => {
  const now = { now: '2026-12-27T10:00' }
  assert.deepEqual(snapshotProblems(reel({}), 'ig-reel', snap({ scope: 'facebook-instagram' }), now), [])
  const tiktokCard = { ...reel({}), publications: { tiktok: { status: 'posted', date: '2026-12-20', url: '', verified: true } } }
  assert.equal(snapshotProblems(tiktokCard, 'tiktok', snap({ scope: 'instagram' }), now)[0].code, 'not_applicable')
  const cleaned = cleanAnalytics({ 'ig-reel': [snap({ scope: 'instagram' })], tiktok: [snap({ id: 't', scope: 'instagram' })], 'ig-post': [snap({ id: 'p', scope: 'nonsense' })] })
  assert.deepEqual([cleaned['ig-reel'][0].scope, 'scope' in cleaned.tiktok[0], 'scope' in cleaned['ig-post'][0]], ['instagram', false, false])
  assert.equal(sameScope({ scope: 'instagram' }, { scope: 'instagram' }), true)
  assert.equal(sameScope({ scope: 'instagram' }, { scope: 'facebook-instagram' }), false)
  assert.equal(sameScope({}, {}), true)
})

test('new metrics are optional and checked like the others', () => {
  assert.deepEqual(checkMetric(METRIC.retention3s, 64.5), { value: 64.5 })
  assert.match(checkMetric(METRIC.completionRate, 120).error, /0 to 100/)
  assert.match(checkMetric(METRIC.linkClicks, 2.5).error, /whole number/)
  assert.deepEqual(checkMetric(METRIC.linkClicks, null), { value: null })
})

test('engagement rate by reach and utility actions per 1,000 views, with missing numbers explained', () => {
  const rate = (metrics, id) => calculatedRates(metrics).find((r) => r.id === id)
  const full = { views: 20000, reach: 12000, likes: 900, comments: 60, shares: 140, saves: 400 }
  assert.deepEqual([rate(full, 'engagement_rate_by_reach').value, rate(full, 'engagement_rate_by_reach').unit], [12.5, 'percent'])
  assert.deepEqual([rate(full, 'utility_actions_per_1000').value, rate(full, 'utility_actions_per_1000').unit], [27, 'per_1000_views'])
  assert.equal(rate(full, 'engagement_rate').value, 7.5) // the existing rate, by views, unchanged
  const noReach = rate({ ...full, reach: undefined }, 'engagement_rate_by_reach')
  assert.deepEqual([noReach.value, noReach.reason], [null, 'Needs unique viewers / accounts reached.'])
  assert.match(rate({ views: 0, saves: 1, shares: 1 }, 'utility_actions_per_1000').reason, /Views is 0/)
})

test('production time: kept on ideas when it’s a sensible number of hours', () => {
  const [ok, bad, none] = cleanCards([
    { id: 'a', kind: 'content', title: 'A', productionHours: 3.456 },
    { id: 'b', kind: 'content', title: 'B', productionHours: -2 },
    { id: 'c', kind: 'content', title: 'C' },
  ])
  assert.equal(ok.productionHours, 3.46)
  assert.equal('productionHours' in bad, false)
  assert.equal('productionHours' in none, false)
})
