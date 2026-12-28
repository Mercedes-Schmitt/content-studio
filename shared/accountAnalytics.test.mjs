// Account analytics snapshots: the rules shared by the website, its save check and the API.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  accountSnapshotProblems, accountSnapshotSaveProblem, accountSnapshotsOf, addAccountSnapshot, cleanAccountSnapshots, metricsFor, periodDays,
  periodLabel, periodStartFor, updateAccountSnapshot,
} from './accountAnalytics.mjs'
import { cleanCards } from '../server/planner.mjs'

const NOW = '2026-12-28T10:00'
const account = (id, platform, snapshots = []) => ({ id, kind: 'account', title: id, platform, handle: id, snapshots })
const snap = (id, capturedAt, metrics, extra = {}) => ({ id, capturedAt, periodStart: '2026-12-21', periodEnd: '2026-12-27', createdAt: '2026-12-28T02:00:00Z', updatedAt: '', source: 'manual', metrics, notes: '', ...extra })
const codes = (problems) => problems.map((item) => item.code)

test('each platform has its own metrics and labels', () => {
  assert.deepEqual(metricsFor('youtube').map((m) => m.key), ['followers', 'followersGained', 'followersLost', 'views', 'reach', 'likes', 'comments', 'shares', 'watchTime', 'returningViewers', 'linkClicks'])
  assert.ok(metricsFor('instagram').some((m) => m.key === 'saves' && m.availability === 'legacy')) // by content type now
  assert.ok(metricsFor('tiktok').some((m) => m.key === 'saves' && m.availability === 'legacy')) // TikTok's overview doesn't show saves
  assert.ok(!metricsFor('youtube').some((m) => m.key === 'profileVisits'))
  assert.equal(metricsFor('youtube')[0].label, 'Total subscribers')
  assert.equal(metricsFor('instagram')[0].label, 'Total followers')
})

test('stored snapshots keep only real values and the platform’s metrics; oldest capture first', () => {
  const list = cleanAccountSnapshots([
    snap('b', '2026-12-28T09:00', { followers: 1200, views: '', likes: null, saves: 4, profileVisits: 0 }),
    snap('a', '2026-12-21T09:00', { followers: 1100 }),
    { id: 'bad', capturedAt: 'yesterday' },
  ], 'youtube')
  assert.deepEqual(list.map((item) => item.id), ['a', 'b'])
  assert.deepEqual(list[1].metrics, { followers: 1200 }) // blank and null are unknown; YouTube has no saves or profile visits
  const ig = cleanAccountSnapshots([snap('c', '2026-12-28T09:00', { profileVisits: 0, saves: 4 })], 'instagram')
  assert.deepEqual(ig[0].metrics, { profileVisits: 0, saves: 4 }) // a real zero is kept
})

test('the capture time and the reporting period are checked', () => {
  const acc = account('ig', 'instagram')
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T11:00', { followers: 1 }), { now: NOW })), ['future_date'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { views: 5 }, { periodStart: '', periodEnd: '' }), { now: NOW })), ['period_required'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { followers: 900 }, { periodStart: '', periodEnd: '' }), { now: NOW })), []) // a total alone needs no period
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { views: 5 }, { periodEnd: '' }), { now: NOW })), ['incomplete_period'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { views: 5 }, { periodStart: '2026-12-27', periodEnd: '2026-12-20' }), { now: NOW })), ['invalid_period'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-26T09:00', { views: 5 }), { now: NOW })), ['period_after_capture'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', {}), { now: NOW })), ['empty'])
  assert.deepEqual(codes(accountSnapshotProblems(account('yt', 'youtube'), snap('x', '2026-12-28T09:00', { saves: 3 }), { now: NOW })), ['not_available'])
})

test('history is kept: adding never replaces, duplicates are refused, a correction keeps the same id', () => {
  let acc = account('ig', 'instagram')
  acc = addAccountSnapshot(acc, snap('s1', '2026-12-21T09:00', { followers: 1000 }, { periodStart: '', periodEnd: '' }))
  acc = addAccountSnapshot(acc, snap('s2', '2026-12-28T09:00', { followers: 1080, followersGained: 95, followersLost: 15, views: 20400 }))
  assert.deepEqual(accountSnapshotsOf(acc).map((item) => item.id), ['s2', 's1'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('s3', '2026-12-28T09:00', { followers: 2 }), { now: NOW })), ['duplicate'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('s3', '2026-12-28T08:00', { followers: 1080, followersGained: 95, followersLost: 15, views: 20400 }), { now: NOW })), ['duplicate'])
  const fixed = { ...acc.snapshots[1], metrics: { ...acc.snapshots[1].metrics, views: 21400 } }
  assert.deepEqual(accountSnapshotProblems(acc, fixed, { now: NOW, replacing: 's2' }), [])
  acc = updateAccountSnapshot(acc, fixed)
  assert.equal(acc.snapshots.length, 2)
  assert.equal(acc.snapshots.find((item) => item.id === 's2').metrics.views, 21400)
})

