// The dashboard's numbers (shared/dashboard.mjs), from plain cards. Dates are fixed, so nothing depends on today.
import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboard, goalPosts, goalStatus, nextStep, pillarSpread } from '../shared/dashboard.mjs'
import { addDays, inDays, localToday } from '../shared/dates.mjs'
import { POSTING_GOALS } from '../shared/dashboardSettings.mjs'

const TODAY = '2026-12-22'
const idea = (id, fields = {}) => ({ id, kind: 'content', title: `Idea ${id}`, phase: 'concept', priority: 'medium', platforms: [], publications: {}, types: [], footage: '', script: '', caption: '', music: '', postDate: '', ...fields })
const series = (id, title) => ({ id, kind: 'series', title })
// posts: { platform: date } (date '' = posted, no date). Platforms not listed are not posted.
const out = (id, platforms, posts, fields = {}) => {
  const publications = Object.fromEntries(Object.entries(posts).map(([platform, date]) => [platform, { status: 'posted', date, url: '', verified: true }]))
  const all = platforms.every((platform) => platform in posts)
  return idea(id, { platforms, publications, phase: all ? 'posted' : 'scheduled', ...fields })
}
const run = (cards, today = TODAY, extra = {}) => dashboard(cards, { today, ...extra })
const ids = (list) => list.map((item) => (item.card || item).id)

test('summary: published ideas once each, platform posts separately, partly posted ideas still open', () => {
  const { summary } = run([
    out('all3', ['ig-reel', 'tiktok', 'blog'], { 'ig-reel': '2026-12-01', tiktok: '2026-12-02', blog: '2026-12-10' }),
    out('reel', ['ig-reel'], { 'ig-reel': '2026-12-20' }),
    idea('no-platform', { phase: 'posted' }), // no platforms: goes by the phase
    out('partial', ['ig-reel', 'tiktok'], { 'ig-reel': '2026-12-21' }),
    idea('o1', { priority: 'high' }),
    idea('o2', { priority: 'high', phase: 'scheduled' }),
    idea('o3', { priority: 'low', phase: 'production' }),
    { id: 'seo', kind: 'seo', title: 'SEO', priority: 'high' },
    series('s', 'Series'),
  ])
  assert.deepEqual([summary.published.ideas, summary.published.posts, summary.published.partial, summary.published.noPlatform], [4, 5, 1, 1])
  assert.deepEqual(summary.published.byPlatform.map((row) => [row.id, row.count]), [['tiktok', 1], ['ig-reel', 3], ['blog', 1]])
  assert.deepEqual(summary.open, { total: 4, high: 2 }) // o1, o2, o3 and the partly posted one
})

test('due within 7 days: today through 6 days ahead, not-yet-posted ideas only, with how many are scheduled', () => {
  const { summary } = run([
    idea('today', { postDate: TODAY }),
    idea('day6', { postDate: '2026-12-28', phase: 'scheduled' }),
    idea('day7', { postDate: '2026-12-29' }), // the 8th day: outside
    idea('yesterday', { postDate: '2026-12-21' }), // overdue, not "due within"
    out('posted', ['tiktok'], { tiktok: TODAY }, { postDate: '2026-12-23' }),
    idea('undated'),
  ])
  assert.deepEqual([summary.due.total, summary.due.scheduled], [2, 1])
})

test('footage captured: open ideas marked Filmed only', () => {
  const { summary } = run([
    idea('a', { footage: 'filmed' }), idea('b', { footage: 'filmed', phase: 'scheduled' }), idea('c', { footage: 'filmed', phase: 'posted' }),
    idea('d', { footage: 'partial' }), idea('e', { footage: 'not-required' }), idea('f'),
  ])
  assert.equal(summary.footage.filmed, 2)
})

