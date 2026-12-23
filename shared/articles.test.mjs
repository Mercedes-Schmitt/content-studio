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

test('the Link idea list: only article ideas (Written article or Blog) that are not linked yet, by reference; search matches', async () => {
  const { choiceLabel, findChoice, isArticleIdea, linkChoices } = await import('./articles.mjs')
  const ideas = [
    { id: 'reel', kind: 'content', ref: 'IDEA-001', title: 'A reel', platforms: ['ig-reel'], types: ['voiceover'] },
    { id: 'written', kind: 'content', ref: 'IDEA-010', title: 'Hotel rules', platforms: ['ig-post'], types: ['article'] },
    { id: 'blog', kind: 'content', ref: 'IDEA-002', title: 'Rail pass', platforms: ['blog'], types: [] },
    { id: 'linked', kind: 'content', ref: 'IDEA-003', title: 'Kyoto', platforms: ['blog'], article: 'kyoto-all-nighter' },
    { id: 'new', kind: 'content', title: 'Brand new', platforms: ['blog'] },
    { id: 'seo', kind: 'seo', title: 'SEO', platforms: ['blog'] },
  ]
  assert.deepEqual([isArticleIdea(ideas[0]), isArticleIdea(ideas[1]), isArticleIdea(ideas[2])], [false, true, true])
  const choices = linkChoices(ideas)
  assert.deepEqual(choices.map((idea) => idea.id), ['blog', 'written', 'new']) // IDEA-002 before IDEA-010; no reference last
  assert.deepEqual(choices.map(choiceLabel), ['IDEA-002 · Rail pass', 'IDEA-010 · Hotel rules', 'New idea · Brand new'])
  assert.equal(findChoice(choices, 'IDEA-010 · Hotel rules').id, 'written')
  assert.equal(findChoice(choices, '  idea-002 ').id, 'blog') // just the reference, any case
  assert.equal(findChoice(choices, 'Hotel'), undefined) // part of a name isn't a choice
  assert.equal(findChoice(choices, 'IDEA-003'), undefined) // already linked
  assert.equal(findChoice(choices, ''), undefined)
})

test('blog links: reading the article from an address, which articles an idea can pick, and keeping the link in step', async () => {
  const { articleAfterUrl, relink, slugFromUrl, urlChoices } = await import('./articles.mjs')
  assert.equal(slugFromUrl('https://actuallyonmymind.com/stories/kyoto-all-nighter/'), 'kyoto-all-nighter')
  assert.equal(slugFromUrl('https://www.actuallyonmymind.com/stories/kyoto-all-nighter'), 'kyoto-all-nighter')
  assert.equal(slugFromUrl('https://actuallyonmymind.com/stories/kyoto-all-nighter/?utm=x'), 'kyoto-all-nighter')
  assert.equal(slugFromUrl('https://example.com/stories/kyoto/'), '')
  assert.equal(slugFromUrl('https://actuallyonmymind.com/about/'), '')
  assert.equal(slugFromUrl(''), '')

  const published = [{ slug: 'kyoto', title: 'Kyoto' }, { slug: 'nikko', title: 'Nikko' }, { slug: 'bali', title: 'Bali' }]
  const cards = [{ id: 'me', article: 'bali' }, { id: 'other', article: 'nikko' }]
  // Nikko is someone else's; Bali is this idea's own, so it stays offered.
  assert.deepEqual(urlChoices(published, cards, 'me').map((s) => s.slug), ['kyoto', 'bali'])

  const offered = urlChoices(published, cards, 'me')
  const url = (slug) => `https://actuallyonmymind.com/stories/${slug}/`
  assert.equal(articleAfterUrl('', '', url('kyoto'), offered), 'kyoto') // picked from the list: linked
  assert.equal(articleAfterUrl('', '', url('nikko'), offered), '') // another idea's article: not linked
  assert.equal(articleAfterUrl('bali', url('bali'), url('kyoto'), offered), 'kyoto') // switched
  assert.equal(articleAfterUrl('bali', url('bali'), '', offered), '') // cleared the address that linked it
  assert.equal(articleAfterUrl('bali', '', 'https://instagram.com/p/1', offered), 'bali') // linked on Blog Articles, unrelated address: kept

  // Linking a published article on Blog Articles also fills an empty Blog link; a draft's doesn't, nor a filled one.
  const blogIdea = { id: 'b', platforms: ['blog'], publications: { blog: { status: 'posted', date: '2026-12-23', url: '', verified: true } } }
  assert.equal(relink([blogIdea], 'kyoto', 'b', { published: true })[0].publications.blog.url, url('kyoto'))
  assert.equal(relink([blogIdea], 'kyoto', 'b')[0].publications.blog.url, '')
  const filled = { ...blogIdea, publications: { blog: { ...blogIdea.publications.blog, url: 'https://old.example/' } } }
  assert.equal(relink([filled], 'kyoto', 'b', { published: true })[0].publications.blog.url, 'https://old.example/')
  const reel = { id: 'r', platforms: ['ig-reel'], publications: {} }
  assert.equal(relink([reel], 'kyoto', 'r', { published: true })[0].publications.blog, undefined)
})
