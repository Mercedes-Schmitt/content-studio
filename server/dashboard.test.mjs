import test from 'node:test'
import assert from 'node:assert/strict'
import { daysAgo, summarize } from '../shared/dashboard.mjs'

const NOW = new Date('2026-12-15T10:00:00Z')
const base = { today: '2026-12-15', now: NOW }
const idea = (id, fields = {}) => ({ id, kind: 'content', title: `Idea ${id}`, phase: 'concept', priority: 'medium', ...fields })
const todo = (id, fields = {}) => ({ id, kind: 'seo', title: `Todo ${id}`, priority: 'medium', done: false, ...fields })

test('counts open content ideas by priority and ignores scheduled ones and SEO cards', () => {
  const { content } = summarize([
    idea('a', { priority: 'high' }), idea('b', { priority: 'high', phase: 'production' }), idea('c'), idea('d', { priority: 'low' }),
    idea('e', { priority: 'high', phase: 'scheduled' }), todo('s1', { priority: 'high' }),
  ], base)
  assert.deepEqual(content.open, { high: 2, medium: 1, low: 1, total: 4 })
  assert.deepEqual(content.pipeline, { concept: 3, script: 0, production: 1 })
})

test('counts open SEO to-dos by priority, the easy ones, and what was finished this week', () => {
  const { seo } = summarize([
    todo('a', { priority: 'high', effort: 'Easy' }), todo('b', { priority: 'low', effort: 'Hard' }), todo('c'),
    todo('d', { done: true, doneAt: '2026-12-14T09:00:00.000Z' }),
    todo('e', { done: true, doneAt: '2026-12-01T09:00:00.000Z' }),
    todo('f', { done: true, updated: '2026-12-13T00:00:00.000Z' }), // older cards: last-changed date stands in
    idea('x', { priority: 'high' }),
  ], base)
  assert.deepEqual(seo.open, { high: 1, medium: 1, low: 1, total: 3 })
  assert.equal(seo.easy, 1)
  assert.equal(seo.doneThisWeek, 2)
})

test('an empty planner gives zeros, not errors', () => {
  const result = summarize([], base)
  assert.deepEqual(result.content.open, { high: 0, medium: 0, low: 0, total: 0 })
  assert.deepEqual(result.seo.open, { high: 0, medium: 0, low: 0, total: 0 })
  assert.deepEqual(result.content.upcoming, [])
})

test('lists the next three posts from today on, soonest first, and flags ideas past their date', () => {
  const { content } = summarize([
    idea('late', { postDate: '2026-12-20', phase: 'scheduled' }), idea('soon', { postDate: '2026-12-15' }),
    idea('mid', { postDate: '2026-12-17' }), idea('far', { postDate: '2027-01-02' }),
    idea('gone', { postDate: '2026-12-10' }), idea('undated'),
  ], base)
  assert.deepEqual(content.upcoming.map((card) => card.id), ['soon', 'mid', 'late'])
  assert.equal(content.pastDate, 1)
  assert.equal(content.noDate, 1)
})

test('says how long ago something was, by calendar day', () => {
  assert.equal(daysAgo('2026-12-15T01:00:00', NOW), 'today')
  assert.equal(daysAgo('2026-12-14T23:00:00', NOW), 'yesterday')
  assert.equal(daysAgo('2026-12-08T12:00:00', NOW), '7 days ago')
  assert.equal(daysAgo('not a date', NOW), '')
})

test('posted ideas are done, like scheduled ones: not counted as open or in the pipeline', () => {
  const { content } = summarize([idea('a', { priority: 'high' }), idea('p', { priority: 'high', phase: 'posted' }), idea('s', { phase: 'scheduled' })], base)
  assert.deepEqual(content.open, { high: 1, medium: 0, low: 0, total: 1 })
  assert.deepEqual(content.pipeline, { concept: 1, script: 0, production: 0 })
})
