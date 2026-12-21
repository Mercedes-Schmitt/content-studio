import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BLANK_FILTERS, activeFilterCount, bankView, destinationsOf, finishedIdea, hasUnsavedChanges, ideasInSeries, nextAction, quickCounts,
  seriesNameProblem, seriesOf, shotProgress, withoutSeries,
} from './ideaBank.mjs'

const idea = (fields) => ({ kind: 'content', title: 'Idea', phase: 'concept', priority: 'medium', hooks: [], types: [], platforms: [], postDate: '', ideaDate: '', ...fields })

test('To film and To edit count open ideas by their footage status; scheduled and unset ones count only in All', () => {
  const cards = [
    idea({ id: 1, footage: 'not-filmed' }),
    idea({ id: 2, footage: 'partial' }),
    idea({ id: 3, footage: 'filmed' }),
    idea({ id: 4, footage: 'not-required' }),
    idea({ id: 5, footage: 'filmed', phase: 'scheduled' }),
    idea({ id: 6 }),
  ]
  assert.deepEqual(quickCounts(cards), { all: 6, film: 2, edit: 2 })
})

test('the next action follows the footage status, and falls back to the phase', () => {
  assert.equal(nextAction(idea({ footage: 'not-filmed' })).label, 'To film')
  assert.equal(nextAction(idea({ footage: 'partial' })).label, 'Finish filming')
  assert.equal(nextAction(idea({ footage: 'filmed' })).label, 'To edit')
  assert.equal(nextAction(idea({ phase: 'script' })).label, 'Script writing')
  assert.equal(nextAction(idea({ phase: 'scheduled', footage: 'not-filmed' })).label, 'Scheduled')
  assert.equal(nextAction(idea({ phase: undefined })).label, 'Concept')
})

test('search matches every word across title, destination, series name and hooks, ignoring case', () => {
  const cards = [
    idea({ id: 'a', title: 'Street food in one minute', destination: 'Penang' }),
    idea({ id: 'b', title: 'Night walk', seriesId: 's', hooks: ['You have never seen Kyoto like this'] }),
  ]
  const ids = (query) => bankView(cards, { query, seriesNames: { s: 'Japan by train' } }).rows.map((card) => card.id)
  assert.deepEqual(ids('penang FOOD'), ['a'])
  assert.deepEqual(ids('japan'), ['b'])
  assert.deepEqual(ids('kyoto'), ['b'])
  assert.deepEqual(ids('penang kyoto'), [])
})

test('filters narrow the list, and the quick-filter counts come from what the filters leave', () => {
  const cards = [
    idea({ id: 'a', priority: 'high', footage: 'not-filmed', platforms: ['tiktok'] }),
    idea({ id: 'b', priority: 'low', footage: 'not-filmed' }),
    idea({ id: 'c', priority: 'high', footage: 'filmed', seriesId: 's' }),
  ]
  const high = bankView(cards, { filters: { ...BLANK_FILTERS, priority: 'high' } })
  assert.deepEqual(high.counts, { all: 2, film: 1, edit: 1 })
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, priority: 'high' }, quick: 'film' }).rows.map((c) => c.id), ['a'])
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, platform: 'none' } }).rows.map((c) => c.id).sort(), ['b', 'c'])
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, series: 'none' } }).rows.map((c) => c.id).sort(), ['a', 'b'])
  assert.equal(activeFilterCount({ ...BLANK_FILTERS, priority: 'high', series: 's' }), 2)
})

test('sorting by post date puts ideas without one last', () => {
  const cards = [idea({ id: 'none' }), idea({ id: 'late', postDate: '2027-01-10' }), idea({ id: 'soon', postDate: '2026-12-24' })]
  assert.deepEqual(bankView(cards, { sort: 'postDate' }).rows.map((c) => c.id), ['soon', 'late', 'none'])
})

