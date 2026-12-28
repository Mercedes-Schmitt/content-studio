// Fast unit tests for the API's own logic (no database): field checks, create and update planning, listing,
// preview tokens and error handling. The database-backed behaviour is in server/integration.
import test from 'node:test'
import assert from 'node:assert/strict'
import { FIELD, checkValue, detail, dupKey, metadataValues, summary } from './fields.mjs'
import { findIdea, listIdeas, parseListQuery, planCreate, planSeries, planUpdate } from './ideas.mjs'
import { canonical, modeOf, operationOf, signPreview, verifyCommit } from './preview.mjs'
import { handleApi, localToday } from './handler.mjs'

let n = 0
const newId = () => `new-${++n}`
const NOW = '2026-12-20T10:00:00.000Z'
const row = (card, extra = {}) => ({
  card: { kind: 'content', title: 'Idea', phase: 'concept', priority: 'medium', types: [], platforms: [], postDate: '', ideaDate: '', inspiration: '', hooks: [], caption: '', music: '', script: '', notes: '', destination: '', seriesId: '', pillar: '', footage: '', effort: '', preferredHook: '', shots: [], ...card },
  ref: extra.ref ?? null, version: extra.version ?? 1, createdAt: extra.createdAt ?? NOW, updatedAt: extra.updatedAt ?? NOW,
})
const series = (id, title) => ({ card: { id, kind: 'series', title }, ref: null, version: 1, createdAt: NOW, updatedAt: NOW })
const opts = { newId, today: '2026-12-20', now: NOW }

test('values are checked against the same lists and limits as the website', () => {
  assert.deepEqual(checkValue(FIELD.platforms, ['ig-reel'], 'platforms'), { value: ['ig-reel'] })
  assert.equal(checkValue(FIELD.platforms, ['instagram_reel'], 'platforms').error.code, 'invalid_value')
  assert.equal(checkValue(FIELD.platforms, 'ig-reel', 'platforms').error.code, 'invalid_value') // must be a list
  assert.equal(checkValue(FIELD.title, '   ', 'title').error.code, 'required')
  assert.equal(checkValue(FIELD.title, 'x'.repeat(201), 'title').error.code, 'too_long')
  assert.equal(checkValue(FIELD.title, 42, 'title').error.code, 'invalid_type')
  assert.equal(checkValue(FIELD.title, null, 'title').error.code, 'not_clearable')
  assert.deepEqual(checkValue(FIELD.caption, null, 'caption'), { value: '' })
  assert.equal(checkValue(FIELD.target_post_date, '2027-02-30', 'target_post_date').error.code, 'invalid_date')
  assert.deepEqual(checkValue(FIELD.hooks, [' A ', 'a', 'B', ''], 'hooks'), { value: ['A', 'B'] })
  assert.equal(checkValue(FIELD.hooks, Array.from({ length: 11 }, (_, i) => `h${i}`), 'hooks').error.code, 'too_many')
  assert.deepEqual(checkValue(FIELD.content_types, ['ugc', 'photo'], 'content_types'), { value: ['photo', 'ugc'] })
  assert.deepEqual(checkValue(FIELD.content_types, ['article'], 'content_types'), { value: ['article'] }) // Written article
  assert.equal(checkValue(FIELD.series_id, 'nope', 'series_id', { seriesIds: new Set(['s1']) }).error.code, 'unknown_series')
  assert.deepEqual(checkValue(FIELD.shot_list, ['Wide shot', { text: 'Close', done: true }], 'shot_list', { newId }).value.map((s) => [s.text, s.done]), [['Wide shot', false], ['Close', true]])
})

test('title-only create uses the same defaults as a new idea on the website and assigns nothing else', () => {
  const { proposals } = planCreate({ title: '  Japan bag  ' }, [], opts)
  const { card } = proposals[0]
  assert.equal(card.title, 'Japan bag')
  assert.equal(card.phase, 'concept')
  assert.equal(card.priority, 'medium')
  assert.equal(card.postDate, '')
  assert.equal(card.ideaDate, '2026-12-20')
  assert.equal(card.kind, 'content')
  assert.deepEqual(card.hooks, [])
})

