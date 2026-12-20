import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BLANK_FILTERS, activeFilterCount, bankView, destinationsOf, finishedIdea, hasUnsavedChanges, ideasInSeries, nextAction, quickCounts,
  seriesNameProblem, seriesOf, shotProgress, withoutSeries,
} from './ideaBank.mjs'

const idea = (fields) => ({ kind: 'content', title: 'Idea', phase: 'concept', priority: 'medium', hooks: [], types: [], platform: '', postDate: '', ideaDate: '', ...fields })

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
    idea({ id: 'a', priority: 'high', footage: 'not-filmed', platform: 'tiktok' }),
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
