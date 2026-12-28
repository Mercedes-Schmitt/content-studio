// Social media accounts: the rules shared by the website, its save check and the API.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  accountPlatformFor, accountProblem, accountsForPublication, autoAccount, cleanHandle, linkPublications, publicationsOfAccount,
  unlinkedPublications, withAutoAccounts,
} from './accounts.mjs'
import { cleanCards } from '../server/planner.mjs'

const account = (id, platform, handle, extra = {}) => ({ id, kind: 'account', title: handle, platform, handle, ...extra })
const idea = (id, platforms, publications = {}) => ({ id, kind: 'content', title: `Idea ${id}`, platforms, publications })

test('several accounts on the same platform are kept, each on its own network', () => {
  const cards = cleanCards([account('a1', 'instagram', 'mercedes.schmitt'), account('a2', 'instagram', 'actuallyonmymind'), account('a3', 'tiktok', 'actuallyonmymind')])
  assert.deepEqual(cards.map((card) => [card.id, card.kind, card.platform, card.handle]), [['a1', 'account', 'instagram', 'mercedes.schmitt'], ['a2', 'account', 'instagram', 'actuallyonmymind'], ['a3', 'account', 'tiktok', 'actuallyonmymind']])
  assert.deepEqual(accountsForPublication(cards, 'ig-reel').map((item) => item.id), ['a2', 'a1']) // by handle
  assert.deepEqual(accountsForPublication(cards, 'tiktok').map((item) => item.id), ['a3'])
  assert.deepEqual(accountsForPublication(cards, 'blog'), [])
  assert.deepEqual(['ig-reel', 'ig-post', 'tiktok', 'yt-short', 'yt-long', 'blog'].map(accountPlatformFor), ['instagram', 'instagram', 'tiktok', 'youtube', 'youtube', ''])
})

test('handles: the @ is optional, odd characters are refused, and an account without a valid handle or platform is dropped', () => {
  assert.equal(cleanHandle('  @Mercedes.Schmitt '), 'Mercedes.Schmitt')
  assert.equal(cleanHandle('has space'), '')
  assert.equal(cleanHandle('@'), '')
  assert.deepEqual(cleanCards([account('x', 'facebook', 'me'), account('y', 'instagram', 'bad handle'), account('z', 'youtube', '@ok_one')]).map((card) => card.id), ['z'])
})

test('duplicate handles on the same platform are refused (ignoring case and the @, archived ones too); other platforms are fine', () => {
  const cards = [account('a1', 'instagram', 'ActuallyOnMyMind'), account('a2', 'youtube', 'old', { archived: true })]
  assert.match(accountProblem(cards, { platform: 'instagram', handle: '@actuallyonmymind' }), /already set up on Instagram/)
  assert.equal(accountProblem(cards, { platform: 'tiktok', handle: 'actuallyonmymind' }), '')
  assert.match(accountProblem(cards, { platform: 'youtube', handle: 'OLD' }), /\(archived\)/)
  assert.equal(accountProblem(cards, { platform: 'instagram', handle: 'actuallyonmymind', id: 'a1' }), '') // editing itself
  assert.match(accountProblem(cards, { platform: 'instagram', handle: '' }), /Enter the account handle/)
  assert.match(accountProblem(cards, { platform: '', handle: 'x' }), /Pick a platform/)
})

test('one active account: a newly added platform is linked to it on its own; several or none: nothing is picked', () => {
  const one = [account('ig', 'instagram', 'me')]
  assert.equal(autoAccount(one, 'ig-reel'), 'ig')
  const added = withAutoAccounts(idea('i', ['ig-reel', 'blog']), null, one)
  assert.equal(added.publications['ig-reel'].account, 'ig')
  assert.equal(added.publications.blog, undefined)
  const two = [...one, account('ig2', 'instagram', 'other')]
  assert.equal(autoAccount(two, 'ig-reel'), '')
  assert.equal(withAutoAccounts(idea('i', ['ig-reel']), null, two).publications['ig-reel'], undefined)
  assert.equal(autoAccount([account('ig', 'instagram', 'me', { archived: true })], 'ig-reel'), '') // archived doesn't count
  assert.equal(autoAccount([], 'tiktok'), '')
})