test('create rejects missing titles, unknown and system fields, and reports every problem with its path', () => {
  assert.throws(() => planCreate({ ideas: [{ title: 'ok' }, { destination: 'x' }, { title: 'y', ref: 'IDEA-1', colour: 'red' }] }, [], opts), (error) => {
    assert.equal(error.status, 400)
    assert.deepEqual(error.details.map((d) => `${d.field}:${d.code}`).sort(), ['ideas[1].title:required', 'ideas[2].colour:unknown_field', 'ideas[2].ref:protected_field'])
    return true
  })
  assert.throws(() => planCreate({ ideas: [] }, [], opts), /no ideas/)
  assert.throws(() => planCreate({ ideas: Array.from({ length: 21 }, () => ({ title: 'x' })) }, [], opts), (e) => e.code === 'too_many')
  assert.throws(() => planCreate({ title: 'x', hooks: ['a'], preferred_hook: 'b' }, [], opts), (e) => e.details[0].code === 'not_a_hook')
  assert.throws(() => planCreate({ title: 'x', series_id: 'missing' }, [series('s1', 'Japan')], opts), (e) => e.details[0].code === 'unknown_series')
  assert.equal(planCreate({ title: 'x', series_id: 's1' }, [series('s1', 'Japan')], opts).proposals[0].card.seriesId, 's1')
})

test('possible duplicates: same title and destination, ignoring case, spacing and platforms, also within a batch', () => {
  const rows = [row({ id: 'a', title: 'Hawker Guide', destination: 'Singapore', platforms: ['ig-reel'] }, { ref: 'IDEA-007' })]
  const plan = planCreate({ ideas: [{ title: 'hawker  guide', destination: ' singapore', platforms: ['tiktok', 'blog'] }, { title: 'New', destination: 'Bali' }, { title: 'new', destination: 'bali' }] }, rows, opts)
  assert.deepEqual(plan.proposals[0].duplicates.map((d) => d.ref), ['IDEA-007'])
  assert.deepEqual(plan.proposals[1].duplicates, [])
  assert.deepEqual(plan.proposals[2].duplicates.map((d) => d.change_id), ['1'])
  assert.equal(dupKey({ title: ' A  B ', destination: 'X', platforms: ['tiktok'] }), 'a b|x')
})

test('an update changes only what was sent and describes each change', () => {
  const current = row({ id: 'a', title: 'Kyoto', caption: 'Old', script: 'Script', hooks: ['One'], preferredHook: 'One' }, { version: 3 })
  const plan = planUpdate({ expected_version: 3, caption: 'New', priority: 'high', target_post_date: '2027-01-02' }, current, [current], opts)
  assert.equal(plan.card.caption, 'New')
  assert.equal(plan.card.script, 'Script')
  assert.deepEqual(plan.card.hooks, ['One'])
  assert.deepEqual(plan.changes.map((c) => [c.change_id, c.action]), [['caption', 'replace'], ['priority', 'replace'], ['target_post_date', 'set']])
  assert.equal(plan.changes[0].replaces_creative_content, true)
  assert.equal(plan.card.phase, 'concept') // a date never schedules it
})

test('appending skips what is already there, so a retry adds nothing twice', () => {
  const current = row({ id: 'a', hooks: ['Hook A'], notes: 'First note', shots: [{ id: 's1', text: 'Bridge', done: true }] })
  const plan = planUpdate({ expected_version: 1, append: { hooks: ['hook a', 'Hook B'], notes: 'Second note', shot_list: ['bridge', 'Falls'] } }, current, [current], opts)
  assert.deepEqual(plan.card.hooks, ['Hook A', 'Hook B'])
  assert.equal(plan.card.notes, 'First note\n\nSecond note')
  assert.deepEqual(plan.card.shots.map((s) => [s.text, s.done]), [['Bridge', true], ['Falls', false]])
  const again = planUpdate({ expected_version: 2, append: { hooks: ['Hook B'], notes: 'second NOTE', shot_list: ['Falls'] } }, { ...current, card: plan.card, version: 2 }, [current], opts)
  assert.equal(again.changes.length, 0)
  assert.equal(again.skipped.length, 3)
})

