// The dashboard's numbers (shared/dashboard.mjs), from plain cards. Dates are fixed, so nothing depends on today.
import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboard, nextStep, pillarSpread } from '../shared/dashboard.mjs'
import { addDays, inDays, localToday } from '../shared/dates.mjs'
import { POSTING_GOALS } from '../shared/dashboardSettings.mjs'

const TODAY = '2026-12-22'
const idea = (id, fields = {}) => ({ id, kind: 'content', title: `Idea ${id}`, phase: 'concept', priority: 'medium', platforms: [], types: [], footage: '', script: '', caption: '', music: '', postDate: '', ...fields })
const series = (id, title) => ({ id, kind: 'series', title })
const run = (cards, today = TODAY, extra = {}) => dashboard(cards, { today, ...extra })
const ids = (list) => list.map((item) => (item.card || item).id)

test('summary: posted versus unpublished, high priority, and multi-platform ideas counted once', () => {
  const { summary } = run([
    idea('p1', { phase: 'posted', platforms: ['ig-reel', 'tiktok', 'blog'] }),
    idea('p2', { phase: 'posted', platforms: ['ig-reel'] }),
    idea('p3', { phase: 'posted' }),
    idea('o1', { priority: 'high' }),
    idea('o2', { priority: 'high', phase: 'scheduled' }), // scheduled is not posted: still open
    idea('o3', { priority: 'low', phase: 'production' }),
    { id: 'seo', kind: 'seo', title: 'SEO', priority: 'high' },
    series('s', 'Series'),
  ])
  assert.equal(summary.published.total, 3)
  assert.deepEqual(summary.published.byPlatform.map((row) => [row.id, row.count]), [['tiktok', 1], ['ig-reel', 2], ['blog', 1]])
  assert.equal(summary.published.noPlatform, 1)
  assert.deepEqual(summary.open, { total: 3, high: 2 })
})

test('due within 7 days: today through 6 days ahead, unpublished only, with how many are scheduled', () => {
  const { summary } = run([
    idea('today', { postDate: TODAY }),
    idea('day6', { postDate: '2026-12-28', phase: 'scheduled' }),
    idea('day7', { postDate: '2026-12-29' }), // the 8th day: outside
    idea('yesterday', { postDate: '2026-12-21' }), // overdue, not "due within"
    idea('posted', { postDate: '2026-12-23', phase: 'posted' }),
    idea('undated'),
  ])
  assert.deepEqual([summary.due.total, summary.due.scheduled], [2, 1])
})

test('footage captured: unpublished ideas marked Filmed only', () => {
  const { summary } = run([
    idea('a', { footage: 'filmed' }), idea('b', { footage: 'filmed', phase: 'scheduled' }), idea('c', { footage: 'filmed', phase: 'posted' }),
    idea('d', { footage: 'partial' }), idea('e', { footage: 'not-required' }), idea('f'),
  ])
  assert.equal(summary.footage.filmed, 2)
})

test('what to work on next: overdue first, then the next 7 days, by date, priority and backlog rank; posted left out', () => {
  const { next } = run([
    idea('later', { postDate: '2026-12-30' }), // beyond 7 days
    idea('due-low', { postDate: '2026-12-24', priority: 'low' }),
    idea('due-high', { postDate: '2026-12-24', priority: 'high' }),
    idea('due-rank2', { postDate: '2026-12-25', rank: 2000 }),
    idea('due-rank1', { postDate: '2026-12-25', rank: 1000 }),
    idea('overdue', { postDate: '2026-12-01' }),
    idea('overdue-scheduled', { postDate: '2026-12-20', phase: 'scheduled' }),
    idea('posted', { postDate: '2026-12-23', phase: 'posted' }),
    idea('no-date'),
  ])
  assert.deepEqual(ids(next.items), ['overdue', 'overdue-scheduled', 'due-high', 'due-low', 'due-rank1', 'due-rank2'])
  assert.deepEqual(next.items.map((item) => item.overdue), [true, true, false, false, false, false])
  assert.equal(next.overdue, 2)
  assert.equal(next.items[1].step.label, 'Scheduled') // a scheduled idea isn't shown as more work
})

test('what to work on next: several ideas on one date, and a link past the first 8', () => {
  const cards = Array.from({ length: 11 }, (_, i) => idea(`same-${String(i).padStart(2, '0')}`, { postDate: '2026-12-23' }))
  const { next } = run(cards)
  assert.equal(next.items.length, 8)
  assert.equal(next.more, 3)
  assert.ok(next.items.every((item) => item.card.postDate === '2026-12-23'))
})