test('platforms already on the idea are never linked on their own: only ones added now', () => {
  const cards = [account('ig', 'instagram', 'me'), account('tt', 'tiktok', 'me')]
  const before = idea('i', ['ig-reel'], { 'ig-reel': { status: 'posted', date: '2026-12-01', url: '', verified: true } })
  const after = withAutoAccounts({ ...before, platforms: ['tiktok', 'ig-reel'] }, before, cards)
  assert.equal(after.publications['ig-reel'].account, undefined)
  assert.equal(after.publications.tiktok.account, 'tt')
})

test('a publication can only be linked to an existing account on the right network; the link survives with nothing else recorded', () => {
  const cards = cleanCards([
    account('ig', 'instagram', 'me'), account('yt', 'youtube', 'me'),
    idea('i', ['ig-reel', 'tiktok', 'yt-short', 'blog'], {
      'ig-reel': { status: 'not-posted', account: 'ig' }, // kept, though nothing else is recorded
      tiktok: { status: 'posted', date: '2026-12-01', account: 'ig' }, // an Instagram account can't post to TikTok
      'yt-short': { status: 'not-posted', account: 'missing' }, // no such account
      blog: { status: 'posted', date: '2026-12-01', account: 'ig' }, // the blog has no account
    }),
  ])
  const pubs = cards.find((card) => card.id === 'i').publications
  assert.equal(pubs['ig-reel'].account, 'ig')
  assert.equal(pubs.tiktok.account, undefined)
  assert.equal(pubs.tiktok.status, 'posted') // the rest of the record is kept
  assert.equal(pubs['yt-short'], undefined) // nothing left in it
  assert.equal(pubs.blog.account, undefined)
})

test('changing a handle keeps every link (they use the id); archiving keeps the history but takes it off the choices', () => {
  const linked = idea('i', ['ig-reel'], { 'ig-reel': { status: 'posted', date: '2026-12-01', account: 'ig' } })
  const renamed = cleanCards([account('ig', 'instagram', 'new.handle'), linked])
  assert.equal(renamed.find((card) => card.id === 'i').publications['ig-reel'].account, 'ig')
  const archived = cleanCards([account('ig', 'instagram', 'me', { archived: true, archivedAt: '2026-12-28T00:00:00Z' }), linked])
  assert.equal(archived[0].archived, true)
  assert.deepEqual(publicationsOfAccount(archived, 'ig').map((item) => item.card.id), ['i'])
  assert.deepEqual(accountsForPublication(archived, 'ig-reel'), [])
})

test('existing publications: listed per network until linked, and linked only when asked (dates unchanged)', () => {
  const cards = [
    idea('a', ['ig-reel', 'ig-post', 'tiktok'], { 'ig-reel': { status: 'posted', date: '2026-11-01', url: '', verified: true } }),
    idea('b', ['ig-post'], { 'ig-post': { status: 'posted', date: '2026-10-01', url: '', verified: true, account: 'other' } }),
    idea('c', ['blog']),
  ]
  const items = unlinkedPublications(cards, 'instagram')
  assert.deepEqual(items.map((item) => `${item.card.id}:${item.platform}`), ['a:ig-reel', 'a:ig-post'])
  const [changed] = linkPublications(items, 'ig')
  assert.equal(changed.id, 'a')
  assert.deepEqual(changed.publications['ig-reel'], { status: 'posted', date: '2026-11-01', url: '', verified: true, account: 'ig' })
  assert.equal(changed.publications['ig-post'].account, 'ig')
  assert.equal(changed.publications.tiktok, undefined)
})

test('the accounts migration file has exactly the same API functions as studio-api.sql', () => {
  const block = (file) => {
    const text = readFileSync(new URL(`../supabase/${file}`, import.meta.url), 'utf8')
    return text.slice(text.indexOf('-- STUDIO_API_FUNCTIONS_START'), text.indexOf('-- STUDIO_API_FUNCTIONS_END'))
  }
  assert.ok(block('studio-api.sql').includes("'account'"))
  assert.equal(block('studio-accounts.sql'), block('studio-api.sql'))
})