test('update rules: version required, protected fields, set and append together, too many hooks, preferred hook', () => {
  const current = row({ id: 'a', hooks: ['One', 'Two'], preferredHook: 'Two' })
  const fails = (body, code) => assert.throws(() => planUpdate(body, current, [current], opts), (error) => error.details.some((d) => d.code === code))
  fails({ caption: 'x' }, 'required')
  fails({ expected_version: 1, id: 'b', created_at: 'x' }, 'protected_field')
  fails({ expected_version: 1, hooks: ['x'], append: { hooks: ['y'] } }, 'set_and_append')
  fails({ expected_version: 1, append: { caption: 'x' } }, 'not_appendable')
  fails({ expected_version: 1, append: { hooks: Array.from({ length: 9 }, (_, i) => `h${i}`) } }, 'too_many')
  fails({ expected_version: 1, preferred_hook: 'Three' }, 'not_a_hook')
  assert.equal(planUpdate({ expected_version: 1, append: { hooks: ['Three'] }, preferred_hook: 'Three' }, current, [current], opts).card.preferredHook, 'Three')
  // Replacing the hooks so the preferred one is gone clears it, and says so.
  const replaced = planUpdate({ expected_version: 1, hooks: ['Fresh'] }, current, [current], opts)
  assert.equal(replaced.card.preferredHook, '')
  assert.ok(replaced.changes.some((c) => c.field === 'preferred_hook' && c.action === 'clear'))
  // Clearing with null, and excluding a change.
  assert.equal(planUpdate({ expected_version: 1, hooks: null }, current, [current], opts).card.hooks.length, 0)
  assert.deepEqual(planUpdate({ expected_version: 1, caption: 'a', music: 'b' }, current, [current], { ...opts, exclude: ['caption'] }).changeIds, ['music'])
})

test('references: lookup by id or reference in any case; series names are unique ignoring case', () => {
  const rows = [row({ id: 'abc' }, { ref: 'IDEA-012' }), series('s1', 'Japan by train')]
  assert.equal(findIdea(rows, 'idea-012').card.id, 'abc')
  assert.equal(findIdea(rows, 'abc').ref, 'IDEA-012')
  assert.equal(findIdea(rows, 's1'), null) // series aren't ideas
  assert.equal(findIdea(rows, 'IDEA-013'), null)
  assert.deepEqual(planSeries({ name: '  JAPAN by Train ' }, rows, opts).existing, { id: 's1', name: 'Japan by train' })
  assert.equal(planSeries({ name: 'Bali' }, rows, opts).card.title, 'Bali')
  assert.throws(() => planSeries({ name: 'x'.repeat(81) }, rows, opts), (e) => e.code === 'validation_failed')
  assert.throws(() => planSeries({}, rows, opts), (e) => e.details[0].field === 'name')
})

test('summaries are compact: no full text, empty fields left out, has_* flags instead', () => {
  const out = summary(row({ id: 'a', title: 'T', caption: 'Long caption', script: 'Long script', shots: [{ id: '1', text: 'x', done: false }] }, { ref: 'IDEA-001' }))
  assert.equal(out.caption, undefined)
  assert.equal(out.script, undefined)
  assert.equal(out.destination, undefined)
  assert.deepEqual([out.has_caption, out.has_script, out.has_hooks, out.has_shot_list], [true, true, false, true])
  assert.deepEqual(Object.keys(summary(row({ id: 'a' }), ['title'])), ['id', 'ref', 'title'])
})

test('list parameters are checked, and filters combine', () => {
  assert.throws(() => parseListQuery(new URLSearchParams('limit=0&sort=size&colour=red&scheduled=maybe')), (error) => {
    assert.deepEqual(error.details.map((d) => d.field).sort(), ['colour', 'limit', 'scheduled', 'sort'])
    return true
  })
  const rows = [
    row({ id: 'a', title: 'Kyoto night', destination: 'Kyoto', platforms: ['tiktok'], types: ['ugc'] }, { ref: 'IDEA-001' }),
    row({ id: 'b', title: 'Kyoto day', destination: 'Kyoto', platforms: [], phase: 'scheduled' }, { ref: 'IDEA-002' }),
    row({ id: 'c', title: 'Osaka', destination: 'Osaka', platforms: ['tiktok', 'blog'] }, { ref: 'IDEA-003' }),
  ]
  const ids = (qs) => listIdeas(rows, parseListQuery(new URLSearchParams(qs)), {}).items.map((r) => r.card.id).sort()
  assert.deepEqual(ids('destination=KYOTO&platform=tiktok'), ['a'])
  assert.deepEqual(ids('platform=none'), ['b'])
  assert.deepEqual(ids('scheduled=false'), ['a', 'c'])
  assert.deepEqual(ids('content_type=ugc,photo'), ['a'])
  assert.deepEqual(ids('q=idea-003'), ['c'])
})

