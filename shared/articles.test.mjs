// Linking blog articles to ideas (shared/articles.mjs), and the planner keeping the link (server/planner.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { ideaFor, relink } from './articles.mjs'
import { cleanCards } from '../server/planner.mjs'

const idea = (id, article) => ({ id, kind: 'content', title: id, ...(article && { article }) })

test('linking an article to an idea: one idea per article and one article per idea', () => {
  const ideas = [idea('a'), idea('b', 'bali'), idea('c', 'kyoto')]
  // A new link: only that idea changes.
  assert.deepEqual(relink(ideas, 'nikko', 'a'), [{ ...ideas[0], article: 'nikko' }])
  // Moving bali from b to a: a gets it, b loses it.
  assert.deepEqual(relink(ideas, 'bali', 'a').map((card) => [card.id, card.article]), [['a', 'bali'], ['b', '']])
  // Giving c (which had kyoto) bali instead: c now has bali, b loses it, and kyoto is left unlinked.
  assert.deepEqual(relink(ideas, 'bali', 'c').map((card) => [card.id, card.article]), [['b', ''], ['c', 'bali']])
  // Unlinking, and choosing what's already linked, change only what's needed.
  assert.deepEqual(relink(ideas, 'bali', '').map((card) => [card.id, card.article]), [['b', '']])
  assert.deepEqual(relink(ideas, 'bali', 'b'), [])
  assert.equal(ideaFor(ideas, 'kyoto').id, 'c')
  assert.equal(ideaFor(ideas, 'nope'), undefined)
})

test('the planner keeps a valid article link on ideas and drops anything else', () => {
  const [kept, cleared, bad, seo] = cleanCards([
    { id: '1', kind: 'content', title: 'A', article: 'how-i-save-hundreds-on-accommodation' },
    { id: '2', kind: 'content', title: 'B', article: '' },
    { id: '3', kind: 'content', title: 'C', article: '../secrets' },
    { id: '4', kind: 'seo', title: 'D', article: 'kyoto' },
  ])
  assert.equal(kept.article, 'how-i-save-hundreds-on-accommodation')
  assert.equal('article' in cleared, false)
  assert.equal('article' in bad, false)
  assert.equal('article' in seo, false)
})