test('what to work on next: overdue first, then the next 7 days, by date, priority and backlog rank; fully posted left out', () => {
  const { next } = run([
    idea('later', { postDate: '2026-12-30' }), // beyond 7 days
    idea('due-low', { postDate: '2026-12-24', priority: 'low' }),
    idea('due-high', { postDate: '2026-12-24', priority: 'high' }),
    idea('due-rank2', { postDate: '2026-12-25', rank: 2000 }),
    idea('due-rank1', { postDate: '2026-12-25', rank: 1000 }),
    idea('overdue', { postDate: '2026-12-01' }),
    idea('overdue-scheduled', { postDate: '2026-12-20', phase: 'scheduled' }),
    out('posted', ['tiktok'], { tiktok: '2026-12-22' }, { postDate: '2026-12-23' }),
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
  // A written article (as its only content type) has no footage either, whatever the platform.
  assert.equal(step({ types: ['article'], platforms: ['ig-post'] }), 'Develop')
  assert.equal(step({ types: ['article'], platforms: ['ig-post'], script: 'Outline', phase: 'script' }), 'Complete caption')
  assert.equal(step({ types: ['article'], platforms: ['ig-post'], script: 'Outline', caption: 'Draft', phase: 'script' }), 'Edit')
  assert.equal(step({ types: ['article', 'photo'], script: 'Outline' }), 'Check footage') // photos still need taking
  // Posted on some platforms: the rest are what's left.
  assert.equal(nextStep(out('p', ['tiktok', 'ig-reel', 'blog'], { tiktok: '2026-12-20' })).label, 'Post on Instagram Reel, Blog')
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

test('content balance: by actual published dates (30 days inclusive), each idea once however many platforms it is on', () => {
  const { balance } = run([
    out('multi', ['tiktok', 'ig-reel', 'blog'], { tiktok: TODAY, 'ig-reel': '2026-12-20', blog: '2026-12-01' }, { pillar: 'humor' }),
    out('day30', ['tiktok'], { tiktok: '2026-11-23' }, { pillar: 'humor' }), // 29 days ago: the 30th day
    out('day31', ['tiktok'], { tiktok: '2026-11-22' }, { pillar: 'lifestyle' }),
    out('undated', ['ig-post'], { 'ig-post': '' }, { pillar: 'lifestyle' }),
    out('target-only', ['tiktok'], { tiktok: '2026-11-01' }, { pillar: 'practical', postDate: TODAY }), // the target date doesn't count
    out('partial', ['tiktok', 'blog'], { tiktok: '2026-12-21' }, { pillar: 'storytelling' }),
    idea('open', { pillar: 'practical' }),
  ])
  assert.equal(balance.recent.total, 3) // multi (once), day30, partial
  assert.equal(balance.recent.undated, 1)
  assert.deepEqual(balance.recent.rows.filter((row) => row.count).map((row) => [row.id, row.count, row.percent]), [['storytelling', 1, 33], ['humor', 2, 67]])
  assert.equal(balance.all.total, 6)
  assert.deepEqual([balance.backlog.total, balance.backlog.rows.find((row) => row.id === 'practical').count], [1, 1]) // not out anywhere yet
})

test('posting rhythm: each platform post by its own date in the last 7 days; planned, scheduled and undated posts never count', () => {
  const goals = [{ id: 'reels', label: 'Reels', platform: 'ig-reel', min: 2, max: 3 }, { id: 'photos', label: 'Photos', platform: 'ig-post', min: 1, max: 2 }]
  const { rhythm } = run([
    out('r1', ['ig-reel', 'tiktok'], { 'ig-reel': TODAY, tiktok: '2026-11-01' }),
    out('r2', ['ig-reel'], { 'ig-reel': '2026-12-16' }), // 6 days ago: the 7th day
    out('r3', ['ig-reel'], { 'ig-reel': '2026-12-15' }), // 7 days ago: outside
    out('r4', ['ig-reel', 'ig-post'], { 'ig-reel': '2026-12-20' }), // reel posted, photo not yet
    out('r5', ['ig-reel'], { 'ig-reel': '2026-12-21' }),
    idea('planned', { phase: 'scheduled', postDate: TODAY, platforms: ['ig-post'], publications: { 'ig-post': { status: 'scheduled', date: '', url: '', verified: true } } }),
    out('undated', ['ig-post'], { 'ig-post': '' }),
    idea('old-target-date', { phase: 'concept', postDate: TODAY, platforms: ['ig-post'] }),
  ], TODAY, { goals })
  assert.deepEqual(rhythm.map((goal) => [goal.id, goal.count, goal.reached, goal.over]), [['reels', 4, true, true], ['photos', 0, false, false]])
  // The real settings: Instagram Reels 2-3, photos 1-2 and blog articles 2, by platform id.
  assert.deepEqual(POSTING_GOALS.map((goal) => [goal.platform, goal.min, goal.max ?? goal.min]), [['ig-reel', 2, 3], ['ig-post', 1, 2], ['blog', 2, 2]])
})

test('posting rhythm: carried-over (unverified) dates count, and are flagged', () => {
  const goals = [{ id: 'reels', label: 'Reels', platform: 'ig-reel', min: 1, max: 2 }]
  const migrated = idea('m', { phase: 'posted', platforms: ['ig-reel'], publications: { 'ig-reel': { status: 'posted', date: TODAY, url: '', verified: false } } })
  assert.deepEqual(run([migrated], TODAY, { goals }).rhythm.map((goal) => [goal.count, goal.unverified]), [[1, 1]])
})

const BLOG = POSTING_GOALS.find((goal) => goal.platform === 'blog')
const blogPost = (id, date, extra = {}) => idea(id, { phase: 'posted', platforms: ['blog'], publications: { blog: { status: 'posted', date, url: '', verified: true, ...extra } } })
const blogGoal = (cards, today = TODAY) => run(cards, today).rhythm.find((goal) => goal.id === 'blog')

test('blog goal: only published blog articles count, by the blog date; drafts, scheduled, undated and other platforms never do', () => {
  const week = { from: addDays(TODAY, -6), today: TODAY }
  const cards = [
    blogPost('live', TODAY),
    idea('draft', { phase: 'production', platforms: ['blog'], postDate: TODAY }), // a draft: not posted
    idea('scheduled', { phase: 'scheduled', platforms: ['blog'], postDate: TODAY, publications: { blog: { status: 'scheduled', date: TODAY, url: '', verified: true } } }),
    blogPost('undated', ''),
    blogPost('carried-over', TODAY, { verified: false }), // date copied from the target post date: counts, flagged
    out('tiktok-only', ['tiktok', 'blog'], { tiktok: TODAY }), // the blog article isn't out yet
    out('both', ['tiktok', 'blog'], { tiktok: '2026-12-01', blog: '2026-12-20' }), // by the blog's own date
    out('blog-old-tiktok-new', ['tiktok', 'blog'], { tiktok: TODAY, blog: '2026-12-01' }),
  ]
  assert.deepEqual(ids(goalPosts(cards, BLOG, week)), ['live', 'carried-over', 'both'])
  const goal = blogGoal(cards)
  // Three is over the goal of 2, which is fine; the carried-over date is flagged to confirm, like Instagram's.
  assert.deepEqual([goal.label, goal.count, goal.min, goal.max, goal.unverified, goal.reached, goal.over, goal.left], ['Blog articles', 3, 2, 2, 1, true, true, 0])
  // Once its date is confirmed, it still counts and is no longer flagged.
  const confirmed = cards.map((card) => (card.id === 'carried-over' ? blogPost('carried-over', TODAY) : card))
  assert.deepEqual([blogGoal(confirmed).count, blogGoal(confirmed).unverified], [3, 0])
})

test('blog goal: each article counts once, even if the same idea is listed twice', () => {
  const article = blogPost('a', TODAY)
  assert.equal(goalPosts([article, article], BLOG, { from: addDays(TODAY, -6), today: TODAY }).length, 1)
  assert.equal(blogGoal([article, { ...article }]).count, 1)
})

test('blog goal: the rolling 7 days include today and the 6 days before, and nothing dated later', () => {
  const cards = [blogPost('day7', '2026-12-16'), blogPost('day8', '2026-12-15'), blogPost('tomorrow', '2026-12-23'), blogPost('today', TODAY)]
  assert.deepEqual(ids(goalPosts(cards, BLOG, { from: addDays(TODAY, -6), today: TODAY })), ['day7', 'today'])
  assert.equal(blogGoal(cards).count, 2)
  // Across the new year: 27 December still counts on 2 January, 26 December doesn't.
  assert.equal(blogGoal([blogPost('in', '2026-12-27'), blogPost('out', '2026-12-26')], '2027-01-02').count, 1)
  // The next day, the oldest article drops out.
  assert.equal(blogGoal(cards, '2026-12-23').count, 2) // day7 out, tomorrow in
})

test('goal status: reached at the goal, over only above the top, and how many are left', () => {
  assert.deepEqual(goalStatus(0, { min: 2 }), { reached: false, over: false, left: 2 })
  assert.deepEqual(goalStatus(1, { min: 2 }), { reached: false, over: false, left: 1 })
  assert.deepEqual(goalStatus(2, { min: 2 }), { reached: true, over: false, left: 0 })
  assert.deepEqual(goalStatus(3, { min: 2 }), { reached: true, over: true, left: 0 })
  assert.deepEqual(goalStatus(3, { min: 2, max: 3 }), { reached: true, over: false, left: 0 })
  assert.deepEqual(blogGoal([]).count, 0)
})

test('top of the backlog: the five highest by manual rank, fully posted left out, unranked and tied ideas in a fixed order', () => {
  const { backlog } = run([
    idea('r3', { rank: 3000 }), idea('r1', { rank: 1000 }), out('posted', ['tiktok'], { tiktok: TODAY }, { rank: 500 }),
    idea('tie-b', { rank: 2000 }), idea('tie-a', { rank: 2000 }),
    idea('unranked-high', { priority: 'high' }), idea('unranked-low', { priority: 'low' }),
  ])
  assert.deepEqual(ids(backlog), ['r1', 'tie-a', 'tie-b', 'r3', 'unranked-high'])
  // The same rank # as the Idea Bank, which numbers the active backlog only (the posted idea has none).
  assert.deepEqual(backlog.map((item) => item.rank), [1, 2, 3, 4, 5])
})

test('series: every series, empty ones too, with posted, partly posted and in-progress ideas counted once each', () => {
  const { series: rows } = run([
    series('s1', 'Japan by train'), series('s2', 'Empty series'),
    out('a', ['tiktok', 'ig-reel'], { tiktok: TODAY, 'ig-reel': TODAY }, { seriesId: 's1' }),
    out('p', ['tiktok', 'ig-reel'], { tiktok: TODAY }, { seriesId: 's1' }),
    idea('b', { seriesId: 's1' }), idea('c', { seriesId: 's1', phase: 'scheduled' }),
    idea('d'),
  ])
  assert.deepEqual(rows.map((row) => [row.name, row.posted, row.partial, row.open]), [['Empty series', 0, 0, 0], ['Japan by train', 1, 1, 3]])
})

test('pipeline: four phases with zeros, fully posted left out, adding up to the open ideas', () => {
  const data = run([idea('a'), idea('b'), idea('c', { phase: 'production' }), idea('d', { phase: 'scheduled' }), out('e', ['tiktok'], { tiktok: TODAY }), out('f', ['tiktok', 'blog'], { tiktok: TODAY })])
  assert.deepEqual(data.pipeline.map((phase) => [phase.id, phase.count]), [['concept', 2], ['script', 0], ['production', 1], ['scheduled', 2]])
  assert.equal(data.pipeline.reduce((sum, phase) => sum + phase.count, 0), data.summary.open.total)
})

test('an empty planner gives zeros and empty lists, never an error', () => {
  const data = run([])
  assert.deepEqual([data.summary.published.ideas, data.summary.published.posts, data.summary.open.total, data.summary.due.total, data.summary.footage.filmed], [0, 0, 0, 0, 0])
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
  // A post on 28 December still counts in the week ending 2 January.
  const goals = [{ id: 'r', label: 'R', platform: 'ig-reel', min: 1, max: 1 }]
  assert.equal(run([out('x', ['ig-reel'], { 'ig-reel': '2026-12-28' })], '2027-01-02', { goals }).rhythm[0].count, 1)
})

test('the dashboard follows changes to the cards: publications, dates, platforms, footage, pillar and series', () => {
  const cards = [series('s', 'Series'), idea('a', { postDate: '2026-12-23', seriesId: 's', footage: 'not-filmed' })]
  const before = run(cards)
  assert.deepEqual([before.summary.open.total, before.next.items[0].step.label, before.series[0].open], [1, 'Develop', 1])
  const changed = [series('s', 'Renamed'), out('a', ['ig-reel'], { 'ig-reel': TODAY }, { postDate: '2026-12-23', seriesId: 's', footage: 'filmed', pillar: 'humor' })]
  const after = run(changed)
  assert.deepEqual([after.summary.open.total, after.summary.published.ideas, after.next.items.length], [0, 1, 0])
  assert.deepEqual([after.series[0].name, after.series[0].posted], ['Renamed', 1])
  assert.equal(after.balance.recent.rows.find((row) => row.id === 'humor').count, 1)
  assert.equal(after.rhythm.find((goal) => goal.platform === 'ig-reel').count, 1)
})