test('pages are stable: every idea once, in order, and a cursor only works for its own search', () => {
  const rows = Array.from({ length: 9 }, (_, i) => row({ id: `id-${i}`, title: `T${i}` }, { createdAt: `2026-12-0${(i % 3) + 1}T00:00:00.000Z` }))
  const seen = []
  let cursor = ''
  do {
    const page = listIdeas(rows, parseListQuery(new URLSearchParams(`sort=created&order=asc&limit=4${cursor ? `&cursor=${cursor}` : ''}`)), {})
    seen.push(...page.items.map((r) => r.card.id))
    cursor = page.next_cursor
  } while (cursor)
  assert.equal(seen.length, 9)
  assert.equal(new Set(seen).size, 9)
  const first = listIdeas(rows, parseListQuery(new URLSearchParams('limit=2')), {})
  assert.throws(() => parseListQuery(new URLSearchParams(`limit=2&phase=concept&cursor=${first.next_cursor}`)), (e) => e.details[0].code === 'invalid_cursor')
})

test('preview tokens: sorted-key fingerprint, and every way a commit can fail', async () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}')
  assert.equal(operationOf('POST', 'x', { title: 'a', mode: 'preview', preview_token: 't' }), operationOf('POST', 'x', { mode: 'commit', title: 'a', user_approved: true }))
  assert.equal(modeOf({}), 'preview')
  assert.throws(() => modeOf({ mode: 'apply' }), /preview/)

  const secret = 's'.repeat(40)
  const op = operationOf('PATCH', 'content-ideas/a', { expected_version: 2, caption: 'x' })
  const { token } = await signPreview(secret, { credentialId: 'c1', operation: op, version: 2, changeIds: ['caption'], now: 0 })
  const body = { preview_token: token, user_approved: true }
  const ok = { credentialId: 'c1', operation: op, version: 2, now: 1000 }
  assert.deepEqual(await verifyCommit(secret, body, ok), ['caption'])
  const code = async (b, o) => { try { await verifyCommit(secret, b, { ...ok, ...o }); return 'ok' } catch (error) { return error.code } }
  assert.equal(await code({ preview_token: token }), 'approval_required')
  assert.equal(await code({ ...body, preview_token: `${token}x` }), 'invalid_preview')
  assert.equal(await code(body, { credentialId: 'c2' }), 'invalid_preview')
  assert.equal(await code(body, { operation: operationOf('PATCH', 'content-ideas/a', { expected_version: 2, caption: 'y' }) }), 'preview_mismatch')
  assert.equal(await code(body, { version: 3 }), 'version_conflict')
  assert.equal(await code(body, { now: 16 * 60 * 1000 }), 'preview_expired')
  assert.equal(await code({ ...body, exclude: ['title'] }), 'invalid_request')
  assert.equal(await code({ ...body, exclude: ['caption'] }), 'ok')
  assert.equal(await (async () => { try { await verifyCommit('other'.repeat(10), body, ok) } catch (e) { return e.code } })(), 'invalid_preview')
})

test('the API answers with JSON errors and never reaches the database without a token', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return new Response('{}') }
  const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon' }
  const call = async (path, init = {}) => { const r = await handleApi(new Request(`https://studio.test${path}`, init), env, { fetchImpl }); return { status: r.status, body: await r.json() } }
  const none = await call('/api/v1/content-ideas')
  assert.equal(none.status, 401)
  assert.deepEqual(Object.keys(none.body.error).sort(), ['code', 'message'])
  assert.equal((await call('/api/v1/content-ideas', { headers: { Authorization: 'Bearer eyJhbGciOi.supabase.jwt' } })).status, 401) // a website login isn't an API token
  assert.equal(calls, 0)
  assert.equal((await handleApi(new Request('https://studio.test/api/v1/content-ideas'), {}, {})).status, 503)
  const unavailable = await handleApi(new Request('https://studio.test/api/v1/content-ideas', { headers: { Authorization: `Bearer csk_${'a'.repeat(43)}` } }), env, { fetchImpl: async () => { throw new Error('ECONNREFUSED 10.0.0.1:5432') } })
  assert.equal(unavailable.status, 503)
  assert.ok(!(await unavailable.text()).includes('10.0.0.1'))
})

test('a new idea’s date is today where the owner lives', () => {
  assert.equal(localToday('Asia/Singapore', new Date('2026-12-20T17:00:00Z')), '2026-12-21')
  assert.equal(localToday('Not/AZone', new Date('2026-12-20T17:00:00Z')), '2026-12-20')
})