test('several accounts keep separate histories, even with the same capture time', () => {
  const cards = cleanCards([
    account('a', 'instagram', [snap('s', '2026-12-28T09:00', { followers: 1000 })]),
    account('b', 'instagram', [snap('s', '2026-12-28T09:00', { followers: 5000 })]),
  ])
  assert.deepEqual(cards.map((card) => card.snapshots[0].metrics.followers), [1000, 5000])
  assert.deepEqual(accountSnapshotProblems(cards[1], snap('t', '2026-12-28T08:00', { followers: 1000 }), { now: NOW }), [])
})

test('website saves: no two snapshots at the same time, and nothing new captured in the future', () => {
  const before = account('ig', 'instagram', [snap('s1', '2026-12-21T09:00', { followers: 1 })])
  assert.match(accountSnapshotSaveProblem(before, { ...before, snapshots: [...before.snapshots, snap('s2', '2026-12-21T09:00', { followers: 2 })] }, NOW), /same time/)
  assert.match(accountSnapshotSaveProblem(before, { ...before, snapshots: [...before.snapshots, snap('s2', '2026-12-29T09:00', { followers: 2 })] }, NOW), /future/)
  assert.equal(accountSnapshotSaveProblem(before, { ...before, snapshots: [...before.snapshots, snap('s2', '2026-12-28T09:00', { followers: 2 })] }, NOW), '')
})

test('reporting periods: days counted with both ends, presets end on the capture date', () => {
  assert.equal(periodDays('2026-12-22', '2026-12-28'), 7)
  assert.equal(periodStartFor('2026-12-28', 7), '2026-12-22')
  assert.equal(periodStartFor('2026-03-01', 28), '2026-02-02')
  assert.equal(periodLabel('2026-12-22', '2026-12-28'), '7 days: Dec 22 – Dec 28')
  assert.equal(periodDays('', '2026-12-28'), null)
})

test('Instagram interactions are asked for per content type, not as account totals; values already saved are kept', async () => {
  const { inputMetricsFor } = await import('./accountAnalytics.mjs')
  const asked = (platform, existing) => inputMetricsFor(platform, existing).map((m) => m.key)
  for (const key of ['likes', 'comments', 'shares', 'reposts', 'replies']) assert.ok(!asked('instagram').includes(key), `${key} isn't asked for on Instagram`)
  assert.ok(!asked('instagram').includes('saves')) // by content type too
  assert.ok(asked('instagram', { likes: 40 }).includes('likes')) // a snapshot that has it can still be corrected
  assert.ok(asked('tiktok').includes('likes') && !asked('tiktok').includes('reposts'))
  const [kept] = cleanAccountSnapshots([snap('old', '2026-12-28T09:00', { likes: 40, replies: 3 })], 'instagram')
  assert.deepEqual(kept.metrics, { likes: 40, replies: 3 })
})