test('next step: follows script, footage and caption in order, by content type, without changing the idea', () => {
  const step = (fields) => nextStep(idea('x', fields)).label
  assert.equal(step({ phase: 'scheduled', footage: 'not-filmed' }), 'Scheduled')
  assert.equal(step({ types: ['voiceover'], footage: 'filmed' }), 'Develop') // needs a script
  assert.equal(step({ types: [], footage: 'filmed' }), 'Develop') // type unknown: not called ready
  assert.equal(step({ types: ['photo'], footage: 'not-filmed' }), 'Film') // a carousel needs no script
  assert.equal(step({ types: ['music-edit'], music: 'Song', footage: 'partial' }), 'Complete filming')
  assert.equal(step({ types: ['music-edit'], footage: 'filmed' }), 'Develop') // a music edit needs its music
  assert.equal(step({ types: ['photo'] }), 'Check footage')
  assert.equal(step({ types: ['voiceover'], script: 'Script', footage: 'filmed', phase: 'script' }), 'Edit')
  assert.equal(step({ types: ['photo'], footage: 'not-required', phase: 'concept' }), 'Edit')
  assert.equal(step({ types: ['voiceover'], script: 'Script', footage: 'filmed', phase: 'production' }), 'Complete caption')
  assert.equal(step({ types: ['voiceover'], script: 'Script', footage: 'filmed', phase: 'production', caption: 'Caption' }), 'Finalize')
  // Blog posts have no footage: outline, then the article draft.
  assert.equal(step({ platforms: ['blog'] }), 'Develop')
  assert.equal(step({ platforms: ['blog'], script: 'Outline', phase: 'production' }), 'Complete article draft')
  assert.equal(step({ platforms: ['blog'], script: 'Outline', caption: 'Draft', phase: 'production' }), 'Finalize')
  const card = idea('y', { types: ['voiceover'] })
  const before = JSON.stringify(card)
  nextStep(card)
  assert.equal(JSON.stringify(card), before)
})

test('content balance: every pillar with zeros, Unclassified, shares of the chosen group, and nothing divides by zero', () => {
  const spread = pillarSpread([idea('a', { pillar: 'humor' }), idea('b', { pillar: 'humor' }), idea('c', { pillar: 'educational' }), idea('d')])
  assert.deepEqual(spread.rows.map((row) => [row.id, row.count, row.percent]), [
    ['educational', 1, 25], ['inspirational', 0, 0], ['storytelling', 0, 0], ['humor', 2, 50], ['practical', 0, 0], ['lifestyle', 0, 0], ['none', 1, 25],
  ])
  assert.deepEqual(ids(spread.rows.find((row) => row.id === 'humor').ideas), ['a', 'b'])
  const empty = pillarSpread([])
  assert.equal(empty.total, 0)
  assert.ok(empty.rows.every((row) => row.count === 0 && row.percent === 0))
})

test('content balance: last 30 days (inclusive), all time and backlog; undated posted ideas only in all time', () => {
  const { balance } = run([
    idea('in-today', { phase: 'posted', pillar: 'humor', postDate: TODAY }),
    idea('in-day30', { phase: 'posted', pillar: 'humor', postDate: '2026-11-23' }), // 29 days ago: the 30th day
    idea('out-day31', { phase: 'posted', pillar: 'lifestyle', postDate: '2026-11-22' }),
    idea('undated', { phase: 'posted', pillar: 'lifestyle' }),
    idea('open', { pillar: 'practical' }),
    idea('scheduled', { phase: 'scheduled', postDate: TODAY }),
  ])
  assert.equal(balance.recent.total, 2)
  assert.equal(balance.recent.undated, 1)
  assert.equal(balance.recent.rows.find((row) => row.id === 'humor').percent, 100)
  assert.equal(balance.all.total, 4)
  assert.equal(balance.all.rows.find((row) => row.id === 'lifestyle').count, 2)
  assert.equal(balance.backlog.total, 2)
  assert.deepEqual(balance.backlog.rows.filter((row) => row.count).map((row) => row.id), ['practical', 'none'])
})

test('posting rhythm: Posted ideas in the last 7 days by platform; planned and scheduled posts never count; over the range is fine', () => {
  const goals = [{ id: 'reels', label: 'Reels', platform: 'ig-reel', min: 2, max: 3 }, { id: 'photos', label: 'Photos', platform: 'ig-post', min: 1, max: 2 }]
  const posted = (id, postDate, platforms) => idea(id, { phase: 'posted', postDate, platforms })
  const { rhythm } = run([
    posted('r1', TODAY, ['ig-reel', 'tiktok']),
    posted('r2', '2026-12-16', ['ig-reel']), // 6 days ago: the 7th day
    posted('r3', '2026-12-15', ['ig-reel']), // 7 days ago: outside
    posted('r4', '2026-12-20', ['ig-reel']),
    posted('r5', '2026-12-21', ['ig-reel']),
    idea('planned', { phase: 'scheduled', postDate: TODAY, platforms: ['ig-post'] }),
    idea('undated', { phase: 'posted', platforms: ['ig-post'] }),
  ], TODAY, { goals })
  assert.deepEqual(rhythm.map((goal) => [goal.id, goal.count, goal.reached, goal.over]), [['reels', 4, true, true], ['photos', 0, false, false]])
  // The real settings: Instagram Reels 2-3 and photos 1-2, by platform id.
  assert.deepEqual(POSTING_GOALS.map((goal) => [goal.platform, goal.min, goal.max]), [['ig-reel', 2, 3], ['ig-post', 1, 2]])
})