test('destination suggestions are unique regardless of case, and sorted', () => {
  const cards = [idea({ destination: 'Kyoto' }), idea({ destination: 'kyoto ' }), idea({ destination: 'Bali' }), idea({ destination: '' })]
  assert.deepEqual(destinationsOf(cards), ['Bali', 'Kyoto'])
})

test('series names must be unique ignoring case, but renaming a series to its own name is fine', () => {
  const cards = [{ id: 's1', kind: 'series', title: 'Japan by train' }, { id: 's2', kind: 'series', title: 'Bali' }]
  assert.match(seriesNameProblem(cards, '  japan BY train '), /already a series called “Japan by train”/)
  assert.equal(seriesNameProblem(cards, 'Japan by Train', 's1'), '')
  assert.equal(seriesNameProblem(cards, 'Singapore'), '')
  assert.match(seriesNameProblem(cards, '   '), /name/)
  assert.deepEqual(seriesOf(cards).map((s) => s.title), ['Bali', 'Japan by train'])
})

test('deleting a series keeps its ideas and leaves them with no series', () => {
  const cards = [
    { id: 's1', kind: 'series', title: 'Japan' },
    idea({ id: 'a', seriesId: 's1' }),
    idea({ id: 'b', seriesId: 's1' }),
    idea({ id: 'c', seriesId: 'other' }),
  ]
  assert.equal(ideasInSeries(cards, 's1'), 2)
  const after = withoutSeries(cards, 's1', 'T')
  assert.equal(after.length, 3)
  assert.deepEqual(after.map((card) => [card.id, card.seriesId]), [['a', ''], ['b', ''], ['c', 'other']])
  assert.equal(after[0].updated, 'T')
})

test('the page counts a change only when what would be saved is different', () => {
  const saved = idea({ id: 'x', title: 'Kyoto', hooks: ['One'] })
  assert.equal(hasUnsavedChanges({ ...saved, hooks: ['One', ''], title: 'Kyoto ' }, saved), false) // blank hook row, trailing space
  assert.equal(hasUnsavedChanges({ ...saved, destination: '' }, saved), false) // older idea without the new fields
  assert.equal(hasUnsavedChanges({ ...saved, title: 'Osaka' }, saved), true)
  assert.equal(hasUnsavedChanges({ ...saved, shots: [{ id: 's', text: 'Gate', done: false }] }, saved), true)
})

test('a finished idea drops empty hooks and shots, and forgets a preferred hook that was removed', () => {
  const done = finishedIdea(idea({ hooks: ['  A  ', ''], preferredHook: 'B', shots: [{ id: '1', text: ' Gate ', done: true }, { id: '2', text: '' }] }))
  assert.deepEqual(done.hooks, ['A'])
  assert.equal(done.preferredHook, '')
  assert.deepEqual(done.shots, [{ id: '1', text: 'Gate', done: true }])
  assert.equal(finishedIdea(idea({ hooks: ['A'], preferredHook: ' A ' })).preferredHook, 'A')
})

test('shot progress ignores blank lines', () => {
  assert.deepEqual(shotProgress([{ text: 'a', done: true }, { text: 'b', done: false }, { text: ' ', done: true }]), { done: 1, total: 2 })
})

// ---- Rank ----
import { RANK_STEP, bottomRank, moveIdea, rankNumbers, rankOrder } from './ideaBank.mjs'

const ranked = (id, rank, extra = {}) => idea({ id, title: id, rank, ...extra })
const apply = (cards, changed) => cards.map((card) => changed.find((c) => c.id === card.id) || card)
const ids = (cards) => rankOrder(cards).map((card) => card.id)

test('the backlog goes by rank; unranked ideas follow, highest priority and soonest post date first', () => {
  const cards = [
    idea({ id: 'u-low', priority: 'low' }),
    ranked('r2', 2000),
    idea({ id: 'u-high-late', priority: 'high', postDate: '2027-03-01' }),
    ranked('r1', 1000),
    idea({ id: 'u-high-soon', priority: 'high', postDate: '2027-01-01' }),
  ]
  assert.deepEqual(ids(cards), ['r1', 'r2', 'u-high-soon', 'u-high-late', 'u-low'])
  assert.deepEqual([...rankNumbers(cards)].slice(0, 2), [['r1', 1], ['r2', 2]])
  assert.equal(bottomRank(cards), 3000)
  assert.equal(bottomRank([idea({ id: 'x' })]), RANK_STEP)
})

