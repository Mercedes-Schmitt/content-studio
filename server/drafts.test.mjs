// Drafts (server/drafts.mjs): reading a story's status, editing only the right frontmatter lines, publishing,
// scheduling and the cron run, against an in-memory GitHub. Never touches the real site repo.
import test from 'node:test'
import assert from 'node:assert/strict'
import { cancelSchedule, dueDrafts, field, listDrafts, listStories, publishBlock, publishDraft, readDraft, runSchedule, scheduleBlock, scheduleDraft, setFields, splitStories } from './drafts.mjs'
import { fakeGithub, story } from './testing/fakeGithub.mjs'
import { handle } from './router.mjs'

const READY = story({ title: '"Bali on *$30* a day"', description: '"A cheap week in Bali."', date: '2026-12-01', '# a comment M left': '', draft: 'true', needs_verification: 'true' })
const BLOCKED = story({ title: '"Where to stay in Singapore"', description: '""', date: '2026-12-07', draft: 'true' }, 'Text <Todo>price</Todo> and <Todo block>more</Todo>.\n<PhotoSlot label="River" />')
const LIVE = story({ title: '"Kyoto"', description: '"Night walk."', date: '2026-11-25', draft: 'false', needs_verification: 'false' })
const files = () => ({ 'bali.mdx': READY, 'where-to-stay.mdx': BLOCKED, 'kyoto.mdx': LIVE })

test('reading a story: title, flags, schedule and what blocks it', () => {
  assert.equal(field(READY, 'title'), 'Bali on *$30* a day')
  assert.equal(field(READY, 'missing'), undefined)
  assert.deepEqual(readDraft('bali', READY), { slug: 'bali', title: 'Bali on $30 a day', date: '2026-12-01', draft: true, needsVerification: true, publishAt: '', problems: [], ready: true })
  const blocked = readDraft('where-to-stay', BLOCKED)
  assert.deepEqual(blocked.problems, ['No description', '2 “To fill” marks left', '1 photo placeholder left'])
  assert.equal(blocked.ready, false)
  assert.equal(readDraft('kyoto', LIVE).draft, false)
  // A draft with no draft line at all is a draft (the site's default); a broken publish time is ignored.
  assert.equal(readDraft('x', story({ title: 'X', description: 'Y', publishAt: '"soon"' })).draft, true)
  assert.equal(readDraft('x', story({ title: 'X', description: 'Y', publishAt: '"soon"' })).publishAt, '')
})