test('top of the backlog: the five highest by manual rank, posted left out, unranked and tied ideas in a fixed order', () => {
  const { backlog } = run([
    idea('r3', { rank: 3000 }), idea('r1', { rank: 1000 }), idea('posted', { rank: 500, phase: 'posted' }),
    idea('tie-b', { rank: 2000 }), idea('tie-a', { rank: 2000 }),
    idea('unranked-high', { priority: 'high' }), idea('unranked-low', { priority: 'low' }),
  ])
  assert.deepEqual(ids(backlog), ['r1', 'tie-a', 'tie-b', 'r3', 'unranked-high'])
  // The same rank # as the Idea Bank, which numbers every idea (posted ones too).
  assert.deepEqual(backlog.map((item) => item.rank), [2, 3, 4, 5, 6])
})

test('series: every series, empty ones too, with posted and in-progress ideas counted once each', () => {
  const { series: rows } = run([
    series('s1', 'Japan by train'), series('s2', 'Empty series'),
    idea('a', { seriesId: 's1', phase: 'posted', platforms: ['tiktok', 'ig-reel'] }), idea('b', { seriesId: 's1' }), idea('c', { seriesId: 's1', phase: 'scheduled' }),
    idea('d'),
  ])
  assert.deepEqual(rows.map((row) => [row.name, row.posted, row.open]), [['Empty series', 0, 0], ['Japan by train', 1, 2]])
})

test('pipeline: four phases with zeros, posted left out, adding up to the open ideas', () => {
  const data = run([idea('a'), idea('b'), idea('c', { phase: 'production' }), idea('d', { phase: 'scheduled' }), idea('e', { phase: 'posted' })])
  assert.deepEqual(data.pipeline.map((phase) => [phase.id, phase.count]), [['concept', 2], ['script', 0], ['production', 1], ['scheduled', 1]])
  assert.equal(data.pipeline.reduce((sum, phase) => sum + phase.count, 0), data.summary.open.total)
})

test('an empty planner gives zeros and empty lists, never an error', () => {
  const data = run([])
  assert.deepEqual([data.summary.published.total, data.summary.open.total, data.summary.due.total, data.summary.footage.filmed], [0, 0, 0, 0])
  assert.deepEqual([data.next.items, data.backlog, data.series], [[], [], []])
  assert.equal(data.balance.recent.total, 0)
  assert.ok(data.rhythm.every((goal) => goal.count === 0 && !goal.reached))
})

test('dates: periods cross month and year ends, and "today" follows the studio timezone', () => {
  assert.equal(addDays('2026-12-28', 6), '2027-01-03')
  assert.equal(addDays('2027-01-02', -6), '2026-12-27')
  assert.equal(addDays('2028-02-28', 1), '2028-02-29') // leap year
  assert.equal(inDays('2026-12-31', '2026-12-31', '2026-12-31'), true)
  assert.equal(inDays('', '2026-01-01', '2026-12-31'), false)
  // 2026-12-31 20:00 UTC is already New Year's Day in Singapore.
  const at = new Date('2026-12-31T20:00:00Z')
  assert.equal(localToday('Asia/Singapore', at), '2027-01-01')
  assert.equal(localToday('America/New_York', at), '2026-12-31')
  // On New Year's Eve, an idea due on 2 January is within the next 7 days and one from 31 December last year is overdue.
  const { next, summary } = run([idea('jan2', { postDate: '2027-01-02' }), idea('old', { postDate: '2025-12-31' })], '2026-12-31')
  assert.deepEqual(ids(next.items), ['old', 'jan2'])
  assert.equal(summary.due.total, 1)
})

test('the dashboard follows changes to the cards: status, dates, platforms, footage, pillar and series', () => {
  const cards = [series('s', 'Series'), idea('a', { postDate: '2026-12-23', seriesId: 's', footage: 'not-filmed' })]
  const before = run(cards)
  assert.deepEqual([before.summary.open.total, before.next.items[0].step.label, before.series[0].open], [1, 'Develop', 1])
  const changed = [series('s', 'Renamed'), idea('a', { phase: 'posted', postDate: TODAY, seriesId: 's', platforms: ['ig-reel'], footage: 'filmed', pillar: 'humor' })]
  const after = run(changed)
  assert.deepEqual([after.summary.open.total, after.summary.published.total, after.next.items.length], [0, 1, 0])
  assert.deepEqual([after.series[0].name, after.series[0].posted], ['Renamed', 1])
  assert.equal(after.balance.recent.rows.find((row) => row.id === 'humor').count, 1)
  assert.equal(after.rhythm.find((goal) => goal.platform === 'ig-reel').count, 1)
})