test('moving an idea changes only that idea when there is room between its neighbours', () => {
  const cards = [ranked('a', 1000), ranked('b', 2000), ranked('c', 3000), ranked('d', 4000)]
  const changed = moveIdea(cards, ['a', 'b', 'c', 'd'], 'd', 1)
  assert.deepEqual(changed.map((c) => [c.id, c.rank]), [['d', 1500]])
  assert.deepEqual(ids(apply(cards, changed)), ['a', 'd', 'b', 'c'])
  assert.deepEqual(moveIdea(cards, ['a', 'b', 'c', 'd'], 'a', 0), []) // dropped where it was
  assert.deepEqual(ids(apply(cards, moveIdea(cards, ['a', 'b', 'c', 'd'], 'b', 0))), ['b', 'a', 'c', 'd'])
  assert.deepEqual(ids(apply(cards, moveIdea(cards, ['a', 'b', 'c', 'd'], 'a', 3))), ['b', 'c', 'd', 'a'])
})

test('in a filtered list, an idea lands next to the ideas it was dropped between', () => {
  const cards = [ranked('a', 1000), ranked('x', 2000), ranked('b', 3000), ranked('y', 4000), ranked('c', 5000)]
  // Only a, b, c are shown; c dropped above b.
  assert.deepEqual(ids(apply(cards, moveIdea(cards, ['a', 'b', 'c'], 'c', 1))), ['a', 'x', 'c', 'b', 'y'])
  // a dropped at the end of the shown list: right after c.
  assert.deepEqual(ids(apply(cards, moveIdea(cards, ['a', 'b', 'c'], 'a', 2))), ['x', 'b', 'y', 'c', 'a'])
})

test('unranked neighbours, or no room left, number the whole backlog once', () => {
  const fresh = [idea({ id: 'a', priority: 'high' }), idea({ id: 'b' }), idea({ id: 'c', priority: 'low' })]
  const changed = moveIdea(fresh, ['a', 'b', 'c'], 'c', 0)
  assert.deepEqual(ids(apply(fresh, changed)), ['c', 'a', 'b'])
  assert.deepEqual(changed.map((c) => [c.id, c.rank]).sort(), [['a', 2000], ['b', 3000], ['c', 1000]])

  let cards = [ranked('a', 1000), ranked('b', 1000.0000001), ranked('c', 3000)]
  cards = apply(cards, moveIdea(cards, ['a', 'b', 'c'], 'c', 1))
  assert.deepEqual(ids(cards), ['a', 'c', 'b'])
  assert.ok(cards.every((card) => Number.isInteger(card.rank / RANK_STEP)))
})

test('many moves in a row keep a clean order', () => {
  let cards = Array.from({ length: 6 }, (_, i) => ranked(`i${i}`, (i + 1) * RANK_STEP))
  for (let round = 0; round < 80; round += 1) {
    const order = ids(cards)
    cards = apply(cards, moveIdea(cards, order, order[order.length - 1], 1)) // keep dropping the last one second
    assert.equal(new Set(cards.map((c) => c.rank)).size, 6)
  }
  assert.equal(ids(cards).length, 6)
})