test('blog: an accepted platform, created with every field a blog idea uses, and found by the platform filter', () => {
  assert.deepEqual(checkValue(FIELD.platforms, ['blog'], 'platforms'), { value: ['blog'] })
  assert.equal(checkValue(FIELD.platforms, ['Blog'], 'platforms').error.code, 'invalid_value')
  // A full article fits in caption (the article draft), which is as long as the script field.
  assert.deepEqual(checkValue(FIELD.caption, 'x'.repeat(50000), 'caption'), { value: 'x'.repeat(50000) })
  assert.equal(checkValue(FIELD.caption, 'x'.repeat(50001), 'caption').error.code, 'too_long')

  const s = series('s1', 'Japan by train')
  const { proposals } = planCreate({
    title: 'Japan rail pass: is it worth it?', platforms: ['blog'], destination: 'Japan', series_id: 's1', content_pillar: 'practical', estimated_effort: 'high',
    priority: 'high', notes: 'Price check in January', script: '1. Prices\n2. Routes', caption: 'Full article…', target_post_date: '2027-02-01', phase: 'script',
  }, [s], opts)
  const { card } = proposals[0]
  assert.deepEqual(
    [card.platforms, card.destination, card.seriesId, card.pillar, card.effort, card.priority, card.notes, card.script, card.caption, card.postDate, card.phase],
    [['blog'], 'Japan', 's1', 'practical', 'high', 'high', 'Price check in January', '1. Prices\n2. Routes', 'Full article…', '2027-02-01', 'script'],
  )

  const rows = [row({ id: 'a', platforms: ['blog'] }), row({ id: 'b', platforms: ['tiktok'] }), row({ id: 'c', platforms: ['blog'], phase: 'scheduled' })]
  const ids = (qs) => listIdeas(rows, parseListQuery(new URLSearchParams(qs)), {}).items.map((r) => r.card.id).sort()
  assert.deepEqual(ids('platform=blog'), ['a', 'c'])
  assert.deepEqual(ids('platform=blog,tiktok&scheduled=false'), ['a', 'b'])
})

test('blog: metadata lists the platform and the names its caption and script go by', () => {
  const meta = metadataValues()
  assert.deepEqual(meta.platforms.find((p) => p.id === 'blog'), { id: 'blog', label: 'Blog' })
  assert.deepEqual(meta.field_labels, { blog: { caption: 'Article draft', script: 'Article outline' } })
  assert.equal(meta.limits.caption.max_length, 50000)
})

test('platforms: none, one or several, stored once each in a fixed order; a filter finds an idea for any of them, once', () => {
  const { proposals } = planCreate({ ideas: [{ title: 'Many', platforms: ['blog', 'tiktok', 'blog'] }, { title: 'None', platforms: [] }, { title: 'Unset' }] }, [], opts)
  assert.deepEqual(proposals.map((p) => p.card.platforms), [['tiktok', 'blog'], [], []])

  const rows = [row({ id: 'a', platforms: ['tiktok', 'ig-reel', 'blog'] }), row({ id: 'b', platforms: ['blog'] }), row({ id: 'c', platforms: [] })]
  const ids = (qs) => listIdeas(rows, parseListQuery(new URLSearchParams(qs)), {}).items.map((r) => r.card.id)
  assert.deepEqual(ids('platform=tiktok,blog'), ['a', 'b']) // a once, even though it matches both
  assert.equal(ids('platform=tiktok,ig-reel,blog').filter((id) => id === 'a').length, 1)
  assert.deepEqual(ids('platform=none'), ['c'])
  assert.deepEqual(summary(rows[0]).platforms, ['tiktok', 'ig-reel', 'blog'])
  assert.equal(summary(rows[2]).platforms, undefined) // empty lists are left out of summaries
})

test('platforms: replace, clear, and append (which adds without removing and skips what is there)', () => {
  const idea = row({ id: 'a', platforms: ['tiktok'] }, { ref: 'IDEA-001' })
  const replaced = planUpdate({ expected_version: 1, platforms: ['blog', 'ig-post'] }, idea, [idea], opts)
  assert.deepEqual(replaced.card.platforms, ['ig-post', 'blog'])
  assert.deepEqual(replaced.changes.map((c) => [c.field, c.action]), [['platforms', 'replace']])

  const cleared = planUpdate({ expected_version: 1, platforms: null }, idea, [idea], opts)
  assert.deepEqual([cleared.card.platforms, cleared.changes[0].action], [[], 'clear'])

  const appended = planUpdate({ expected_version: 1, append: { platforms: ['blog', 'tiktok'] } }, idea, [idea], opts)
  assert.deepEqual(appended.card.platforms, ['tiktok', 'blog'])
  assert.deepEqual(appended.changes, [{ change_id: 'append.platforms', field: 'platforms', action: 'append', added: ['blog'] }])
  assert.deepEqual(appended.skipped, [{ field: 'append.platforms', reason: 'already_there', items: ['tiktok'] }])

  assert.throws(() => planUpdate({ expected_version: 1, append: { platforms: ['myspace'] } }, idea, [idea], opts), (e) => e.details[0].field === 'append.platforms')
  assert.throws(() => planUpdate({ expected_version: 1, platforms: ['blog'], append: { platforms: ['tiktok'] } }, idea, [idea], opts), (e) => e.details[0].code === 'set_and_append')
})