test('audience and content cards differ by platform and are checked', async () => {
  const { breakdownsFor, checkBreakdown, cleanBreakdowns, inputBreakdownsFor } = await import('./accountAnalytics.mjs')
  assert.deepEqual(breakdownsFor('instagram').map((c) => c.key), ['activeTimes', 'topCountries', 'topCities', 'ageRanges', 'gender', 'viewsByContentType', 'interactionsByContentType'])
  assert.deepEqual(inputBreakdownsFor('tiktok').map((c) => c.key), ['trafficSources', 'searchQueries', 'viewerGender', 'viewerAge', 'viewerCountries', 'viewerActiveTimes', 'followerGender', 'followerAge', 'followerCountries', 'followerActiveTimes'])
  assert.deepEqual(breakdownsFor('youtube').find((c) => c.key === 'viewsByContentType').options.map((o) => o.id), ['videos', 'shorts', 'live', 'posts'])
  // Views by content type: Instagram gives follower and non-follower counts; YouTube gives percentages.
  const igViews = breakdownsFor('instagram').find((c) => c.key === 'viewsByContentType')
  assert.equal(igViews.kind, 'matrix')
  assert.deepEqual(checkBreakdown(igViews, { reels: { followers: 1200, non_followers: 8400 } }).value, { reels: { followers: 1200, non_followers: 8400 } })
  assert.match(checkBreakdown(igViews, { reels: 71 }).error, /needs counts/)
  assert.deepEqual(checkBreakdown(breakdownsFor('youtube').find((c) => c.key === 'viewsByContentType'), { shorts: 70, videos: 30 }).value, { videos: 30, shorts: 70 })
  // Instagram doesn't give watch time or returning viewers.
  const { inputMetricsFor } = await import('./accountAnalytics.mjs')
  assert.ok(!inputMetricsFor('instagram').some((m) => ['watchTime', 'returningViewers'].includes(m.key)))
  assert.deepEqual(inputMetricsFor('youtube').map((m) => m.label), ['Views', 'Likes', 'Shares']) // YouTube's view: only what YouTube gives
  const card = (platform, key) => breakdownsFor(platform).find((c) => c.key === key)
  // Shares: known options only, percentages, never more than 100% together; blanks are left out.
  assert.deepEqual(checkBreakdown(card('instagram', 'gender'), { women: 61.5, men: 37, other: '' }).value, { women: 61.5, men: 37 })
  assert.match(checkBreakdown(card('instagram', 'gender'), { women: 70, men: 40 }).error, /more than 100%/)
  assert.match(checkBreakdown(card('instagram', 'gender'), { nonbinary: 5 }).error, /unknown option/)
  assert.equal(checkBreakdown(card('instagram', 'gender'), {}).value, null)
  // Ranked lists: names needed, no repeats, at most 10.
  assert.deepEqual(checkBreakdown(card('instagram', 'topCountries'), [{ name: ' Singapore ', percent: 22.4 }, { name: '', percent: '' }, { name: 'Spain', percent: null }]).value, [{ name: 'Singapore', percent: 22.4 }, { name: 'Spain', percent: null }])
  assert.match(checkBreakdown(card('instagram', 'topCountries'), [{ name: 'Spain', percent: 5 }, { name: 'spain', percent: 4 }]).error, /twice/)
  assert.match(checkBreakdown(card('instagram', 'topCountries'), [{ name: '', percent: 5 }]).error, /needs a name/)
  // Active times, like Instagram: the listed time zone, day + time ranges, and optional 8-bar histograms per day.
  const times = card('instagram', 'activeTimes')
  assert.deepEqual(checkBreakdown(times, { utcOffset: '+08:00', peaks: [{ days: ['thu', 'tue', 'wed'], from: 3, to: 6 }, { days: ['sun'], from: 21, to: 24 }, { days: [], from: '', to: '' }], levels: { sun: [80, 81, 82, 77, 50, 22, 23, 64], mon: [null, null, null, null, null, null, null, null] } }).value,
    { utcOffset: '+08:00', peaks: [{ days: ['tue', 'wed', 'thu'], from: 3, to: 6 }, { days: ['sun'], from: 21, to: 24 }], levels: { sun: [80, 81, 82, 77, 50, 22, 23, 64] } })
  assert.match(checkBreakdown(times, { utcOffset: '+08:15', peaks: [] }).error, /time zone/)
  assert.match(checkBreakdown(times, { peaks: [{ days: ['tue'], from: 6, to: 3 }] }).error, /3 AM is before 6 AM/)
  assert.match(checkBreakdown(times, { peaks: [{ days: ['tue'], from: 3, to: 6 }, { days: ['tue', 'fri'], from: 5, to: 9 }] }).error, /overlap on Tue/)
  assert.deepEqual(checkBreakdown(times, { peaks: [{ days: ['tue'], from: 3, to: 6 }, { days: ['tue'], from: 6, to: 9 }] }).value.peaks.length, 2) // back to back is fine
  assert.match(checkBreakdown(times, { peaks: [{ days: [], from: 3, to: 6 }] }).error, /pick the days/)
  assert.match(checkBreakdown(times, { peaks: [], levels: { sun: [1, 2, 3] } }).error, /8 bars/)
  assert.deepEqual(checkBreakdown(times, { peaks: [], levels: { sun: [1240, 980, 0, 4, 5, 6, 7, 12000] } }).value.levels.sun, [1240, 980, 0, 4, 5, 6, 7, 12000]) // raw numbers, as the app shows them
  assert.match(checkBreakdown(times, { peaks: [], levels: { sun: [1, 2, 3, 4, 5, 6, 7, 1.5] } }).error, /whole number/)
  // The earlier shape (days with single hours) still reads.
  assert.deepEqual(checkBreakdown(times, [{ days: ['sat'], hours: [18] }]).value, { peaks: [{ days: ['sat'], from: 18, to: 19 }] })
  // Interactions by content type: whole-number counts per content type and interaction.
  assert.deepEqual(checkBreakdown(card('instagram', 'interactionsByContentType'), { reels: { likes: 1200, comments: 40, saves: '' }, stories: { replies: 9 }, posts: null }).value, { reels: { likes: 1200, comments: 40 }, stories: { replies: 9 } })
  assert.match(checkBreakdown(card('instagram', 'interactionsByContentType'), { reels: { views: 5 } }).error, /unknown column/)
  assert.match(checkBreakdown(card('instagram', 'interactionsByContentType'), { reels: { replies: 5 } }).error, /replies are only for stories/)
  assert.match(checkBreakdown(card('instagram', 'interactionsByContentType'), { reels: { likes: 1.5 } }).error, /whole number/)
  // Stored: only the platform's cards.
  assert.deepEqual(Object.keys(cleanBreakdowns({ gender: { women: 50 }, interactionsByContentType: { reels: { likes: 80 } }, topLanguages: [{ name: 'English', percent: 70 }] }, 'tiktok')), ['topLanguages', 'gender']) // saved before the TikTok view: kept
})