test('editing frontmatter changes only the named lines, keeps comments and the body, and adds missing ones before draft', () => {
  const next = setFields(READY, { draft: 'false', date: '2026-12-23', publishAt: '"2026-12-28T09:00"' })
  assert.match(next, /^draft: false$/m)
  assert.match(next, /^date: 2026-12-23$/m)
  assert.match(next, /# a comment M left/)
  assert.ok(next.indexOf('publishAt:') < next.indexOf('draft:'), 'added before draft')
  assert.ok(next.endsWith('\n\nSome text.\n'))
  const removed = setFields(next, { publishAt: null })
  assert.doesNotMatch(removed, /publishAt/)
  assert.equal(setFields(READY, {}), READY)
  assert.throws(() => setFields('no frontmatter', { draft: 'false' }))
})

test('what may be published, and when', () => {
  const draft = readDraft('bali', READY)
  assert.equal(publishBlock(draft), 'Confirm the facts are checked first.')
  assert.equal(publishBlock(draft, { factsChecked: true }), '')
  assert.match(publishBlock(readDraft('w', BLOCKED), { factsChecked: true }), /^Not ready yet: No description/)
  assert.equal(publishBlock(readDraft('k', LIVE), { factsChecked: true }), 'This story is already published.')
  const now = '2026-12-23T10:00'
  assert.equal(scheduleBlock('2026-12-23T10:15', now), '')
  assert.equal(scheduleBlock('2026-12-23T10:00', now), 'Pick a time in the future.')
  assert.equal(scheduleBlock('2026-12-22T23:59', now), 'Pick a time in the future.')
  assert.equal(scheduleBlock('2027-02-30T09:00', now), 'That date doesn’t exist.')
  assert.equal(scheduleBlock('', now), 'Pick a date and time.')
  assert.equal(scheduleBlock('2026-12-28 09:00', now), 'Pick a date and time.')
  // Due: scheduled at or before now, and still a draft. Across the year end too.
  const drafts = [{ slug: 'a', draft: true, publishAt: '2026-12-31T23:45' }, { slug: 'b', draft: true, publishAt: '2027-01-01T00:15' }, { slug: 'c', draft: true, publishAt: '' }, { slug: 'd', draft: false, publishAt: '2026-01-01T00:00' }]
  assert.deepEqual(dueDrafts(drafts, '2027-01-01T00:00').map((d) => d.slug), ['a'])
  assert.deepEqual(dueDrafts(drafts, '2027-01-01T00:15').map((d) => d.slug), ['a', 'b'])
})

test('listing stories: drafts oldest first, published newest first; a read-only token is enough', async () => {
  const gh = fakeGithub({ ...files(), 'nikko.mdx': story({ title: 'Nikko', description: 'D', date: '2026-12-10', draft: 'false' }) })
  assert.deepEqual((await listDrafts(gh.readOnlyEnv, { fetchImpl: gh.fetchImpl })).map((d) => d.slug), ['bali', 'where-to-stay'])
  const { drafts, published } = splitStories(await listStories(gh.readOnlyEnv, { fetchImpl: gh.fetchImpl }))
  assert.deepEqual([drafts.map((d) => d.slug), published.map((d) => d.slug)], [['bali', 'where-to-stay'], ['nikko', 'kyoto']])
})

test('publishing: a ready story goes live dated today; blocked, unchecked and read-only attempts change nothing', async () => {
  const gh = fakeGithub(files())
  const opts = { fetchImpl: gh.fetchImpl }
  await assert.rejects(publishDraft(gh.readOnlyEnv, { slug: 'bali', factsChecked: true, today: '2026-12-23' }, opts), /publish token/)
  await assert.rejects(publishDraft(gh.env, { slug: 'bali', today: '2026-12-23' }, opts), /facts/)
  await assert.rejects(publishDraft(gh.env, { slug: 'where-to-stay', factsChecked: true, today: '2026-12-23' }, opts), /Not ready/)
  await assert.rejects(publishDraft(gh.env, { slug: '../secrets', factsChecked: true, today: '2026-12-23' }, opts), /wasn’t found/)
  await assert.rejects(publishDraft(gh.env, { slug: 'nope', factsChecked: true, today: '2026-12-23' }, opts), /wasn’t found/)
  assert.equal(gh.commits.length, 0)
  assert.deepEqual(await publishDraft(gh.env, { slug: 'bali', factsChecked: true, today: '2026-12-23' }, opts), { slug: 'bali', title: 'Bali on $30 a day' })
  const source = gh.files.get('bali.mdx')
  assert.deepEqual([field(source, 'draft'), field(source, 'date'), field(source, 'needs_verification')], ['false', '2026-12-23', 'false'])
  assert.deepEqual(gh.commits, [{ file: 'bali.mdx', message: "Publish 'Bali on $30 a day' from Content Studio", branch: 'main' }])
  await assert.rejects(publishDraft(gh.env, { slug: 'bali', factsChecked: true, today: '2026-12-23' }, opts), /already published/)
})

test('scheduling: sets the time and confirms the facts, can be moved or cancelled, and the cron publishes it when due', async () => {
  const gh = fakeGithub(files())
  const opts = { fetchImpl: gh.fetchImpl }
  const now = '2026-12-23T10:00'
  await assert.rejects(scheduleDraft(gh.env, { slug: 'bali', at: '2026-12-23T09:00', factsChecked: true, now }, opts), /future/)
  await assert.rejects(scheduleDraft(gh.env, { slug: 'bali', at: '2026-12-28T09:00', factsChecked: false, now }, opts), /facts/)
  await assert.rejects(scheduleDraft(gh.env, { slug: 'where-to-stay', at: '2026-12-28T09:00', factsChecked: true, now }, opts), /Not ready/)
  await scheduleDraft(gh.env, { slug: 'bali', at: '2026-12-28T09:00', factsChecked: true, now }, opts)
  let draft = readDraft('bali', gh.files.get('bali.mdx'))
  assert.deepEqual([draft.draft, draft.publishAt, draft.needsVerification], [true, '2026-12-28T09:00', false]) // still a draft
  await scheduleDraft(gh.env, { slug: 'bali', at: '2026-12-29T08:30', now }, opts) // facts already confirmed
  assert.equal(readDraft('bali', gh.files.get('bali.mdx')).publishAt, '2026-12-29T08:30')
  await cancelSchedule(gh.env, { slug: 'bali' }, opts)
  assert.equal(readDraft('bali', gh.files.get('bali.mdx')).publishAt, '')
  await scheduleDraft(gh.env, { slug: 'bali', at: '2026-12-29T08:30', now }, opts)

  // The cron: nothing before the time, then published dated that day, then nothing more to do.
  assert.deepEqual(await runSchedule(gh.env, { now: '2026-12-29T08:15', today: '2026-12-29', fetchImpl: gh.fetchImpl }), { published: [], skipped: [] })
  assert.deepEqual(await runSchedule(gh.env, { now: '2026-12-29T08:30', today: '2026-12-29', fetchImpl: gh.fetchImpl }), { published: ['bali'], skipped: [] })
  draft = readDraft('bali', gh.files.get('bali.mdx'))
  assert.deepEqual([draft.draft, draft.date, draft.publishAt], [false, '2026-12-29', ''])
  assert.equal(gh.commits.at(-1).message, "Publish 'Bali on $30 a day' from Content Studio (scheduled)")
  assert.deepEqual(await runSchedule(gh.env, { now: '2026-12-29T08:45', today: '2026-12-29', fetchImpl: gh.fetchImpl }), { published: [], skipped: [] })
})

test('the cron skips a due draft that became unready, keeps its time, and does nothing without a publish token', async () => {
  const gh = fakeGithub({ 'late.mdx': story({ title: 'Late', description: 'D', draft: 'true', needs_verification: 'false', publishAt: '"2026-12-23T09:00"' }, '<Todo>oops</Todo>') })
  const result = await runSchedule(gh.env, { now: '2026-12-23T10:00', today: '2026-12-23', fetchImpl: gh.fetchImpl })
  assert.deepEqual(result.published, [])
  assert.match(result.skipped[0].reason, /Not ready/)
  assert.equal(readDraft('late', gh.files.get('late.mdx')).publishAt, '2026-12-23T09:00')
  assert.deepEqual(await runSchedule(gh.readOnlyEnv, { now: '2026-12-23T10:00', today: '2026-12-23', fetchImpl: gh.fetchImpl }), { published: [], skipped: [] })
  assert.equal(gh.commits.length, 0)
})

test('a story changed on GitHub since it was read is not overwritten', async () => {
  const gh = fakeGithub(files())
  const racing = async (input, init = {}) => {
    if ((init.method || 'GET') === 'PUT') { const body = JSON.parse(init.body); init = { ...init, body: JSON.stringify({ ...body, sha: 'stale' }) } }
    return gh.fetchImpl(input, init)
  }
  await assert.rejects(publishDraft(gh.env, { slug: 'bali', factsChecked: true, today: '2026-12-23' }, { fetchImpl: racing }), /changed on GitHub/)
  assert.equal(field(gh.files.get('bali.mdx'), 'draft'), 'true')
})

test('the drafts API: signed-in only, same-site writes only, setup flags, and errors as plain messages', async () => {
  const gh = fakeGithub(files())
  const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon', STUDIO_TIMEZONE: 'Asia/Singapore', DRAFT_PREVIEW_URL: 'https://drafts-site.example.workers.dev/', ...gh.env }
  const now = () => Date.parse('2026-12-23T02:00:00Z') // 10:00 in Singapore
  const call = (path, { method = 'GET', body, headers = {}, auth = async () => ({ ok: true, token: 't' }), useEnv = env } = {}) =>
    handle(new Request(`https://studio.test${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }), useEnv, { auth, fetchImpl: gh.fetchImpl, now, store: {}, kv: {} })

  assert.equal((await call('/api/drafts', { auth: async () => ({ ok: false, status: 401, error: 'Sign in' }) })).status, 401)
  const list = await (await call('/api/drafts')).json()
  assert.deepEqual([list.setup, list.now, list.drafts.map((d) => d.slug), list.published.map((d) => d.slug)], [{ read: true, publish: true }, '2026-12-23T10:00', ['bali', 'where-to-stay'], ['kyoto']])
  assert.equal(list.previewUrl, 'https://drafts-site.example.workers.dev') // no trailing slash
  // Without any token: the page is told, and the list is empty (no GitHub call).
  const bare = await (await call('/api/drafts', { useEnv: { ...env, GITHUB_PUBLISH_TOKEN: '', SITE_REPO: '' } })).json()
  assert.deepEqual([bare.setup, bare.drafts, bare.published], [{ read: false, publish: false }, [], []])

  assert.equal((await call('/api/drafts/publish', { method: 'POST', body: { slug: 'bali', factsChecked: true }, headers: { Origin: 'https://evil.test' } })).status, 403)
  const refused = await call('/api/drafts/publish', { method: 'POST', body: { slug: 'bali' } })
  assert.deepEqual([refused.status, (await refused.json()).error], [409, 'Confirm the facts are checked first.'])
  const scheduled = await call('/api/drafts/schedule', { method: 'POST', body: { slug: 'bali', at: '2026-12-28T09:00', factsChecked: true } })
  assert.equal(scheduled.status, 200)
  assert.equal((await scheduled.json()).drafts.find((d) => d.slug === 'bali').publishAt, '2026-12-28T09:00')
  assert.equal((await call('/api/drafts/schedule', { method: 'DELETE', body: { slug: 'bali' } })).status, 200)
  const published = await call('/api/drafts/publish', { method: 'POST', body: { slug: 'bali' } }) // facts were confirmed when it was scheduled
  const body = await published.json()
  assert.deepEqual([published.status, body.done.title, body.drafts.map((d) => d.slug), body.published.map((d) => d.slug)], [200, 'Bali on $30 a day', ['where-to-stay'], ['bali', 'kyoto']])
  assert.equal(field(gh.files.get('bali.mdx'), 'date'), '2026-12-23')
  assert.equal((await call('/api/drafts/other', { method: 'POST', body: { slug: 'x' } })).status, 404)
})