test('backward compatibility: the older single "platform" still works and never removes a platform', () => {
  // Create: the same as a list of one; null means none.
  const { proposals } = planCreate({ ideas: [{ title: 'Old app', platform: 'ig-reel' }, { title: 'Old app, none', platform: null }] }, [], opts)
  assert.deepEqual(proposals.map((p) => p.card.platforms), [['ig-reel'], []])

  // Update: adds the platform, keeping the others.
  const idea = row({ id: 'a', platforms: ['tiktok', 'blog'] }, { ref: 'IDEA-001' })
  const added = planUpdate({ expected_version: 1, platform: 'ig-post' }, idea, [idea], opts)
  assert.deepEqual(added.card.platforms, ['tiktok', 'ig-post', 'blog'])
  assert.equal(added.changes[0].change_id, 'append.platforms')
  assert.deepEqual(planUpdate({ expected_version: 1, platform: 'blog' }, idea, [idea], opts).changes, []) // already there

  const problem = (fn) => { try { fn(); return null } catch (error) { return error.details.map((d) => `${d.field}:${d.code}`) } }
  assert.deepEqual(problem(() => planUpdate({ expected_version: 1, platform: null }, idea, [idea], opts)), ['platform:invalid_value'])
  assert.deepEqual(problem(() => planUpdate({ expected_version: 1, platform: 'blog', platforms: ['blog'] }, idea, [idea], opts)), ['platform:conflicting_fields'])
  assert.deepEqual(problem(() => planUpdate({ expected_version: 1, platform: 'blog', append: { platforms: ['tiktok'] } }, idea, [idea], opts)), ['platform:conflicting_fields'])
  assert.deepEqual(problem(() => planCreate({ title: 'x', platform: 'myspace' }, [], opts)), ['platform:invalid_value'])
  assert.deepEqual(problem(() => planCreate({ title: 'x', platform: 'blog', platforms: ['blog'] }, [], opts)), ['platform:conflicting_fields'])
})

test('posted: accepted as a phase, listed in metadata, and counted as done by the scheduled filter', () => {
  assert.deepEqual(checkValue(FIELD.phase, 'posted', 'phase'), { value: 'posted' })
  assert.deepEqual(metadataValues().phases.at(-1), { id: 'posted', label: 'Posted' })
  const rows = [row({ id: 'a', phase: 'production' }), row({ id: 'b', phase: 'scheduled' }), row({ id: 'c', phase: 'posted' })]
  const ids = (qs) => listIdeas(rows, parseListQuery(new URLSearchParams(qs)), {}).items.map((r) => r.card.id).sort()
  assert.deepEqual(ids('phase=posted'), ['c'])
  assert.deepEqual(ids('phase=scheduled'), ['b'])
  assert.deepEqual(ids('scheduled=true'), ['b', 'c'])
  assert.deepEqual(ids('scheduled=false'), ['a'])
})

const pubRow = (card, extra) => row({ platforms: [], publications: {}, ...card }, { ref: 'IDEA-001', ...extra })
const pubOpts = { ...opts, today: '2026-12-22' }

test('publications: update one platform at a time; others untouched; partial status; today as the default date', () => {
  const idea = pubRow({ id: 'a', platforms: ['tiktok', 'ig-reel', 'blog'], phase: 'production' })
  const one = planUpdate({ expected_version: 1, publications: [{ platform: 'tiktok', status: 'posted' }] }, idea, [idea], pubOpts)
  assert.deepEqual(one.changes.map((change) => change.change_id), ['publications.tiktok'])
  assert.deepEqual(one.changes[0].proposed, { platform: 'tiktok', status: 'posted', published_date: '2026-12-22', published_time: null, url: null, account_id: null, account_handle: null, date_verified: true })
  assert.deepEqual(one.card.publications, { tiktok: { status: 'posted', date: '2026-12-22', url: '', verified: true } })
  assert.equal(one.card.phase, 'production') // partly posted: the creative phase stays

  const after = pubRow({ ...one.card })
  const historical = planUpdate({ expected_version: 1, publications: [{ platform: 'tiktok', published_date: '2026-10-01' }, { platform: 'ig-reel', status: 'scheduled', url: 'https://instagram.com/reel/1' }] }, after, [after], pubOpts)
  assert.deepEqual(historical.card.publications.tiktok, { status: 'posted', date: '2026-10-01', url: '', verified: true })
  assert.deepEqual(historical.card.publications['ig-reel'], { status: 'scheduled', date: '', url: 'https://instagram.com/reel/1', verified: true })
  assert.equal(historical.card.publications.blog, undefined)
  // Leaving one platform out at commit applies the other.
  const partial = planUpdate({ expected_version: 1, publications: [{ platform: 'tiktok', published_date: '2026-10-01' }, { platform: 'ig-reel', status: 'scheduled' }] }, after, [after], { ...pubOpts, exclude: ['publications.ig-reel'] })
  assert.deepEqual(partial.changes.map((change) => change.change_id), ['publications.tiktok'])
})

