// Per-platform publishing (shared/publishing.mjs): statuses, dates, the Posted phase, and old ideas carried over.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyPhase, cleanPublications, confirmDate, ideaPublicationStatus, isFullyPosted, isPublished, isUrl, postedOn, publicationOf, publicationsOf, setPublication, syncPhase,
} from './publishing.mjs'

const TODAY = '2026-12-22'
const idea = (fields) => ({ kind: 'content', title: 'Idea', phase: 'production', platforms: [], publications: {}, postDate: '', ...fields })

test('single platform: mark posted (today by default), change the date for an older post, add a link', () => {
  let card = idea({ platforms: ['ig-reel'] })
  assert.equal(ideaPublicationStatus(card), 'not-posted')
  card = setPublication(card, 'ig-reel', { status: 'posted' }, TODAY)
  assert.deepEqual(publicationOf(card, 'ig-reel'), { status: 'posted', date: TODAY, url: '', verified: true })
  assert.equal(card.phase, 'posted') // every platform posted: the idea is Posted
  card = setPublication(card, 'ig-reel', { date: '2026-11-02', url: 'https://instagram.com/reel/abc' }, TODAY)
  assert.deepEqual(publicationOf(card, 'ig-reel'), { status: 'posted', date: '2026-11-02', url: 'https://instagram.com/reel/abc', verified: true })
})

test('several platforms: each on its own, partially posted until all are, and adding one leaves the others alone', () => {
  let card = idea({ platforms: ['tiktok', 'ig-reel', 'blog'] })
  card = setPublication(card, 'tiktok', { status: 'posted', date: '2026-12-01' }, TODAY)
  assert.equal(ideaPublicationStatus(card), 'partially-posted')
  assert.equal(card.phase, 'production') // the creative phase is untouched while partly posted
  card = setPublication(card, 'ig-reel', { status: 'scheduled' }, TODAY)
  assert.deepEqual(publicationsOf(card).map((item) => [item.platform, item.status, item.date]), [['tiktok', 'posted', '2026-12-01'], ['ig-reel', 'scheduled', ''], ['blog', 'not-posted', '']])
  card = setPublication(card, 'ig-reel', { status: 'posted', date: '2026-12-05' }, TODAY)
  card = setPublication(card, 'blog', { status: 'posted' }, TODAY)
  assert.equal(ideaPublicationStatus(card), 'posted')
  assert.equal(card.phase, 'posted')
  assert.deepEqual(postedOn(card).map((item) => item.date), ['2026-12-01', '2026-12-05', TODAY]) // different days, each kept

  // Adding a platform: the others keep their details; the idea is partly posted again and leaves the Posted phase.
  const before = JSON.stringify(card.publications)
  const added = syncPhase({ ...card, platforms: ['tiktok', 'ig-reel', 'ig-post', 'blog'] })
  assert.equal(JSON.stringify(added.publications), before)
  assert.deepEqual([ideaPublicationStatus(added), added.phase], ['partially-posted', 'scheduled'])
})

test('unticking a platform by mistake and ticking it again keeps its details', () => {
  let card = setPublication(idea({ platforms: ['tiktok', 'blog'] }), 'blog', { status: 'posted', date: '2026-12-10', url: 'https://example.com/post' }, TODAY)
  card = syncPhase({ ...card, platforms: ['tiktok'] })
  assert.equal(publicationsOf(card).length, 1)
  card = syncPhase({ ...card, platforms: ['tiktok', 'blog'] })
  assert.deepEqual(publicationOf(card, 'blog'), { status: 'posted', date: '2026-12-10', url: 'https://example.com/post', verified: true })
})

test('the Posted phase: picking it marks every platform posted; moving away marks them scheduled and keeps their dates', () => {
  let card = setPublication(idea({ platforms: ['tiktok', 'ig-reel'] }), 'tiktok', { status: 'posted', date: '2026-12-01' }, TODAY)
  card = applyPhase(card, 'posted', TODAY)
  assert.deepEqual(publicationsOf(card).map((item) => [item.platform, item.status, item.date]), [['tiktok', 'posted', '2026-12-01'], ['ig-reel', 'posted', TODAY]])
  card = applyPhase(card, 'production', TODAY)
  assert.deepEqual(publicationsOf(card).map((item) => [item.status, item.date]), [['scheduled', '2026-12-01'], ['scheduled', TODAY]])
  assert.equal(isPublished(card), false)
  // An idea with no platforms keeps whatever phase is picked.
  assert.equal(applyPhase(idea({}), 'posted', TODAY).phase, 'posted')
  assert.equal(ideaPublicationStatus(idea({ phase: 'posted' })), 'posted')
})

test('old ideas: a single-platform Posted idea gets its target date as an unverified published date; nothing is made up', () => {
  // One platform with a target date: carried over, flagged unverified.
  assert.deepEqual(cleanPublications({ phase: 'posted', platforms: ['ig-reel'], postDate: '2026-11-30' }), { 'ig-reel': { status: 'posted', date: '2026-11-30', url: '', verified: false } })
  // One platform, no date: posted, undated.
  assert.deepEqual(cleanPublications({ phase: 'posted', platforms: ['ig-reel'] }), { 'ig-reel': { status: 'posted', date: '', url: '', verified: true } })
  // Several platforms: posted on each, but no date assumed for any.
  assert.deepEqual(cleanPublications({ phase: 'posted', platforms: ['tiktok', 'blog'], postDate: '2026-11-30' }), {
    tiktok: { status: 'posted', date: '', url: '', verified: true }, blog: { status: 'posted', date: '', url: '', verified: true },
  })
  // Not posted: nothing.
  assert.deepEqual(cleanPublications({ phase: 'scheduled', platforms: ['tiktok'], postDate: '2026-11-30' }), {})
  // Already in the new shape: kept, not carried over again.
  assert.deepEqual(cleanPublications({ phase: 'posted', platforms: ['tiktok'], postDate: '2026-11-30', publications: { tiktok: { status: 'scheduled' } } }), { tiktok: { status: 'scheduled', date: '', url: '', verified: true } })
})

test('confirming a carried-over date, or setting one, marks it verified', () => {
  const migrated = idea({ phase: 'posted', platforms: ['ig-reel'], publications: { 'ig-reel': { status: 'posted', date: '2026-11-30', url: '', verified: false } } })
  assert.equal(publicationOf(confirmDate(migrated, 'ig-reel'), 'ig-reel').verified, true)
  assert.equal(publicationOf(setPublication(migrated, 'ig-reel', { date: '2026-11-29' }, TODAY), 'ig-reel').verified, true)
  assert.equal(publicationOf(setPublication(migrated, 'ig-reel', { url: 'https://instagram.com/p/x' }, TODAY), 'ig-reel').verified, false) // a link doesn't confirm the date
})

test('stored details are cleaned: bad statuses, dates and links are dropped, empty records removed', () => {
  assert.deepEqual(cleanPublications({ platforms: ['tiktok'], publications: {
    tiktok: { status: 'live', date: '30/11/2026', url: 'javascript:alert(1)' },
    'ig-reel': { status: 'posted', date: '2026-11-30', url: ' https://instagram.com/reel/1 ', verified: false },
    myspace: { status: 'posted' },
  } }), { 'ig-reel': { status: 'posted', date: '2026-11-30', url: 'https://instagram.com/reel/1', verified: false } })
  assert.deepEqual([isUrl('https://a.b/c'), isUrl('http://a.b'), isUrl('ftp://a.b'), isUrl('https://a b')], [true, true, false, false])
  assert.equal(isFullyPosted(idea({ platforms: [] })), false)
})