test('blog ideas filter and rank like any other idea, and their writing fields have article names', async () => {
  const { writingLabel, PLATFORMS } = await import('./plannerFields.mjs')
  assert.ok(PLATFORMS.some((p) => p.id === 'blog'))
  const cards = [idea({ id: 'a', platforms: ['blog'], rank: 2000 }), idea({ id: 'b', platforms: ['tiktok'], rank: 1000 }), idea({ id: 'c', platforms: ['tiktok', 'blog'], rank: 3000 })]
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, platform: 'blog' } }).rows.map((c) => c.id), ['a', 'c'])
  assert.deepEqual(bankView(cards, {}).rows.map((c) => c.id), ['b', 'a', 'c'])
  assert.equal(writingLabel(['blog'], 'script'), 'Article outline')
  assert.equal(writingLabel(['tiktok', 'blog'], 'script'), 'Script') // one caption and script for several platforms
  assert.equal(writingLabel('blog', 'caption'), 'Article draft')
  assert.equal(writingLabel('tiktok', 'caption'), 'Caption')
  assert.equal(writingLabel('', 'script'), 'Script')
})

test('an idea for several platforms is one backlog row; the platform filter finds it under each, and "none" finds ideas without one', async () => {
  const cards = [idea({ id: 'multi', platforms: ['tiktok', 'ig-reel', 'blog'], rank: 1000 }), idea({ id: 'reel', platforms: ['ig-reel'], rank: 2000 }), idea({ id: 'bare', rank: 3000 })]
  assert.deepEqual(bankView(cards, {}).rows.map((c) => c.id), ['multi', 'reel', 'bare'])
  for (const platform of ['tiktok', 'ig-reel', 'blog']) assert.ok(bankView(cards, { filters: { ...BLANK_FILTERS, platform } }).rows.some((c) => c.id === 'multi'), platform)
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, platform: 'ig-reel' } }).rows.map((c) => c.id), ['multi', 'reel'])
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, platform: 'none' } }).rows.map((c) => c.id), ['bare'])
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, platform: 'yt-long' } }).rows, [])
})

test('board: dragging to another platform lane swaps that platform and keeps the rest', async () => {
  const { movedPlatforms } = await import('./ideaBank.mjs')
  const platforms = ['tiktok', 'blog']
  assert.deepEqual(movedPlatforms(platforms, 'tiktok', 'ig-reel'), ['ig-reel', 'blog'])
  assert.equal(movedPlatforms(platforms, 'tiktok', 'tiktok'), platforms) // same lane: phase only
  assert.equal(movedPlatforms(platforms, 'tiktok', 'blog'), platforms) // already in that lane: nothing lost
  assert.deepEqual(movedPlatforms(platforms, 'blog', ''), ['tiktok']) // to "No platform yet": removes that one
  assert.deepEqual(movedPlatforms([], '', 'yt-short'), ['yt-short'])
})

test('the idea page counts a change of platforms as unsaved', () => {
  assert.equal(hasUnsavedChanges(idea({ platforms: ['tiktok', 'blog'] }), idea({ platforms: ['tiktok'] })), true)
  assert.equal(hasUnsavedChanges(idea({ platforms: ['tiktok'] }), idea({ platforms: ['tiktok'] })), false)
})

test('posted: a phase after scheduled; posted ideas are done, so they are never To film or To edit', async () => {
  const { PHASES, isDonePhase } = await import('./plannerFields.mjs')
  assert.deepEqual(PHASES.map((p) => p.id), ['concept', 'script', 'production', 'scheduled', 'posted'])
  assert.deepEqual(['concept', 'scheduled', 'posted'].map(isDonePhase), [false, true, true])
  const cards = [idea({ id: 'p', phase: 'posted', footage: 'not-filmed' }), idea({ id: 'f', footage: 'not-filmed' }), idea({ id: 'e', phase: 'posted', footage: 'filmed' })]
  assert.deepEqual(quickCounts(cards), { all: 3, film: 1, edit: 0 })
  assert.deepEqual(nextAction(cards[0]), { id: 'posted', label: 'Posted' })
  assert.deepEqual(nextAction(idea({ phase: 'scheduled', footage: 'filmed' })), { id: 'scheduled', label: 'Scheduled' })
  assert.deepEqual(bankView(cards, { filters: { ...BLANK_FILTERS, phase: 'posted' } }).rows.map((c) => c.id).sort(), ['e', 'p'])
})
