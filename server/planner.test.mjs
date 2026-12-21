import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanCards } from './planner.mjs'
import { mergeSeoReport, seoKey } from './seo.mjs'

let counter = 0
const ids = () => `id-${++counter}`

const REPORT = {
  as_of: '2026-12-02',
  todos: [
    { task: 'Add alt text to 12 images', site: 'actuallyonmymind.com', impact: 'High', effort: 'Easy', area: '5', where: 'apps/blog/src/content' },
    { task: 'Shorten 3 page titles', site: 'actuallyonmymind.com', impact: 'Medium', effort: 'Easy', area: '3', where: 'post frontmatter' },
  ],
}

test('SEO to-dos are added with the report impact as their priority, next to content cards', () => {
  const content = { id: 'c', kind: 'content', title: 'Penang reel', priority: 'high', stage: 'idea' }
  const cards = mergeSeoReport([content], REPORT, [{ url: 'https://actuallyonmymind.com/nikko/', published: '2026-11-30', requested: null }], { now: 'T', newId: ids })
  assert.equal(cards.length, 4)
  assert.deepEqual(cards[0], content)
  const alt = cards.find((card) => card.title.startsWith('Add alt text'))
  assert.equal(alt.kind, 'seo')
  assert.equal(alt.priority, 'high')
  assert.equal(alt.effort, 'Easy')
  const indexing = cards.find((card) => card.title.startsWith('Request indexing'))
  assert.equal(indexing.priority, 'high')
  assert.equal(indexing.site, 'actuallyonmymind.com')
})

test('a priority you changed sticks; the report updates the rest', () => {
  const first = mergeSeoReport([], REPORT, [], { now: 'T1', newId: ids })
  const changed = first.map((card) => (card.title.startsWith('Shorten') ? { ...card, priority: 'low' } : card))
  const nextReport = { todos: REPORT.todos.map((todo) => ({ ...todo, impact: 'Low' })) }
  const second = mergeSeoReport(changed, nextReport, [], { now: 'T2', newId: ids })
  assert.equal(second.length, 2) // same to-dos, no duplicates
  assert.equal(second.find((card) => card.title.startsWith('Shorten')).priority, 'low') // yours
  assert.equal(second.find((card) => card.title.startsWith('Add alt')).priority, 'low') // followed the report
})

test('a to-do the report no longer lists is marked done, and comes back if the report lists it again', () => {
  const first = mergeSeoReport([], REPORT, [], { now: 'T1', newId: ids })
  const fixed = mergeSeoReport(first, { todos: [REPORT.todos[1]] }, [], { now: 'T2', newId: ids })
  const alt = fixed.find((card) => card.seoKey === seoKey(REPORT.todos[0]))
  assert.equal(alt.done, true)
  assert.equal(alt.doneBy, 'report')
  const back = mergeSeoReport(fixed, REPORT, [], { now: 'T3', newId: ids })
  assert.equal(back.find((card) => card.seoKey === alt.seoKey).done, false)
})

test('a to-do you ticked off stays done even if the report still lists it', () => {
  const first = mergeSeoReport([], REPORT, [], { now: 'T1', newId: ids })
  const ticked = first.map((card) => ({ ...card, done: true, doneBy: 'me' }))
  assert.ok(mergeSeoReport(ticked, REPORT, [], { now: 'T2', newId: ids }).every((card) => card.done))
})

test('an SEO to-do you added by hand is left alone by the report', () => {
  const mine = { id: 'm', kind: 'seo', seoKey: '', title: 'Set up Bing Webmaster Tools', priority: 'high', done: false, doneBy: '' }
  const cards = mergeSeoReport([mine], REPORT, [], { now: 'T', newId: ids })
  assert.deepEqual(cards.find((card) => card.id === 'm'), mine)
})

test('a to-do remembers when it was completed, and loses that date if it is reopened', () => {
  const [card] = cleanCards([{ id: 'a', kind: 'seo', title: 'Fix it', done: true, doneBy: 'me', doneAt: '2026-12-14T10:00:00.000Z' }])
  assert.equal(card.doneAt, '2026-12-14T10:00:00.000Z')
  assert.equal(cleanCards([{ id: 'a', kind: 'seo', title: 'Fix it', done: false, doneAt: '2026-12-14T10:00:00.000Z' }])[0].doneAt, '')
})

test('a report finishing a to-do records when', () => {
  const old = [{ id: 'a', kind: 'seo', seoKey: 'k1', title: 'Gone from report', done: false }]
  const [card] = mergeSeoReport(old, { todos: [] }, [], { now: '2026-12-15T01:00:00.000Z' })
  assert.deepEqual([card.done, card.doneBy, card.doneAt], [true, 'report', '2026-12-15T01:00:00.000Z'])
})

test('an idea saved before the new fields existed stays valid and gets blank extras', () => {
  const [card] = cleanCards([{ id: 'old', kind: 'content', title: 'Penang reel', phase: 'production', hooks: ['Hook'], platform: 'tiktok' }])
  assert.equal(card.title, 'Penang reel')
  assert.equal(card.phase, 'production')
  assert.deepEqual(card.hooks, ['Hook'])
  assert.deepEqual(
    { destination: card.destination, seriesId: card.seriesId, pillar: card.pillar, footage: card.footage, effort: card.effort, preferredHook: card.preferredHook, shots: card.shots },
    { destination: '', seriesId: '', pillar: '', footage: '', effort: '', preferredHook: '', shots: [] },
  )
})