test('top countries and cities only take real places from the list', async () => {
  const { breakdownsFor, checkBreakdown, cleanBreakdowns } = await import('./accountAnalytics.mjs')
  const { COUNTRIES, CITIES } = await import('./places.mjs')
  const card = (key) => breakdownsFor('instagram').find((c) => c.key === key)
  assert.deepEqual(checkBreakdown(card('topCountries'), [{ name: 'spain', percent: 18 }, { name: 'Singapore', percent: 30 }]).value, [{ name: 'Spain', percent: 18 }, { name: 'Singapore', percent: 30 }])
  assert.match(checkBreakdown(card('topCountries'), [{ name: 'Spian', percent: 18 }]).error, /“Spian” isn’t a country on the list/)
  assert.deepEqual(checkBreakdown(card('topCities'), [{ name: 'madrid, spain', percent: 6 }, { name: 'Singapore', percent: 30 }]).value, [{ name: 'Madrid, Spain', percent: 6 }, { name: 'Singapore, Singapore', percent: 30 }])
  assert.match(checkBreakdown(card('topCities'), [{ name: 'Valencia', percent: 4 }]).error, /isn’t a city on the list/) // Spain or Venezuela: pick one
  assert.match(checkBreakdown(card('topCities'), [{ name: 'Atlantis', percent: 4 }]).error, /isn’t a city on the list/)
  // Stored before the lists: kept as it was, not dropped.
  assert.deepEqual(cleanBreakdowns({ topCities: [{ name: 'Old Town', percent: 3 }] }, 'instagram').topCities, [{ name: 'Old Town', percent: 3 }])
  // Every city's country is a real country, and nothing is listed twice.
  for (const city of CITIES) assert.ok(COUNTRIES.includes(city.slice(city.lastIndexOf(', ') + 2)), city)
  assert.equal(new Set(CITIES).size, CITIES.length)
  assert.equal(new Set(COUNTRIES).size, COUNTRIES.length)
})

