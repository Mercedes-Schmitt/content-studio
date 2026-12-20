import test from 'node:test'
import assert from 'node:assert/strict'
import { loadShare, markShared, parseStory, threadKey, undoShared, weekOf, weeklyPicks } from './share.mjs'

// An in-memory studio_kv.
const fakeKv = () => {
  const data = new Map()
  return { get: async (key) => data.get(key) ?? null, set: async (key, value) => { data.set(key, structuredClone(value)) } }
}

const story = (title, draft, answers) => `---
title: "${title}"
draft: ${draft}
---

<QuickAnswers items={[
${answers.map(([q, a]) => `  ["${q}", "${a}"],`).join('\n')}
]} />
`

test('reads a story’s title, draft flag and Quick answers (trailing comma and *emphasis* allowed)', () => {
  const parsed = parseStory('nikko-3-nights', story('Is Nikko *Worth It?*', false, [['Is it cheap?', 'Yes, about $300.']]))
  assert.deepEqual(parsed, { slug: 'nikko-3-nights', title: 'Is Nikko Worth It?', draft: false, points: [{ q: 'Is it cheap?', a: 'Yes, about $300.' }] })
  assert.equal(parseStory('x', story('Draft', true, [])).draft, true)
})

test('weeks start on Monday', () => {
  assert.equal(weekOf(new Date(2026, 11, 8)).start, '2026-12-07')
  assert.equal(weekOf(new Date(2026, 11, 13)).start, '2026-12-07')
  assert.equal(weekOf(new Date(2026, 11, 14)).number, weekOf(new Date(2026, 11, 7)).number + 1)
})

test('picks up to three published stories a week, rotating stories and subreddits, never drafts', () => {
  const stories = ['a', 'b', 'c', 'd'].map((slug) => ({ slug, title: slug, draft: false, points: [] })).concat({ slug: 'e', title: 'e', draft: true, points: [] })
  const topics = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((slug) => [slug, { query: slug, subs: ['one', 'two'] }]))
  const week = weekOf(new Date(2026, 11, 8))
  const next = { ...week, number: week.number + 1 }
  const now = weeklyPicks(stories, week, topics)
  assert.equal(now.length, 3)
  assert.ok(now.every((pick) => pick.slug !== 'e'))
  assert.notDeepEqual(now.map((p) => p.slug), weeklyPicks(stories, next, topics).map((p) => p.slug))
  assert.match(now[0].search, /^https:\/\/www\.reddit\.com\/r\/(one|two)\/search\/\?q=.+&restrict_sr=1&sort=new&t=week$/)
  assert.equal(weeklyPicks(stories.slice(0, 1), week, topics).length, 1)
})

test('recognises the same thread however the link was copied', () => {
  const key = threadKey('https://www.reddit.com/r/JapanTravel/comments/1abc2d/is_nikko_worth_it/?share_id=x')
  assert.equal(key, 'japantravel/1abc2d')
  assert.equal(threadKey('https://old.reddit.com/r/japantravel/comments/1ABC2D/'), key)
  assert.equal(threadKey('https://example.com/r/x'), null)
})

test('marks a pick done, refuses a thread answered before, and can undo', async () => {
  const kv = fakeKv()
  const stories = [{ slug: 'nikko-3-nights', title: 'Nikko', draft: false, points: [{ q: 'Q?', a: 'A.' }] }]
  const now = new Date(2026, 11, 8)
  const before = await loadShare(kv, { stories, now })
  assert.equal(before.picks.length, 1)
  assert.equal(before.picks[0].done, '')
  const pick = before.picks[0].id
  const thread = 'https://www.reddit.com/r/JapanTravel/comments/1abc2d/nikko/'
  assert.ok((await markShared(kv, { pick, thread, slug: 'nikko-3-nights' })).state)
  const again = await markShared(kv, { thread: 'https://reddit.com/r/japantravel/comments/1abc2d', slug: 'nikko-3-nights' })
  assert.equal(again.duplicate, true)
  assert.match(again.error, /already answered/)
  assert.equal((await markShared(kv, { thread: 'not a link' })).error, 'That doesn’t look like a Reddit thread link.')
  const after = await loadShare(kv, { stories, now })
  assert.ok(after.picks[0].done)
  assert.equal(after.answered.length, 1)
  await undoShared(kv, pick)
  assert.equal((await loadShare(kv, { stories, now })).picks[0].done, '')
})