test('publications: posting the last platform makes the idea Posted; the Posted phase marks the rest posted (older clients)', () => {
  const idea = pubRow({ id: 'a', platforms: ['tiktok', 'blog'], phase: 'scheduled', publications: { tiktok: { status: 'posted', date: '2026-12-01', url: '', verified: true } } })
  const last = planUpdate({ expected_version: 1, publications: [{ platform: 'blog', status: 'posted', published_date: '2026-12-20' }] }, idea, [idea], pubOpts)
  assert.deepEqual(last.changes.map((change) => [change.change_id, change.reason]), [['publications.blog', undefined], ['phase', 'follows the platforms: Posted only when every platform is posted']])
  assert.equal(last.card.phase, 'posted')
  const viaPhase = planUpdate({ expected_version: 1, phase: 'posted' }, idea, [idea], pubOpts)
  assert.deepEqual(viaPhase.card.publications.blog, { status: 'posted', date: '2026-12-22', url: '', verified: true })
  assert.deepEqual(viaPhase.card.publications.tiktok.date, '2026-12-01') // already posted: its date is kept
  // Adding a platform to a Posted idea makes it partly posted, without touching the existing one.
  const posted = pubRow({ ...last.card })
  const added = planUpdate({ expected_version: 1, append: { platforms: ['ig-reel'] } }, posted, [posted], pubOpts)
  assert.deepEqual([added.card.phase, added.card.publications.tiktok, added.card.publications.blog.date], ['scheduled', posted.card.publications.tiktok, '2026-12-20'])
})

test('publications: checked by platform, status, date (never in the future) and link', () => {
  const idea = pubRow({ id: 'a', platforms: ['tiktok'] })
  const problems = (body) => { try { planUpdate({ expected_version: 1, ...body }, idea, [idea], pubOpts); return null } catch (error) { return error.details.map((d) => `${d.field}:${d.code}`) } }
  assert.deepEqual(problems({ publications: [{ platform: 'blog', status: 'posted' }] }), ['publications[0].platform:not_a_platform'])
  assert.deepEqual(problems({ publications: [{ platform: 'tiktok', status: 'live' }] }), ['publications[0].status:invalid_value'])
  assert.deepEqual(problems({ publications: [{ platform: 'tiktok', published_date: '2026-12-23' }] }), ['publications[0].published_date:future_date'])
  assert.deepEqual(problems({ publications: [{ platform: 'tiktok', url: 'not a link' }] }), ['publications[0].url:invalid_url'])
  assert.deepEqual(problems({ publications: [{ platform: 'tiktok' }] }), ['publications[0]:nothing_to_change'])
  assert.deepEqual(problems({ publications: [{ platform: 'tiktok', status: 'posted' }, { platform: 'tiktok', status: 'scheduled' }] }), ['publications[1].platform:duplicate'])
  assert.deepEqual(problems({ publications: null }), ['publications:invalid_type'])
  // A platform added in the same request can be published straight away.
  assert.equal(problems({ platforms: ['tiktok', 'blog'], publications: [{ platform: 'blog', status: 'posted' }] }), null)
})