test('TikTok snapshot view: Overview, Viewers and Followers, with its own numbers and cards', async () => {
  const { PLATFORM_SECTIONS, breakdownsFor, checkBreakdown, formatAccountMetric, inputBreakdownsFor, inputMetricsFor, parseAccountMetricInput, sectionOf } = await import('./accountAnalytics.mjs')
  assert.deepEqual(PLATFORM_SECTIONS.tiktok.map((s) => s.id), ['overview', 'viewers', 'followers'])
  const metrics = inputMetricsFor('tiktok')
  const bySection = (id) => metrics.filter((m) => sectionOf(m, 'tiktok') === id).map((m) => m.label)
  assert.deepEqual(bySection('overview'), ['Post views', 'Profile views', 'Likes', 'Comments', 'Shares', 'Est. rewards (USD)'])
  assert.deepEqual(bySection('viewers'), ['Total viewers', 'New viewers'])
  assert.deepEqual(bySection('followers'), ['Total followers', 'Net followers'])
  const cards = inputBreakdownsFor('tiktok')
  assert.deepEqual(cards.filter((c) => sectionOf(c, 'tiktok') === 'overview').map((c) => c.label), ['Traffic sources', 'Search queries'])
  assert.deepEqual(cards.find((c) => c.key === 'viewerAge').options.map((o) => o.id), ['18-24', '25-34', '35-44', '45-54', '55+'])
  assert.deepEqual(cards.find((c) => c.key === 'trafficSources').options.map((o) => o.label), ['For You', 'Search', 'Personal profile', 'Following', 'Sound'])
  // Search queries are free text with percentages; locations are real countries only.
  assert.deepEqual(checkBreakdown(cards.find((c) => c.key === 'searchQueries'), [{ name: 'akihabara japan', percent: 6.3 }, { name: 'lululemon japan', percent: 4.2 }]).value, [{ name: 'akihabara japan', percent: 6.3 }, { name: 'lululemon japan', percent: 4.2 }])
  assert.match(checkBreakdown(cards.find((c) => c.key === 'viewerCountries'), [{ name: 'Japn', percent: 30 }]).error, /isn’t a country/)
  // Net followers can be below zero; rewards are dollars.
  const net = metrics.find((m) => m.key === 'netFollowers')
  const rewards = metrics.find((m) => m.key === 'rewards')
  assert.deepEqual([parseAccountMetricInput(net, '-3').value, parseAccountMetricInput(net, '+1.2K').value, parseAccountMetricInput(net, 'lots').error !== undefined], [-3, 1200, true])
  assert.deepEqual([parseAccountMetricInput(rewards, '$12.40').value, parseAccountMetricInput(rewards, '-1').error !== undefined], [12.4, true])
  assert.deepEqual([formatAccountMetric(net, -3), formatAccountMetric(net, 25), formatAccountMetric(rewards, 1234.5)], ['−3', '+25', '$1,234.50'])
  // Most active times: quarter-hour peaks across the week, optional 24 hourly bars.
  const clock = breakdownsFor('tiktok').find((c) => c.key === 'viewerActiveTimes')
  assert.deepEqual(checkBreakdown(clock, { utcOffset: '+08:00', peaks: [{ from: '20:15', to: '21:00' }, { from: '12:00', to: '12:45' }, { from: '', to: '' }] }).value,
    { utcOffset: '+08:00', peaks: [{ from: '12:00', to: '12:45' }, { from: '20:15', to: '21:00' }] })
  assert.match(checkBreakdown(clock, { peaks: [{ from: '20:10', to: '21:00' }] }).error, /quarter hour/)
  assert.match(checkBreakdown(clock, { peaks: [{ from: '21:00', to: '20:00' }] }).error, /8:00 PM is before 9:00 PM/)
  assert.match(checkBreakdown(clock, { peaks: [{ from: '20:00', to: '21:00' }, { from: '20:30', to: '22:00' }] }).error, /overlap/)
  assert.equal(checkBreakdown(clock, { peaks: [], levels: Array.from({ length: 24 }, (_, h) => (h === 21 ? 3400 : 400)) }).value.levels[21], 3400) // raw numbers, not percentages
  assert.match(checkBreakdown(clock, { peaks: [], levels: [1, 2] }).error, /24 hourly bars/)
})

test('YouTube snapshot view: views, likes and shares; audience by age, gender and country', async () => {
  const { inputBreakdownsFor, inputMetricsFor, checkBreakdown, cleanAccountSnapshots: clean } = await import('./accountAnalytics.mjs')
  assert.deepEqual(inputMetricsFor('youtube').map((m) => m.key), ['views', 'likes', 'shares'])
  const cards = inputBreakdownsFor('youtube')
  assert.deepEqual(cards.map((c) => c.label), ['Geography (countries)', 'Age ranges', 'Gender'])
  const age = cards.find((c) => c.key === 'ageRanges')
  assert.deepEqual(age.options.map((o) => o.id), ['18-24', '25-34', '35-44'])
  assert.match(checkBreakdown(age, { '45-54': 10 }).error, /unknown option/)
  assert.match(checkBreakdown(cards.find((c) => c.key === 'topCountries'), [{ name: 'Atlantis', percent: 5 }]).error, /isn’t a country/)
  // Subscribers saved before stay.
  assert.deepEqual(clean([{ id: 's', capturedAt: '2026-12-20T09:00', metrics: { followers: 900, views: 50 } }], 'youtube')[0].metrics, { followers: 900, views: 50 })
})

test('Florida cities you need are on the list', async () => {
  const { findCity } = await import('./places.mjs')
  assert.equal(findCity('tallahassee, united states'), 'Tallahassee, United States')
  assert.equal(findCity('Riviera Beach, United States'), 'Riviera Beach, United States')
  assert.equal(findCity('West Palm Beach, United States'), 'West Palm Beach, United States')
  const { breakdownsFor, checkBreakdown } = await import('./accountAnalytics.mjs')
  const cities = breakdownsFor('instagram').find((c) => c.key === 'topCities')
  assert.deepEqual(checkBreakdown(cities, [{ name: 'Tallahassee', percent: 3 }, { name: 'West Palm Beach', percent: 2 }]).value, [{ name: 'Tallahassee, United States', percent: 3 }, { name: 'West Palm Beach, United States', percent: 2 }])
})
