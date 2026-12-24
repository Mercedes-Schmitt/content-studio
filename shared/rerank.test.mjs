// Backlog ranking (shared/ideaBank.mjs): posted ideas aren't ranked, and moving ideas to positions keeps everything
// else in order, without duplicate rank numbers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { rankNumbers, rankOrder, rerank } from './ideaBank.mjs'

const idea = (id, rank, extra = {}) => ({ id, kind: 'content', title: id, platforms: ['tiktok'], publications: {}, phase: 'concept', ...(rank !== undefined && { rank }), ...extra })
const posted = (id, rank) => idea(id, rank, { phase: 'posted', publications: { tiktok: { status: 'posted', date: '2026-12-01', url: '', verified: true } } })
const partly = (id, rank) => idea(id, rank, { platforms: ['tiktok', 'blog'], publications: { tiktok: { status: 'posted', date: '2026-12-01', url: '', verified: true } } })
// Applies the changed ranks and reads the backlog back, the way the website would.
const apply = (ideas, changed) => { const by = new Map(changed.map((c) => [c.id, c])); return ideas.map((c) => by.get(c.id) || c) }
const backlog = (ideas) => rankOrder(ideas.filter((c) => rankNumbers(ideas).has(c.id))).map((c) => c.id)

test('posted ideas have no rank #; partly posted ones stay in the backlog', () => {
  const ideas = [idea('a', 1000), posted('p', 1500), partly('half', 2000), idea('b', 3000)]
  assert.deepEqual([...rankNumbers(ideas)], [['a', 1], ['half', 2], ['b', 3]])
})

test('moving one idea: it lands exactly there, the rest keep their order, and only it changes', () => {
  const ideas = ['a', 'b', 'c', 'd', 'e'].map((id, i) => idea(id, (i + 1) * 1000))
  const result = rerank(ideas, [{ id: 'e', to: 2 }])
  assert.deepEqual(result.after, ['a', 'e', 'b', 'c', 'd'])
  assert.deepEqual(result.changed.map((c) => [c.id, c.rank]), [['e', 1500]])
  assert.deepEqual(backlog(apply(ideas, result.changed)), result.after)
  // To the top and to the bottom.
  assert.deepEqual(rerank(ideas, [{ id: 'c', to: 1 }]).after, ['c', 'a', 'b', 'd', 'e'])
  assert.deepEqual(rerank(ideas, [{ id: 'a', to: 5 }]).after, ['b', 'c', 'd', 'e', 'a'])
  // Already there: nothing changes.
  assert.deepEqual(rerank(ideas, [{ id: 'c', to: 3 }]).changed, [])
})

test('several ideas at once: each at its exact position, unaffected ideas keep their relative order', () => {
  const ideas = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => idea(id, (i + 1) * 1000))
  const result = rerank(ideas, [{ id: 'f', to: 1 }, { id: 'a', to: 4 }, { id: 'd', to: 2 }])
  assert.deepEqual(result.after, ['f', 'd', 'b', 'a', 'c', 'e'])
  const after = apply(ideas, result.changed)
  assert.deepEqual(backlog(after), result.after)
  assert.equal(new Set(after.map((c) => c.rank)).size, after.length) // no duplicate ranks
  assert.deepEqual(result.changed.map((c) => c.id).sort(), ['a', 'd', 'f']) // only the moved ones
})

test('no room between neighbours, ties, or unranked ideas: the whole backlog is renumbered once, in the new order', () => {
  const tight = [idea('a', 1000), idea('b', 1000 + 1e-7), idea('c', 3000)]
  const squeezed = rerank(tight, [{ id: 'c', to: 2 }])
  assert.deepEqual(squeezed.after, ['a', 'c', 'b'])
  assert.deepEqual(backlog(apply(tight, squeezed.changed)), ['a', 'c', 'b'])
  const tied = [idea('a', 1000), idea('b', 1000), idea('c', 2000)]
  assert.deepEqual(backlog(apply(tied, rerank(tied, [{ id: 'c', to: 2 }]).changed)), ['a', 'c', 'b'])
  const older = [idea('a', 1000), idea('old1'), idea('old2'), idea('new', 2000)]
  assert.deepEqual(rankOrder(older).map((c) => c.id), ['a', 'new', 'old1', 'old2'])
  const result = rerank(older, [{ id: 'old2', to: 1 }])
  const after = apply(older, result.changed)
  assert.deepEqual(backlog(after), ['old2', 'a', 'new', 'old1'])
  assert.equal(new Set(after.map((c) => c.rank)).size, after.length)
})

test('posted ideas are left alone while the backlog is reranked around them', () => {
  const ideas = [idea('a', 1000), posted('p', 1500), idea('b', 2000), idea('c', 3000)]
  const result = rerank(ideas, [{ id: 'c', to: 1 }])
  assert.deepEqual(result.after, ['c', 'a', 'b'])
  assert.equal(result.changed.some((c) => c.id === 'p'), false)
})