test('the new idea fields are kept when valid and blanked when not', () => {
  const cards = cleanCards([
    { id: 's1', kind: 'series', title: '  Japan by train  ' },
    {
      id: 'c', kind: 'content', title: 'Kyoto at night', destination: ' Kyoto ', seriesId: 's1', pillar: 'storytelling', footage: 'partial', effort: 'high',
      hooks: ['First hook', 'Second hook'], preferredHook: 'Second hook',
      shots: [{ id: 'a', text: 'Torii gates', done: true }, { id: 'b', text: '  ' }, { id: 'a', text: 'dup id' }, { text: 'no id' }, { id: 'c', text: 'Lanterns', done: 'yes' }],
    },
    { id: 'd', kind: 'content', title: 'Bad values', pillar: 'drama', footage: 'maybe', effort: 'Hard', preferredHook: 'Not one of its hooks', hooks: ['Only hook'], shots: 'nope' },
  ])
  const [series, good, bad] = cards
  assert.equal(series.title, 'Japan by train')
  assert.equal(good.destination, 'Kyoto')
  assert.equal(good.seriesId, 's1')
  assert.equal(good.pillar, 'storytelling')
  assert.equal(good.footage, 'partial')
  assert.equal(good.effort, 'high')
  assert.equal(good.preferredHook, 'Second hook')
  assert.deepEqual(good.shots, [{ id: 'a', text: 'Torii gates', done: true }, { id: 'c', text: 'Lanterns', done: false }])
  assert.deepEqual([bad.pillar, bad.footage, bad.effort, bad.preferredHook, bad.shots], ['', '', '', '', []])
})

test('an idea pointing at a series that no longer exists is left with no series', () => {
  const cards = cleanCards([{ id: 'c', kind: 'content', title: 'Orphan', seriesId: 'gone' }])
  assert.equal(cards[0].seriesId, '')
})

test('series cards are kept as their own category, so the planner and SEO pages ignore them', () => {
  const [series] = cleanCards([{ id: 's', kind: 'series', title: 'Singapore weekends' }])
  assert.equal(series.kind, 'series')
  assert.equal(series.phase, undefined)
})

test('blog ideas keep their platform and a full-length article draft; older ideas are untouched', () => {
  const article = 'word '.repeat(9000).trim() // ~45,000 characters, past the old 5,000 caption limit
  const [blog, old] = cleanCards([
    { id: 'b', kind: 'content', title: 'Rail pass guide', platform: 'blog', phase: 'scheduled', postDate: '2027-02-01', caption: article, script: 'Outline' },
    { id: 'o', kind: 'content', title: 'Penang reel', platforms: ['TikTok'] },
  ])
  assert.deepEqual(blog.platforms, ['blog'])
  assert.equal(blog.phase, 'scheduled')
  assert.equal(blog.postDate, '2027-02-01')
  assert.equal(blog.caption, article)
  assert.deepEqual(old.platforms, ['tiktok'])
  assert.deepEqual(cleanCards([{ id: 'g', kind: 'content', title: 'Old', platforms: ['Blog post'] }])[0].platforms, ['blog'])
})

test('migration: every existing platform association is kept, whichever shape it was saved in', () => {
  const [single, none, many, legacyText, oldPage, blank, junk] = cleanCards([
    { id: '1', kind: 'content', title: 'Saved with one platform', platform: 'yt-long' },
    { id: '2', kind: 'content', title: 'Saved with none', platform: '' },
    { id: '3', kind: 'content', title: 'New shape', platforms: ['blog', 'tiktok', 'blog'] },
    { id: '4', kind: 'content', title: 'Free text from long ago', platforms: ['Instagram Reels'] },
    // A page opened before the update still sends its single platform alongside the list it loaded: it's added.
    { id: '5', kind: 'content', title: 'From an out-of-date page', platforms: ['blog'], platform: 'tiktok' },
    // ...and a blank single platform from such a page never wipes the list.
    { id: '6', kind: 'content', title: 'Out-of-date page, no platform picked', platforms: ['blog', 'ig-post'], platform: '' },
    { id: '7', kind: 'content', title: 'Unknown platform', platform: 'myspace' },
  ])
  assert.deepEqual(single.platforms, ['yt-long'])
  assert.deepEqual(none.platforms, [])
  assert.deepEqual(many.platforms, ['tiktok', 'blog'])
  assert.deepEqual(legacyText.platforms, ['ig-reel'])
  assert.deepEqual(oldPage.platforms, ['tiktok', 'blog'])
  assert.deepEqual(blank.platforms, ['ig-post', 'blog'])
  assert.deepEqual(junk.platforms, [])
  // Saved in the new shape only.
  for (const card of [single, many, oldPage]) assert.equal('platform' in card, false)
  // Cleaning twice changes nothing.
  assert.deepEqual(cleanCards([single, none, many, legacyText, oldPage, blank, junk]), [single, none, many, legacyText, oldPage, blank, junk])
})

test('posted is kept as a phase; cards from before phases with the old "posted" stage become Posted', () => {
  const [posted, oldPosted, oldReady, bad] = cleanCards([
    { id: 'a', kind: 'content', title: 'Out now', phase: 'posted' },
    { id: 'b', kind: 'content', title: 'Old posted', stage: 'posted' },
    { id: 'c', kind: 'content', title: 'Old ready', stage: 'ready' },
    { id: 'd', kind: 'content', title: 'Unknown', phase: 'published' },
  ])
  assert.deepEqual([posted.phase, oldPosted.phase, oldReady.phase, bad.phase], ['posted', 'posted', 'scheduled', 'concept'])
})