test('publications: created with an idea, shown in full ideas and summaries, and filterable', () => {
  const { proposals } = planCreate({ title: 'Logged later', platforms: ['tiktok', 'ig-reel'], publications: [{ platform: 'tiktok', status: 'posted', published_date: '2026-11-01' }] }, [], pubOpts)
  const card = proposals[0].card
  assert.deepEqual([card.phase, card.publications], ['concept', { tiktok: { status: 'posted', date: '2026-11-01', url: '', verified: true } }])
  const allPosted = planCreate({ title: 'Old post', platforms: ['ig-post'], phase: 'posted' }, [], pubOpts).proposals[0].card
  assert.deepEqual([allPosted.phase, allPosted.publications['ig-post'].date], ['posted', '2026-12-22'])

  const rows = [pubRow({ ...card, id: 'p' }), pubRow({ ...allPosted, id: 'f' }, { ref: 'IDEA-002' }), pubRow({ id: 'n', platforms: ['blog'] }, { ref: 'IDEA-003' })]
  assert.equal(summary(rows[0]).publication_status, 'partially-posted')
  const full = detail(rows[0], {})
  assert.deepEqual(full.publishing.publications, [
    { platform: 'tiktok', status: 'posted', published_date: '2026-11-01', published_time: null, url: null, account_id: null, account_handle: null, date_verified: true, analytics_snapshots: 0 },
    { platform: 'ig-reel', status: 'not-posted', published_date: null, published_time: null, url: null, distribution: null, account_id: null, account_handle: null, date_verified: null, analytics_snapshots: 0 },
  ])
  assert.equal(full.publishing.publication_status, 'partially-posted')
  const ids = (qs) => listIdeas(rows, parseListQuery(new URLSearchParams(qs)), {}).items.map((r) => r.card.id).sort()
  assert.deepEqual(ids('publication_status=partially-posted'), ['p'])
  assert.deepEqual(ids('publication_status=posted,not-posted'), ['f', 'n'])
  assert.throws(() => parseListQuery(new URLSearchParams('publication_status=live')), (error) => error.details[0].field === 'publication_status')
  assert.deepEqual(metadataValues().publication_statuses.map((s) => s.id), ['not-posted', 'scheduled', 'posted'])
})

test('analytics capture times: studio time as sent, or a timestamp converted to studio time; anything else refused', async () => {
  const { studioTime } = await import('./analytics.mjs')
  assert.equal(studioTime('2026-12-20T14:30', 'Asia/Singapore'), '2026-12-20T14:30')
  assert.equal(studioTime('2026-12-20T14:30:59', 'Asia/Singapore'), '2026-12-20T14:30')
  assert.equal(studioTime('2026-12-20T06:30:00Z', 'Asia/Singapore'), '2026-12-20T14:30')
  assert.equal(studioTime('2026-12-20T23:30:00-05:00', 'Asia/Singapore'), '2026-12-21T12:30') // crosses midnight
  assert.equal(studioTime('2026-12-20T06:30:00Z', 'Pacific/Honolulu'), '2026-12-19T20:30')
  for (const bad of ['2026-12-20', '2026-02-30T10:00', '20/12/2026 14:30', '2026-12-20T25:00', 1734700000, null]) assert.equal(studioTime(bad, 'Asia/Singapore'), null, String(bad))
})

test('detail shows the linked blog article (or null) with its address', () => {
  const row = (card) => ({ card: { id: 'x', kind: 'content', title: 'X', platforms: ['blog'], publications: {}, analytics: {}, hooks: [], shots: [], types: [], ...card }, ref: 'IDEA-001', version: 1, position: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' })
  assert.equal(detail(row({}), {}).publishing.blog_article, null)
  assert.deepEqual(detail(row({ article: 'kyoto-all-nighter' }), {}).publishing.blog_article, { slug: 'kyoto-all-nighter', url: 'https://actuallyonmymind.com/stories/kyoto-all-nighter/' })
})

test('analytics batch: the request is checked as a whole before any entry', async () => {
  const { planAnalyticsBatch } = await import('./analytics.mjs')
  const opts = { snapshotIdFor: (i) => `s${i}`, now: Date.parse('2026-12-20T02:00:00Z'), timeZone: 'Asia/Singapore' }
  const fail = (body) => { try { planAnalyticsBatch(body, [], opts) } catch (error) { return [error.status, error.code, error.details?.map((d) => d.field)] } return null }
  assert.deepEqual(fail({}), [400, 'validation_failed', ['snapshots']])
  assert.deepEqual(fail({ snapshots: [] }), [400, 'validation_failed', ['snapshots']])
  assert.deepEqual(fail({ snapshots: Array.from({ length: 51 }, () => ({})) }), [400, 'validation_failed', ['snapshots']])
  assert.deepEqual(fail({ snapshots: [{}], extra: 1 }), [400, 'validation_failed', ['extra']])
  assert.deepEqual(fail({ snapshots: [5] }), [400, 'validation_failed', ['snapshots[0]']])
  // Every entry left out at commit: nothing to do.
  let none
  try { planAnalyticsBatch({ snapshots: [{ platform: 'tiktok' }] }, [], { ...opts, exclude: ['0'] }) } catch (error) { none = error.code }
  assert.equal(none, 'nothing_to_do')
})
