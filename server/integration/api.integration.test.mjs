// Integration tests: the real router, API and website save code against a throwaway Postgres loaded with the real
// SQL files (server/testing/fakeSupabase.mjs). Never uses a real database or real content.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { handle } from '../router.mjs'
import { createFakeSupabase } from '../testing/fakeSupabase.mjs'
import { validate } from '../testing/schemaCheck.mjs'
import { fakeGithub, story } from '../testing/fakeGithub.mjs'

const spec = JSON.parse(readFileSync(new URL('../../docs/api/openapi.json', import.meta.url), 'utf8'))

async function setup({ before, github } = {}) {
  const fake = await createFakeSupabase({ before })
  const adminId = await fake.addAdmin('me@example.com')
  const write = (await fake.issueToken('me@example.com', 'write')).token
  const read = (await fake.issueToken('me@example.com', 'read')).token
  let clock = Date.parse('2026-12-20T10:00:00Z')
  // A fake GitHub (the site repo's stories) when given; everything else goes to the fake database.
  const fetchImpl = github ? (input, init) => (new URL(typeof input === 'string' ? input : input.url).host === 'api.github.com' ? github.fetchImpl(input, init) : fake.fetchImpl(input, init)) : fake.fetchImpl
  const env = github ? { ...fake.env, ...github.readOnlyEnv } : fake.env
  const api = { fetchImpl, now: () => clock }
  const tick = (ms) => { clock += ms }

  // The external API, as ChatGPT would call it.
  async function call(path, { method = 'GET', body, token = write, headers = {} } = {}) {
    const request = new Request(`https://studio.test${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    const response = await handle(request, env, { api })
    return { status: response.status, body: await response.json() }
  }
  // Preview, then commit the same request (as the client must, after the person approves).
  async function approve(path, method, body, { idem = crypto.randomUUID(), token = write, extra = {} } = {}) {
    const preview = await call(path, { method, body: { ...body, mode: 'preview' }, token })
    if (preview.status !== 200 || !preview.body.preview_token) return { preview }
    const commit = await call(path, { method, token, body: { ...body, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true, ...extra }, headers: idem ? { 'Idempotency-Key': idem } : {} })
    return { preview, commit }
  }
  // The website, signed in as the admin.
  async function site(path, { method = 'GET', body } = {}) {
    const request = new Request(`https://studio.test${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) })
    const response = await handle(request, fake.env, { auth: async () => ({ ok: true, token: `user:${adminId}`, email: 'me@example.com' }), fetchImpl: fake.fetchImpl })
    return { status: response.status, body: await response.json() }
  }
  const cardCount = async () => Number((await fake.sql('select count(*)::int as n from studio_cards')).rows[0].n)
  return { fake, adminId, tokens: { write, read }, call, approve, site, tick, cardCount }
}

const conforms = (path, method, status, body) => {
  const errors = validate(spec, path, method, status, body)
  assert.deepEqual(errors, [], `response doesn't match the OpenAPI schema for ${method.toUpperCase()} ${path} ${status}`)
}

test('existing ideas get references in creation order, with nothing lost', async () => {
  const before = `insert into public.studio_cards (id, data) values
    ('old-2', '{"id":"old-2","kind":"content","title":"Second","created":"2026-11-02T00:00:00Z","caption":"Keep me"}'),
    ('old-1', '{"id":"old-1","kind":"content","title":"First","created":"2026-11-01T00:00:00Z"}'),
    ('seo-1', '{"id":"seo-1","kind":"seo","title":"An SEO to-do"}')`
  const { fake, call } = await setup({ before })
  const rows = (await fake.sql('select id, ref, data from studio_cards order by id')).rows
  assert.deepEqual(rows.map((row) => [row.id, row.ref]), [['old-1', 'IDEA-001'], ['old-2', 'IDEA-002'], ['seo-1', null]])
  assert.equal(rows.find((row) => row.id === 'old-2').data.caption, 'Keep me')
  const list = await call('/api/v1/content-ideas')
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.items.map((item) => item.ref).sort(), ['IDEA-001', 'IDEA-002']) // SEO to-dos aren't part of the API
})

test('credentials: missing, wrong, revoked, expired, read-only, and an account that lost access', async () => {
  const { fake, call, tokens, approve } = await setup()
  assert.equal((await call('/api/v1/content-ideas', { token: null })).status, 401)
  assert.equal((await call('/api/v1/content-ideas', { token: 'csk_' + 'x'.repeat(43) })).status, 401)
  assert.equal((await call('/api/v1/content-ideas', { token: 'not-a-token' })).status, 401)
  const readOnly = await call('/api/v1/content-ideas', { token: tokens.read })
  assert.equal(readOnly.status, 200)
  const denied = await call('/api/v1/content-ideas', { method: 'POST', token: tokens.read, body: { title: 'x' } })
  assert.equal(denied.status, 403)
  conforms('/api/v1/content-ideas', 'post', 403, denied.body)

  const { rows: [cred] } = await fake.sql("select id from studio_api_credentials where scope = 'write'")
  await fake.sql('select public.studio_api_revoke_credential($1)', [cred.id])
  assert.equal((await call('/api/v1/content-ideas')).status, 401)

  const short = (await fake.issueToken('me@example.com', 'write', 1)).token
  await fake.sql("update studio_api_credentials set expires_at = now() - interval '1 second' where token_hint = right($1, 4)", [short])
  assert.equal((await call('/api/v1/content-ideas', { token: short })).status, 401)

  // Rotation: the new token works, the old one stops.
  const fresh = (await fake.issueToken('me@example.com', 'write')).token
  const { rows: [freshCred] } = await fake.sql('select id from studio_api_credentials where token_hint = right($1, 4)', [fresh])
  const rotated = (await fake.sql('select * from public.studio_api_rotate_credential($1, 30, 0)', [freshCred.id])).rows[0]
  assert.equal((await call('/api/v1/content-ideas', { token: fresh })).status, 401)
  assert.equal((await call('/api/v1/content-ideas', { token: rotated.token })).status, 200)

  // Someone who's no longer a studio admin: their token stops working.
  await fake.sql('delete from studio_admins')
  assert.equal((await call('/api/v1/content-ideas', { token: rotated.token })).status, 401)
  assert.equal((await approve('/api/v1/content-ideas', 'POST', { title: 'x' }, { token: rotated.token })).preview.status, 401)
})

test('only token hashes are stored, and token management is not reachable through the API', async () => {
  const { fake, tokens } = await setup()
  const { rows } = await fake.sql('select token_hash, token_hint from studio_api_credentials')
  assert.ok(rows.every((row) => !row.token_hash.includes(tokens.write) && row.token_hash.length === 64))
  const response = await fake.fetchImpl(`${fake.env.SUPABASE_URL}/rest/v1/rpc/studio_api_create_credential`, {
    method: 'POST', headers: { apikey: fake.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${fake.env.SUPABASE_ANON_KEY}` },
    body: JSON.stringify({ p_email: 'me@example.com', p_name: 'x', p_scope: 'write', p_days: 1 }),
  })
  assert.equal(response.status, 403)
  // The public key alone can't read cards directly, either.
  const direct = await fake.fetchImpl(`${fake.env.SUPABASE_URL}/rest/v1/rpc/studio_read_cards`, { method: 'POST', headers: { apikey: fake.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${fake.env.SUPABASE_ANON_KEY}` }, body: '{}' })
  assert.equal(direct.status, 403)
})

test('a signed-in account that is not a studio admin gets nothing from the database (row level security)', async () => {
  const { fake, approve } = await setup()
  await approve('/api/v1/content-ideas', 'POST', { title: 'Private idea' })
  const stranger = await fake.addUser('stranger@example.com')
  const asStranger = (fn, args) => fake.fetchImpl(`${fake.env.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: fake.env.SUPABASE_ANON_KEY, Authorization: `Bearer user:${stranger}` }, body: JSON.stringify(args) })
  assert.deepEqual(await (await asStranger('studio_read_cards', {})).json(), [])
  assert.notEqual((await asStranger('studio_save_cards', { p_save: [{ card: { id: 'x', kind: 'content', title: 'Hi' } }], p_remove: [] })).status, 200)
})

test('title-only create gets the same defaults as a new idea on the website and a reference; preview changes nothing', async () => {
  const { call, approve, cardCount } = await setup()
  const preview = await call('/api/v1/content-ideas', { method: 'POST', body: { title: 'What’s in my bag — Japan edition' } })
  assert.equal(preview.status, 200)
  assert.equal(preview.body.mode, 'preview')
  conforms('/api/v1/content-ideas', 'post', 200, preview.body)
  assert.equal(await cardCount(), 0)

  const { commit } = await approve('/api/v1/content-ideas', 'POST', { title: 'What’s in my bag — Japan edition' })
  assert.equal(commit.status, 201)
  conforms('/api/v1/content-ideas', 'post', 201, commit.body)
  const [made] = commit.body.created
  assert.match(made.ref, /^IDEA-\d{3}$/)
  assert.equal(made.phase, 'concept')
  assert.equal(made.version, 1)

  const full = await call(`/api/v1/content-ideas/${made.ref}`)
  assert.equal(full.status, 200)
  conforms('/api/v1/content-ideas/{id}', 'get', 200, full.body)
  assert.equal(full.body.publishing.priority, 'medium')
  assert.equal(full.body.publishing.target_post_date, null)
  assert.equal(full.body.publishing.idea_date, '2026-12-20')
  assert.equal(full.body.concept.series, null)
})

test('a commit needs approval, a valid matching token, and a fresh preview', async () => {
  const { call, tick, cardCount } = await setup()
  const body = { title: 'Kyoto at night', destination: 'Kyoto' }
  const preview = (await call('/api/v1/content-ideas', { method: 'POST', body })).body
  const commit = (extra, idem = 'k-1') => call('/api/v1/content-ideas', { method: 'POST', body: { ...body, mode: 'commit', preview_token: preview.preview_token, ...extra }, headers: { 'Idempotency-Key': idem } })

  assert.equal((await commit({})).body.error.code, 'approval_required')
  assert.equal((await call('/api/v1/content-ideas', { method: 'POST', body: { ...body, mode: 'commit', user_approved: true, preview_token: 'abc.def' }, headers: { 'Idempotency-Key': 'k' } })).body.error.code, 'invalid_preview')
  const changed = await call('/api/v1/content-ideas', { method: 'POST', body: { ...body, title: 'Osaka at night', mode: 'commit', user_approved: true, preview_token: preview.preview_token }, headers: { 'Idempotency-Key': 'k-2' } })
  assert.equal(changed.body.error.code, 'preview_mismatch')
  assert.equal((await commit({ user_approved: true }, '')).body.error.code, 'idempotency_key_required')
  const tampered = preview.preview_token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))
  assert.equal((await call('/api/v1/content-ideas', { method: 'POST', body: { ...body, mode: 'commit', user_approved: true, preview_token: tampered }, headers: { 'Idempotency-Key': 'k-3' } })).body.error.code, 'invalid_preview')
  tick(16 * 60 * 1000)
  assert.equal((await commit({ user_approved: true })).body.error.code, 'preview_expired')
  assert.equal(await cardCount(), 0)
})

test('a batch is validated as a whole: one bad idea means none are created', async () => {
  const { call, approve, cardCount } = await setup()
  const bad = await call('/api/v1/content-ideas', { method: 'POST', body: { ideas: [{ title: 'Good' }, { title: 'Bad', platform: 'myspace' }, { destination: 'No title' }] } })
  assert.equal(bad.status, 400)
  conforms('/api/v1/content-ideas', 'post', 400, bad.body)
  assert.deepEqual(bad.body.error.details.map((d) => d.field).sort(), ['ideas[1].platform', 'ideas[2].title'])
  assert.equal(await cardCount(), 0)

  const ideas = Array.from({ length: 20 }, (_, i) => ({ title: `Idea ${i + 1}` }))
  const { commit } = await approve('/api/v1/content-ideas', 'POST', { ideas })
  assert.equal(commit.status, 201)
  const refs = commit.body.created.map((item) => item.ref)
  assert.equal(new Set(refs).size, 20)
  assert.equal((await call('/api/v1/content-ideas', { method: 'POST', body: { ideas: [...ideas, { title: '21' }] } })).body.error.code, 'too_many')
})

test('concurrent creates never share a reference', async () => {
  const { approve } = await setup()
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => approve('/api/v1/content-ideas', 'POST', { ideas: [{ title: `Parallel ${i}a` }, { title: `Parallel ${i}b` }] })))
  const refs = results.flatMap((result) => result.commit.body.created.map((item) => item.ref))
  assert.equal(refs.length, 16)
  assert.equal(new Set(refs).size, 16)
})

test('retrying a create with the same key returns the first result; a different body with that key is refused', async () => {
  const { call, approve, cardCount } = await setup()
  const body = { title: 'Retry me' }
  const preview = (await call('/api/v1/content-ideas', { method: 'POST', body })).body
  const send = (b) => call('/api/v1/content-ideas', { method: 'POST', body: { ...b, mode: 'commit', preview_token: preview.preview_token, user_approved: true }, headers: { 'Idempotency-Key': 'same-key' } })
  const first = await send(body)
  const again = await send(body)
  assert.equal(first.status, 201)
  assert.equal(again.status, 200)
  assert.equal(again.body.replayed, true)
  assert.deepEqual(again.body.created.map((c) => c.id), first.body.created.map((c) => c.id))
  assert.equal(await cardCount(), 1)

  const other = await approve('/api/v1/content-ideas', 'POST', { title: 'Something else' }, { idem: 'same-key' })
  assert.equal(other.commit.status, 409)
  assert.equal(other.commit.body.error.code, 'idempotency_conflict')
})

test('likely duplicates are flagged and blocked unless approved or excluded', async () => {
  const { approve, call } = await setup()
  await approve('/api/v1/content-ideas', 'POST', { title: 'Hawker guide', destination: 'Singapore', platforms: ['ig-reel'] })
  const preview = await call('/api/v1/content-ideas', { method: 'POST', body: { ideas: [{ title: '  hawker   GUIDE ', destination: 'singapore', platforms: ['ig-reel'] }, { title: 'Hawker guide', destination: 'Singapore', platforms: ['tiktok'] }] } })
  assert.equal(preview.body.ideas[0].possible_duplicates[0].ref, 'IDEA-001')
  // Other platforms don't make it a different idea any more: add the platform to the existing idea instead.
  assert.equal(preview.body.ideas[1].possible_duplicates[0].ref, 'IDEA-001')

  const blocked = await approve('/api/v1/content-ideas', 'POST', { title: 'Hawker guide', destination: 'Singapore', platforms: ['tiktok'] })
  assert.equal(blocked.commit.status, 409)
  assert.equal(blocked.commit.body.error.code, 'duplicate')

  const allowed = await approve('/api/v1/content-ideas', 'POST', { title: 'Hawker guide', destination: 'Singapore', platforms: ['ig-reel'], allow_duplicate: true })
  assert.equal(allowed.commit.status, 201)

  const partial = await approve('/api/v1/content-ideas', 'POST', { ideas: [{ title: 'Hawker guide', destination: 'Singapore', platforms: ['ig-reel'] }, { title: 'Brand new' }] }, { extra: { exclude: ['0'] } })
  assert.equal(partial.commit.status, 201)
  assert.deepEqual(partial.commit.body.created.map((c) => c.title), ['Brand new'])
})

test('updates: partial, append without duplicates, preferred hook, clearing, and the rest left alone', async () => {
  const { approve, call } = await setup()
  const { commit } = await approve('/api/v1/content-ideas', 'POST', { title: 'Nikko in 3 nights', hooks: ['Hook A'], script: 'Full script', notes: 'Bring a jacket', caption: 'Old caption', target_post_date: '2027-01-10' })
  const ref = commit.body.created[0].ref
  const read = async () => (await call(`/api/v1/content-ideas/${ref}`)).body

  const one = await approve(`/api/v1/content-ideas/${ref.toLowerCase()}`, 'PATCH', { expected_version: 1, caption: 'New caption', priority: 'high' })
  assert.equal(one.preview.status, 200)
  conforms('/api/v1/content-ideas/{id}', 'patch', 200, one.preview.body)
  const captionChange = one.preview.body.changes.find((c) => c.field === 'caption')
  assert.equal(captionChange.action, 'replace')
  assert.equal(captionChange.replaces_creative_content, true)
  assert.equal(captionChange.current, 'Old caption')
  assert.equal(one.commit.status, 200)
  conforms('/api/v1/content-ideas/{id}', 'patch', 200, one.commit.body)
  assert.deepEqual(one.commit.body.changed_fields.sort(), ['caption', 'priority'])
  assert.equal(one.commit.body.version, 2)
  let idea = await read()
  assert.equal(idea.creative.caption, 'New caption')
  assert.equal(idea.creative.script, 'Full script') // untouched
  assert.deepEqual(idea.creative.hooks, ['Hook A'])
  assert.equal(idea.production.notes, 'Bring a jacket')

  const two = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 2, append: { hooks: ['hook a', 'Hook B', 'Hook C'], notes: 'Onsen at night', shot_list: [{ text: 'Shinkyo bridge' }, 'Kegon falls'] }, preferred_hook: 'Hook B' })
  assert.equal(two.commit.status, 200)
  idea = await read()
  assert.deepEqual(idea.creative.hooks, ['Hook A', 'Hook B', 'Hook C'])
  assert.equal(idea.creative.preferred_hook, 'Hook B')
  assert.equal(idea.production.notes, 'Bring a jacket\n\nOnsen at night')
  assert.deepEqual(idea.production.shot_list.map((s) => s.text), ['Shinkyo bridge', 'Kegon falls'])

  // Retrying the same append adds nothing.
  const three = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 3, append: { hooks: ['Hook B'], notes: 'Onsen at night', shot_list: ['kegon FALLS'] } })
  assert.equal(three.preview.body.changes.length, 0)
  assert.equal(three.commit, undefined)

  const bad = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 3, preferred_hook: 'Not a hook' } })
  assert.equal(bad.body.error.details[0].code, 'not_a_hook')

  const cleared = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 3, target_post_date: null, footage_status: 'filmed' })
  assert.equal(cleared.commit.status, 200)
  idea = await read()
  assert.equal(idea.publishing.target_post_date, null)
  assert.equal(idea.production.footage_status, 'filmed')
  assert.equal(idea.publishing.phase, 'concept') // a post date never implies "scheduled"

  const protectedField = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 4, ref: 'IDEA-999', version: 9 } })
  assert.equal(protectedField.status, 400)
  assert.deepEqual(protectedField.body.error.details.map((d) => d.code), ['protected_field', 'protected_field'])
  assert.equal((await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 4, title: null } })).body.error.details[0].code, 'not_clearable')
  assert.equal((await read()).ref, ref) // references never change
})

test('excluding one change at commit applies the rest', async () => {
  const { approve, call } = await setup()
  const ref = (await approve('/api/v1/content-ideas', 'POST', { title: 'Bali', caption: 'Keep this caption' })).commit.body.created[0].ref
  const result = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, caption: 'Replace it', music: 'Some song' }, { extra: { exclude: ['caption'] } })
  assert.deepEqual(result.commit.body.changed_fields, ['music'])
  const idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  assert.equal(idea.creative.caption, 'Keep this caption')
  assert.equal(idea.creative.music, 'Some song')
  const sneaky = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 2, notes: 'x' }, { extra: { exclude: ['title'] } })
  assert.equal(sneaky.commit.body.error.code, 'invalid_request')
})

test('a stale update can’t overwrite newer changes made on the website, and a retried update replays', async () => {
  const { approve, call, site } = await setup()
  const ref = (await approve('/api/v1/content-ideas', 'POST', { title: 'Kyoto', caption: 'v1' })).commit.body.created[0].ref
  const idea = (await call(`/api/v1/content-ideas/${ref}`)).body

  // Preview made, then the idea is edited on the website before the commit.
  const preview = (await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 1, caption: 'from ChatGPT' } })).body
  const planner = (await site('/api/planner')).body.cards
  const card = planner.find((c) => c.id === idea.id)
  assert.equal(card.ref, ref)
  const saved = await site('/api/planner', { method: 'PUT', body: { save: [{ ...card, caption: 'edited on the website' }], remove: [] } })
  assert.equal(saved.status, 200)
  const late = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 1, caption: 'from ChatGPT', mode: 'commit', preview_token: preview.preview_token, user_approved: true } })
  assert.equal(late.status, 409)
  conforms('/api/v1/content-ideas/{id}', 'patch', 409, late.body)
  assert.equal((await call(`/api/v1/content-ideas/${ref}`)).body.creative.caption, 'edited on the website')

  // A retry of an update that succeeded returns its result instead of failing.
  const ok = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 2, music: 'A song' }, { idem: 'patch-1' })
  assert.equal(ok.commit.status, 200)
  const retry = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 2, music: 'A song', mode: 'commit', preview_token: ok.preview.body.preview_token, user_approved: true }, headers: { 'Idempotency-Key': 'patch-1' } })
  assert.equal(retry.status, 200)
  assert.equal(retry.body.replayed, true)
  assert.equal(retry.body.version, ok.commit.body.version)
})

test('the website can’t overwrite an idea changed through the API since the page loaded it, and never deletes ideas it didn’t know about', async () => {
  const { approve, site } = await setup()
  const first = (await approve('/api/v1/content-ideas', 'POST', { title: 'Loaded idea' })).commit.body.created[0]
  const pageCopy = (await site('/api/planner')).body.cards
  await approve(`/api/v1/content-ideas/${first.ref}`, 'PATCH', { expected_version: 1, caption: 'ChatGPT caption' })
  const second = (await approve('/api/v1/content-ideas', 'POST', { title: 'Created while the page was open' })).commit.body.created[0]

  const stale = await site('/api/planner', { method: 'PUT', body: { save: [{ ...pageCopy[0], title: 'Renamed on the page' }], remove: [] } })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.conflict, true)
  const now = (await site('/api/planner')).body.cards
  assert.equal(now.find((c) => c.id === first.id).caption, 'ChatGPT caption')
  assert.ok(now.some((c) => c.id === second.id))

  // A page from before this change (sending its whole old list) is turned away instead of deleting anything.
  const oldPage = await site('/api/planner', { method: 'PUT', body: { cards: pageCopy } })
  assert.equal(oldPage.status, 409)
  assert.equal((await site('/api/planner')).body.cards.length, 2)
})

test('ideas created through the API show up on the website with all their details', async () => {
  const { approve, site } = await setup()
  const series = await approve('/api/v1/series', 'POST', { name: 'Japan by train' })
  assert.equal(series.commit.status, 201)
  conforms('/api/v1/series', 'post', 201, series.commit.body)
  const seriesId = series.commit.body.series.id
  await approve('/api/v1/content-ideas', 'POST', { title: 'Nikko', series_id: seriesId, platforms: ['tiktok', 'yt-long'], footage_status: 'not-filmed', hooks: ['One', 'Two'], preferred_hook: 'Two', shot_list: ['Bridge'] })
  const card = (await site('/api/planner')).body.cards.find((c) => c.title === 'Nikko')
  assert.equal(card.seriesId, seriesId)
  assert.equal(card.footage, 'not-filmed')
  assert.deepEqual(card.platforms, ['tiktok', 'yt-long'])
  assert.equal(card.preferredHook, 'Two')
  assert.equal(card.shots[0].text, 'Bridge')
  assert.match(card.ref, /^IDEA-/)

  // The website keeps working as before: edit, duplicate (new reference), delete.
  const edited = await site('/api/planner', { method: 'PUT', body: { save: [{ ...card, title: 'Nikko in 3 nights' }], remove: [] } })
  assert.equal(edited.status, 200)
  const copy = { ...card, id: 'copy-1', ref: '', version: undefined, title: 'Nikko for YouTube' }
  const dup = await site('/api/planner', { method: 'PUT', body: { save: [copy], remove: [] } })
  const copied = dup.body.cards.find((c) => c.id === 'copy-1')
  assert.notEqual(copied.ref, card.ref)
  assert.match(copied.ref, /^IDEA-/)
  const gone = await site('/api/planner', { method: 'PUT', body: { save: [], remove: [{ id: 'copy-1', version: copied.version }] } })
  assert.equal(gone.status, 200)
  assert.ok(!gone.body.cards.some((c) => c.id === 'copy-1'))
})

test('series: an existing name (any case) returns the existing series instead of a copy', async () => {
  const { approve, call } = await setup()
  const first = await approve('/api/v1/series', 'POST', { name: 'Singapore weekends' })
  const again = await call('/api/v1/series', { method: 'POST', body: { name: '  singapore WEEKENDS ' } })
  assert.equal(again.status, 200)
  assert.equal(again.body.existing.id, first.commit.body.series.id)
  conforms('/api/v1/series', 'post', 200, again.body)
  const meta = await call('/api/v1/content-metadata')
  conforms('/api/v1/content-metadata', 'get', 200, meta.body)
  assert.deepEqual(meta.body.series.map((s) => s.name), ['Singapore weekends'])
})

test('listing: compact summaries, filters, search, reference lookup, sorting and stable pages', async () => {
  const { approve, call } = await setup()
  await approve('/api/v1/content-ideas', 'POST', { ideas: [
    { title: 'Kyoto temples', destination: 'Kyoto', platforms: ['tiktok'], priority: 'high', script: 'Long script…', target_post_date: '2027-01-05' },
    { title: 'Osaka food', destination: 'Osaka', platforms: ['ig-reel'], footage_status: 'filmed', caption: 'Yum' },
    { title: 'Published one', destination: 'Kyoto', phase: 'scheduled', target_post_date: '2026-12-01' },
    ...Array.from({ length: 12 }, (_, i) => ({ title: `Filler ${String(i).padStart(2, '0')}` })),
  ] })
  await approve('/api/v1/content-ideas', 'POST', { ideas: Array.from({ length: 10 }, (_, i) => ({ title: `Filler ${String(i + 12).padStart(2, '0')}` })) })

  const page = await call('/api/v1/content-ideas')
  assert.equal(page.status, 200)
  conforms('/api/v1/content-ideas', 'get', 200, page.body)
  assert.equal(page.body.items.length, 20)
  const kyoto = (await call('/api/v1/content-ideas?q=KYOTO%20temples')).body.items
  assert.equal(kyoto.length, 1)
  assert.equal(kyoto[0].has_script, true)
  assert.equal(kyoto[0].script, undefined) // full text only on the detail endpoint
  assert.equal(kyoto[0].caption, undefined)

  const byRef = (await call(`/api/v1/content-ideas?ref=${kyoto[0].ref.toLowerCase()}`)).body.items
  assert.deepEqual(byRef.map((i) => i.title), ['Kyoto temples'])
  assert.equal((await call('/api/v1/content-ideas?destination=kyoto&scheduled=true')).body.items[0].title, 'Published one') // published content is readable
  assert.deepEqual((await call('/api/v1/content-ideas?platform=tiktok,ig-reel&sort=priority')).body.items.map((i) => i.title), ['Kyoto temples', 'Osaka food'])
  assert.deepEqual((await call('/api/v1/content-ideas?footage_status=filmed')).body.items.map((i) => i.title), ['Osaka food'])
  assert.deepEqual((await call('/api/v1/content-ideas?post_date_from=2027-01-01')).body.items.map((i) => i.title), ['Kyoto temples'])
  assert.deepEqual(Object.keys((await call('/api/v1/content-ideas?q=osaka&fields=title,phase')).body.items[0]).sort(), ['id', 'phase', 'ref', 'title'])

  // Walk every page by title: each idea exactly once, in order.
  const seen = []
  let cursor = null
  do {
    const result = (await call(`/api/v1/content-ideas?sort=created&order=asc&limit=7&include_total=true${cursor ? `&cursor=${cursor}` : ''}`)).body
    assert.equal(result.total, 25)
    seen.push(...result.items.map((item) => item.ref))
    cursor = result.next_cursor
  } while (cursor)
  assert.equal(seen.length, 25)
  assert.equal(new Set(seen).size, 25)

  const wrong = await call('/api/v1/content-ideas?phase=done&limit=500&colour=red')
  assert.equal(wrong.status, 400)
  conforms('/api/v1/content-ideas', 'get', 400, wrong.body)
  assert.deepEqual(wrong.body.error.details.map((d) => d.field).sort(), ['colour', 'limit', 'phase'])
  assert.equal((await call('/api/v1/content-ideas?cursor=garbage')).body.error.details[0].code, 'invalid_cursor')
})

test('detail: by id or reference, selected fields, and 404 for unknown or SEO cards', async () => {
  const { approve, call, site } = await setup()
  const made = (await approve('/api/v1/content-ideas', 'POST', { title: 'Bali villa tour', caption: 'Cap', script: 'Script' })).commit.body.created[0]
  const byId = await call(`/api/v1/content-ideas/${made.id}`)
  const byRef = await call(`/api/v1/content-ideas/${made.ref}`)
  assert.deepEqual(byId.body, byRef.body)
  const some = (await call(`/api/v1/content-ideas/${made.ref}?fields=caption,script`)).body
  assert.deepEqual(Object.keys(some).sort(), ['created_at', 'creative', 'id', 'rank', 'ref', 'updated_at', 'version'])
  assert.deepEqual(some.creative, { caption: 'Cap', script: 'Script' })
  const missing = await call('/api/v1/content-ideas/IDEA-999')
  assert.equal(missing.status, 404)
  conforms('/api/v1/content-ideas/{id}', 'get', 404, missing.body)
  await site('/api/planner', { method: 'PUT', body: { save: [{ id: 'seo-x', kind: 'seo', title: 'SEO thing' }], remove: [] } })
  assert.equal((await call('/api/v1/content-ideas/seo-x')).status, 404)
})

test('activity is recorded for API writes, with field names but no creative text', async () => {
  const { approve, fake } = await setup()
  const ref = (await approve('/api/v1/content-ideas', 'POST', { title: 'Log me', script: 'SECRET SCRIPT TEXT' })).commit.body.created[0].ref
  await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, caption: 'PRIVATE CAPTION' })
  const { rows } = await fake.sql('select action, ref, fields, integration from studio_api_activity order by id')
  assert.deepEqual(rows.map((row) => [row.action, row.ref]), [['create_idea', ref], ['update_idea', ref]])
  assert.deepEqual(rows[1].fields, ['caption'])
  assert.equal(rows[0].integration, 'Test integration')
  assert.ok(!JSON.stringify(rows).includes('SECRET') && !JSON.stringify(rows).includes('PRIVATE'))
})

test('rate limit: more than 120 requests a minute get 429', async () => {
  const { call } = await setup()
  let last
  for (let i = 0; i < 121; i += 1) last = await call('/api/v1/content-metadata')
  assert.equal(last.status, 429)
  conforms('/api/v1/content-metadata', 'get', 429, last.body)
})

test('errors never leak SQL or internals, and oversized or non-JSON bodies are refused', async () => {
  const { call } = await setup()
  const big = await call('/api/v1/content-ideas', { method: 'POST', body: { title: 'x', notes: 'y'.repeat(300_000) } })
  assert.equal(big.status, 413)
  const request = new Request('https://studio.test/api/v1/content-ideas', { method: 'POST', headers: { Authorization: 'Bearer csk_' + 'a'.repeat(43) }, body: '{nope' })
  const response = await handle(request, {}, {})
  const text = await response.text()
  assert.ok(!/select|insert|postgres|supabase\.co|stack/i.test(text))
  const http = await handle(new Request('http://content.example.com/api/v1/content-ideas'), {}, {})
  assert.equal(http.status, 400)
})

test('rank: new ideas join the bottom, the API shows the same rank # as the website, and sorts by it', async () => {
  const { approve, call, site } = await setup()
  await approve('/api/v1/content-ideas', 'POST', { ideas: [{ title: 'First' }, { title: 'Second' }, { title: 'Third' }] })
  const byRank = async () => (await call('/api/v1/content-ideas?sort=rank&fields=rank,title')).body.items.map((item) => `${item.rank} ${item.title}`)
  assert.deepEqual(await byRank(), ['1 First', '2 Second', '3 Third'])

  // Re-ranked on the website: Third moves to the top (only that idea changes).
  const cards = (await site('/api/planner')).body.cards
  const third = cards.find((card) => card.title === 'Third')
  const first = cards.find((card) => card.title === 'First')
  const moved = await site('/api/planner', { method: 'PUT', body: { save: [{ ...third, rank: first.rank - 1000 }], remove: [] } })
  assert.equal(moved.status, 200)
  assert.deepEqual(await byRank(), ['1 Third', '2 First', '3 Second'])
  assert.equal((await call('/api/v1/content-ideas/' + third.ref + '?fields=title')).body.rank, 1)

  await approve('/api/v1/content-ideas', 'POST', { title: 'Fourth' })
  assert.equal((await byRank())[3], '4 Fourth')
  // Rank isn't something the API can set.
  const refused = await call('/api/v1/content-ideas/' + third.ref, { method: 'PATCH', body: { expected_version: 2, rank: 9 } })
  assert.equal(refused.body.error.details[0].code, 'protected_field')
})

test('blog: create, get, filter, update and schedule a blog idea, and the website sees it', async () => {
  const { approve, call, site } = await setup()
  const meta = await call('/api/v1/content-metadata')
  conforms('/api/v1/content-metadata', 'get', 200, meta.body)
  assert.ok(meta.body.platforms.some((p) => p.id === 'blog'))
  assert.deepEqual(meta.body.field_labels.blog, { caption: 'Article draft', script: 'Article outline' })

  const train = await approve('/api/v1/series', 'POST', { name: 'Japan by train' })
  const seriesId = train.commit.body.series.id
  const created = await approve('/api/v1/content-ideas', 'POST', { ideas: [
    { title: 'Japan rail pass: is it worth it?', platforms: ['blog'], destination: 'Japan', series_id: seriesId, priority: 'high', estimated_effort: 'high', content_pillar: 'practical', notes: 'Check 2027 prices', script: '1. Prices\n2. Routes' },
    { title: 'Japan rail pass reel', platforms: ['tiktok'], destination: 'Japan', allow_duplicate: true },
  ] })
  assert.equal(created.commit.status, 201)
  const ref = created.commit.body.created[0].ref

  // Retrieve: every field as sent, with the series named.
  let idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  assert.deepEqual(idea.publishing.platforms, ['blog'])
  assert.equal(idea.publishing.phase, 'concept')
  assert.deepEqual(idea.concept.series, { id: seriesId, name: 'Japan by train' })
  assert.deepEqual([idea.concept.destination, idea.concept.content_pillar, idea.concept.estimated_effort, idea.publishing.priority, idea.production.notes, idea.creative.script],
    ['Japan', 'practical', 'high', 'high', 'Check 2027 prices', '1. Prices\n2. Routes'])

  // Filter: only the blog idea; it's in the ranked list like the rest.
  const blogs = await call('/api/v1/content-ideas?platform=blog&sort=rank')
  conforms('/api/v1/content-ideas', 'get', 200, blogs.body)
  assert.deepEqual(blogs.body.items.map((item) => [item.ref, item.platforms, item.rank]), [[ref, ['blog'], 1]])
  assert.equal((await call('/api/v1/content-ideas?platform=blog,tiktok')).body.items.length, 2)

  // Update through the writing phases with a full-length article draft.
  const article = 'A long article. '.repeat(2500).trim() // ~40,000 characters
  const drafted = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, phase: 'script', caption: article })
  assert.equal(drafted.commit.status, 200)
  const produced = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 2, phase: 'production', append: { notes: 'Photos picked' } })
  assert.equal(produced.commit.status, 200)

  // Schedule: phase scheduled with a target date; the scheduled filter and date range find it.
  const scheduled = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 3, phase: 'scheduled', target_post_date: '2027-02-01' })
  assert.equal(scheduled.commit.status, 200)
  idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  assert.deepEqual([idea.publishing.phase, idea.publishing.target_post_date, idea.creative.caption.length], ['scheduled', '2027-02-01', article.length])
  assert.deepEqual((await call('/api/v1/content-ideas?platform=blog&scheduled=true&post_date_from=2027-02-01&post_date_to=2027-02-28')).body.items.map((item) => item.ref), [ref])
  assert.equal((await call('/api/v1/content-ideas?platform=blog&scheduled=false')).body.items.length, 0)

  // The website gets the same idea (whole article included) and can save it back unchanged.
  const card = (await site('/api/planner')).body.cards.find((c) => c.ref === ref)
  assert.deepEqual([card.platforms, card.phase, card.postDate, card.caption.length], [['blog'], 'scheduled', '2027-02-01', article.length])
  const saved = await site('/api/planner', { method: 'PUT', body: { save: [{ ...card, priority: 'medium' }], remove: [] } })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.cards.find((c) => c.ref === ref).caption.length, article.length)
})

test('several platforms: create, get, filter (listed once), update with preview and approval, and the website agrees', async () => {
  const { approve, call, site, cardCount } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { ideas: [
    { title: 'Penang street food', destination: 'Penang', platforms: ['blog', 'tiktok', 'ig-reel'] },
    { title: 'Langkawi cable car', platforms: ['yt-short'] },
    { title: 'No platform yet' },
  ] })
  assert.equal(created.commit.status, 201)
  conforms('/api/v1/content-ideas', 'post', 201, created.commit.body)
  conforms('/api/v1/content-ideas', 'post', 200, created.preview.body)
  assert.deepEqual(created.preview.body.ideas[0].proposed.platforms, ['tiktok', 'ig-reel', 'blog'])
  const ref = created.commit.body.created[0].ref

  const idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  assert.deepEqual(idea.publishing.platforms, ['tiktok', 'ig-reel', 'blog'])
  assert.equal('platform' in idea.publishing, false)

  // Any of the platforms asked for; the idea comes back once, at its one rank.
  const list = await call('/api/v1/content-ideas?platform=tiktok,ig-reel,blog&sort=rank&include_total=true')
  conforms('/api/v1/content-ideas', 'get', 200, list.body)
  assert.deepEqual(list.body.items.map((item) => [item.ref, item.rank]), [[ref, 1]])
  for (const platform of ['tiktok', 'ig-reel', 'blog']) assert.deepEqual((await call(`/api/v1/content-ideas?platform=${platform}`)).body.items.map((item) => item.ref), [ref])
  assert.deepEqual((await call('/api/v1/content-ideas?platform=none')).body.items.map((item) => item.title), ['No platform yet'])
  assert.equal((await call('/api/v1/content-ideas?sort=rank')).body.items.length, 3)

  // Updates still need a preview and approval.
  const unapproved = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 1, append: { platforms: ['yt-long'] }, mode: 'commit' } })
  assert.notEqual(unapproved.status, 200)
  assert.deepEqual((await call(`/api/v1/content-ideas/${ref}`)).body.publishing.platforms, ['tiktok', 'ig-reel', 'blog'])

  const added = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, append: { platforms: ['yt-long', 'blog'] } })
  conforms('/api/v1/content-ideas/{id}', 'patch', 200, added.preview.body)
  assert.deepEqual(added.preview.body.changes.map((c) => [c.change_id, c.added]), [['append.platforms', ['yt-long']]])
  assert.equal(added.commit.status, 200)
  const replaced = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 2, platforms: ['blog'], phase: 'scheduled', target_post_date: '2027-03-01' })
  assert.equal(replaced.commit.status, 200)
  assert.deepEqual(replaced.preview.body.changes.find((c) => c.field === 'platforms').current, ['tiktok', 'ig-reel', 'yt-long', 'blog'])
  const cleared = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 3, platforms: null })
  assert.equal(cleared.commit.status, 200)
  assert.deepEqual((await call(`/api/v1/content-ideas/${ref}`)).body.publishing.platforms, [])

  // The website sees the list, saves a new one, and the API reads it back.
  const card = (await site('/api/planner')).body.cards.find((c) => c.ref === ref)
  assert.deepEqual(card.platforms, [])
  const saved = await site('/api/planner', { method: 'PUT', body: { save: [{ ...card, platforms: ['ig-post', 'blog'] }], remove: [] } })
  assert.equal(saved.status, 200)
  assert.deepEqual((await call(`/api/v1/content-ideas/${ref}`)).body.publishing.platforms, ['ig-post', 'blog'])
  assert.equal(await cardCount(), 3)
})

test('migration: ideas saved with a single platform keep it everywhere, and are saved in the new shape when next changed', async () => {
  const before = `insert into public.studio_cards (id, data) values
    ('one', '{"id":"one","kind":"content","title":"Saved with one","platform":"ig-reel","created":"2026-11-01T00:00:00Z"}'),
    ('none', '{"id":"none","kind":"content","title":"Saved with none","platform":"","created":"2026-11-02T00:00:00Z"}'),
    ('text', '{"id":"text","kind":"content","title":"Free text","platforms":["TikTok"],"created":"2026-11-03T00:00:00Z"}')`
  const { fake, approve, call, site } = await setup({ before })
  const byTitle = async () => Object.fromEntries((await call('/api/v1/content-ideas?fields=title,platforms')).body.items.map((item) => [item.title, item.platforms ?? []]))
  assert.deepEqual(await byTitle(), { 'Saved with one': ['ig-reel'], 'Saved with none': [], 'Free text': ['tiktok'] })
  assert.deepEqual((await call('/api/v1/content-ideas?platform=ig-reel')).body.items.map((item) => item.title), ['Saved with one'])
  const cards = Object.fromEntries((await site('/api/planner')).body.cards.map((card) => [card.title, card.platforms]))
  assert.deepEqual(cards, { 'Saved with one': ['ig-reel'], 'Saved with none': [], 'Free text': ['tiktok'] })

  // Reading changes nothing stored; the next change saves the new shape.
  const stored = async (id) => (await fake.sql(`select data from studio_cards where id = '${id}'`)).rows[0].data
  assert.equal((await stored('one')).platform, 'ig-reel')
  const ref = (await call('/api/v1/content-ideas?ref=IDEA-001')).body.items[0].ref
  const update = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, append: { platforms: ['blog'] } })
  assert.equal(update.commit.status, 200)
  const data = await stored('one')
  assert.deepEqual(data.platforms, ['ig-reel', 'blog'])
  assert.equal('platform' in data, false)
})

test('backward compatibility: an older client sending "platform" still creates and updates ideas, through preview and approval', async () => {
  const { approve, call } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { title: 'Old connector idea', platform: 'tiktok' })
  assert.equal(created.commit.status, 201)
  const ref = created.commit.body.created[0].ref
  assert.deepEqual((await call(`/api/v1/content-ideas/${ref}`)).body.publishing.platforms, ['tiktok'])
  const updated = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, platform: 'blog' })
  assert.equal(updated.commit.status, 200)
  assert.deepEqual((await call(`/api/v1/content-ideas/${ref}`)).body.publishing.platforms, ['tiktok', 'blog'])
  const both = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 2, platform: 'blog', platforms: ['blog'] } })
  assert.equal(both.status, 400)
  assert.equal(both.body.error.details[0].code, 'conflicting_fields')
  conforms('/api/v1/content-ideas/{id}', 'patch', 400, both.body)
})

test('the database duplicate check ignores platforms, also after updating an existing database with studio-platforms.sql', async () => {
  const fresh = await createFakeSupabase()
  const key = async (fake, data) => (await fake.sql(`select public.studio_dup_key('${JSON.stringify(data)}'::jsonb) as k`)).rows[0].k
  assert.equal(await key(fresh, { title: ' Hawker  Guide', destination: 'Singapore', platforms: ['tiktok'] }), 'hawker guide|singapore')
  // An existing database still has the old function until studio-platforms.sql is run.
  const old = await createFakeSupabase()
  await old.sql(`create or replace function public.studio_dup_key(p_data jsonb) returns text language sql immutable set search_path = public as $$ select public.studio_norm(p_data->>'title') || '|' || public.studio_norm(p_data->>'destination') || '|' || coalesce(p_data->>'platform', '') $$`)
  assert.equal(await key(old, { title: 'A', destination: 'B', platform: 'tiktok' }), 'a|b|tiktok')
  await old.db.exec(readFileSync(new URL('../../supabase/studio-platforms.sql', import.meta.url), 'utf8'))
  assert.equal(await key(old, { title: 'A', destination: 'B', platform: 'tiktok' }), 'a|b')
})

test('posted: an idea moves from scheduled to posted with preview and approval, and the website and filters agree', async () => {
  const { approve, call, site } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { title: 'Batu Caves at sunrise', platforms: ['tiktok'], phase: 'scheduled', target_post_date: '2027-01-15' })
  const ref = created.commit.body.created[0].ref
  const posted = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, phase: 'posted' })
  conforms('/api/v1/content-ideas/{id}', 'patch', 200, posted.preview.body)
  // Posted marks its platform posted today (the test clock's date), shown in the preview like any other change.
  assert.deepEqual(posted.preview.body.changes.map((c) => c.change_id), ['publications.tiktok', 'phase'])
  assert.deepEqual(posted.preview.body.changes[0].proposed, { platform: 'tiktok', status: 'posted', published_date: '2026-12-20', published_time: null, url: null, account_id: null, account_handle: null, date_verified: true })
  assert.deepEqual(posted.preview.body.changes[1], { change_id: 'phase', field: 'phase', action: 'replace', current: 'scheduled', proposed: 'posted' })
  assert.equal(posted.commit.status, 200)
  const idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  assert.equal(idea.publishing.phase, 'posted')
  assert.deepEqual((await call('/api/v1/content-ideas?phase=posted')).body.items.map((item) => item.ref), [ref])
  assert.deepEqual((await call('/api/v1/content-ideas?scheduled=true')).body.items.map((item) => item.ref), [ref])
  assert.equal((await call('/api/v1/content-ideas?scheduled=false')).body.items.length, 0)
  const meta = await call('/api/v1/content-metadata')
  assert.ok(meta.body.phases.some((phase) => phase.id === 'posted'))
  assert.equal((await site('/api/planner')).body.cards.find((card) => card.ref === ref).phase, 'posted')
})

test('dashboard: built from the website’s one planner load, it matches records made through the API and follows changes', async () => {
  const { dashboard } = await import('../../shared/dashboard.mjs')
  const { approve, call, site, fake } = await setup()
  const train = await approve('/api/v1/series', 'POST', { name: 'Japan by train' })
  await approve('/api/v1/series', 'POST', { name: 'Nothing here yet' })
  const seriesId = train.commit.body.series.id
  const today = '2026-12-22'
  const created = await approve('/api/v1/content-ideas', 'POST', { ideas: [
    { title: 'Kyoto reel', platforms: ['ig-reel', 'tiktok'], phase: 'posted', target_post_date: '2026-12-20', content_pillar: 'storytelling', series_id: seriesId },
    { title: 'Osaka carousel', platforms: ['ig-post'], phase: 'scheduled', target_post_date: '2026-12-24', content_types: ['photo'], footage_status: 'not-required' },
    { title: 'Nara walk', platforms: ['tiktok'], priority: 'high', target_post_date: '2026-12-19', footage_status: 'filmed', content_types: ['voiceover'], script: 'Script', series_id: seriesId },
    { title: 'Undated idea' },
  ] })
  assert.equal(created.commit.status, 201)
  const load = async () => (await site('/api/planner')).body.cards
  let data = dashboard(await load(), { today })
  assert.deepEqual([data.summary.published.ideas, data.summary.open.total, data.summary.open.high, data.summary.due.total, data.summary.due.scheduled, data.summary.footage.filmed], [1, 3, 1, 1, 1, 1])
  assert.deepEqual(data.next.items.map((item) => [item.card.title, item.overdue, item.step.label]), [['Nara walk', true, 'Edit'], ['Osaka carousel', false, 'Scheduled']])
  assert.ok(data.next.items.every((item) => /^IDEA-\d{3}$/.test(item.card.ref)))
  assert.deepEqual(data.rhythm.map((goal) => goal.count), [1, 0, 0])
  assert.deepEqual(data.series.map((row) => [row.name, row.posted, row.open]), [['Japan by train', 1, 1], ['Nothing here yet', 0, 0]])
  assert.equal(data.pipeline.reduce((sum, phase) => sum + phase.count, 0), data.summary.open.total)

  // A change made elsewhere (ChatGPT) shows on the next load: Nara walk is posted today.
  const nara = data.next.items[0].card
  const posted = await approve(`/api/v1/content-ideas/${nara.ref}`, 'PATCH', { expected_version: nara.version, phase: 'posted', target_post_date: today })
  assert.equal(posted.commit.status, 200)
  data = dashboard(await load(), { today })
  assert.deepEqual([data.summary.published.ideas, data.summary.open.total, data.next.items.length], [2, 2, 1])
  assert.equal(data.series[0].posted, 2)

  // The dashboard reads nothing the website's sign-in doesn't allow: another account gets no cards at all.
  const stranger = await fake.addUser('stranger@example.com')
  const cards = await (await fake.fetchImpl(`${fake.env.SUPABASE_URL}/rest/v1/rpc/studio_read_cards`, { method: 'POST', headers: { apikey: fake.env.SUPABASE_ANON_KEY, Authorization: `Bearer user:${stranger}` }, body: '{}' })).json()
  assert.deepEqual(dashboard(cards.map((row) => row.data || row), { today }).summary.open.total, 0)
  assert.equal((await call('/api/v1/content-ideas')).status, 200) // the API is unchanged
})

test('per-platform publishing: preview and approval, one platform at a time, version checks, and the website agrees', async () => {
  const { approve, call, site } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { title: 'Penang street food', platforms: ['tiktok', 'ig-reel', 'blog'], phase: 'production' })
  const ref = created.commit.body.created[0].ref
  const read = async () => (await call(`/api/v1/content-ideas/${ref}`)).body

  // TikTok first (today by default), with a link.
  const tiktok = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, publications: [{ platform: 'tiktok', status: 'posted', url: 'https://www.tiktok.com/@me/video/1' }] })
  conforms('/api/v1/content-ideas/{id}', 'patch', 200, tiktok.preview.body)
  assert.deepEqual(tiktok.preview.body.changes.map((change) => change.change_id), ['publications.tiktok'])
  assert.equal(tiktok.commit.status, 200)
  let idea = await read()
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  assert.equal(idea.publishing.publication_status, 'partially-posted')
  assert.equal(idea.publishing.phase, 'production')
  assert.deepEqual(idea.publishing.publications[0], { platform: 'tiktok', status: 'posted', published_date: '2026-12-20', published_time: null, url: 'https://www.tiktok.com/@me/video/1', account_id: null, account_handle: null, date_verified: true, analytics_snapshots: 0 })

  // A stale update is refused; a commit without approval changes nothing.
  const stale = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 1, publications: [{ platform: 'blog', status: 'posted' }], mode: 'preview' } })
  assert.equal(stale.status, 409)
  const unapproved = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: 2, publications: [{ platform: 'blog', status: 'posted' }], mode: 'commit' } })
  assert.notEqual(unapproved.status, 200)
  assert.equal((await read()).publishing.publications[2].status, 'not-posted')

  // Instagram a week earlier (a historical post), then the blog: the idea is Posted, each date kept.
  await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 2, publications: [{ platform: 'ig-reel', status: 'posted', published_date: '2026-12-13' }] })
  const blog = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 3, publications: [{ platform: 'blog', status: 'posted', published_date: '2026-12-19' }] })
  assert.deepEqual(blog.preview.body.changes.map((change) => change.change_id), ['publications.blog', 'phase'])
  idea = await read()
  assert.deepEqual([idea.publishing.publication_status, idea.publishing.phase], ['posted', 'posted'])
  assert.deepEqual(idea.publishing.publications.map((item) => item.published_date), ['2026-12-20', '2026-12-13', '2026-12-19'])
  assert.deepEqual((await call('/api/v1/content-ideas?publication_status=posted')).body.items.map((item) => item.ref), [ref])

  // The website shows the same and can change one platform without touching the others.
  const card = (await site('/api/planner')).body.cards.find((c) => c.ref === ref)
  assert.deepEqual(Object.keys(card.publications), ['tiktok', 'ig-reel', 'blog'])
  const edited = { ...card, publications: { ...card.publications, blog: { ...card.publications.blog, date: '2026-12-18' } } }
  assert.equal((await site('/api/planner', { method: 'PUT', body: { save: [edited], remove: [] } })).status, 200)
  idea = await read()
  assert.deepEqual(idea.publishing.publications.map((item) => item.published_date), ['2026-12-20', '2026-12-13', '2026-12-18'])
})

test('migration: posted ideas saved before per-platform publishing keep everything and get provisional, unverified dates', async () => {
  const before = `insert into public.studio_cards (id, data) values
    ('single', '{"id":"single","kind":"content","title":"Single","phase":"posted","platform":"ig-reel","postDate":"2026-11-30","caption":"Keep","rank":2000,"created":"2026-11-01T00:00:00Z"}'),
    ('multi', '{"id":"multi","kind":"content","title":"Multi","phase":"posted","platforms":["tiktok","blog"],"postDate":"2026-11-30","created":"2026-11-02T00:00:00Z"}'),
    ('undated', '{"id":"undated","kind":"content","title":"Undated","phase":"posted","platforms":["ig-post"],"created":"2026-11-03T00:00:00Z"}'),
    ('draft', '{"id":"draft","kind":"content","title":"Draft","phase":"script","platforms":["tiktok"],"postDate":"2027-01-10","created":"2026-11-04T00:00:00Z"}')`
  const { approve, call, site } = await setup({ before })
  const get = async (ref) => (await call(`/api/v1/content-ideas/${ref}`)).body
  const single = await get('IDEA-001')
  assert.deepEqual(single.publishing.publications, [{ platform: 'ig-reel', status: 'posted', published_date: '2026-11-30', published_time: null, url: null, distribution: null, account_id: null, account_handle: null, date_verified: false, analytics_snapshots: 0 }])
  // Posted on all its platforms: out of the backlog ranking, so no rank #.
  assert.deepEqual([single.creative.caption, single.rank, single.publishing.platforms, single.publishing.target_post_date], ['Keep', null, ['ig-reel'], '2026-11-30'])
  const multi = await get('IDEA-002')
  assert.deepEqual(multi.publishing.publications.map((item) => [item.platform, item.status, item.published_date]), [['tiktok', 'posted', null], ['blog', 'posted', null]])
  assert.equal((await get('IDEA-003')).publishing.publications[0].published_date, null)
  assert.equal((await get('IDEA-004')).publishing.publication_status, 'not-posted')

  // Confirming a date through the API makes it verified; the website sees the carried-over flag until then.
  const cards = Object.fromEntries((await site('/api/planner')).body.cards.map((card) => [card.title, card]))
  assert.equal(cards.Single.publications['ig-reel'].verified, false)
  const confirm = await approve('/api/v1/content-ideas/IDEA-001', 'PATCH', { expected_version: single.version, publications: [{ platform: 'ig-reel', published_date: '2026-11-30' }] })
  assert.equal(confirm.commit.status, 200)
  assert.equal((await get('IDEA-001')).publishing.publications[0].date_verified, true)

  // Dashboard: unique ideas versus platform posts, dated by real publication dates only.
  const { dashboard } = await import('../../shared/dashboard.mjs')
  const data = dashboard((await site('/api/planner')).body.cards, { today: '2026-12-05' })
  assert.deepEqual([data.summary.published.ideas, data.summary.published.posts], [3, 4])
  assert.equal(data.balance.recent.total, 1) // only Single has a date; Multi and Undated aren't given one
  assert.equal(data.balance.recent.undated, 2)
})

test('older clients: an integration sending only "phase": "posted" still works and every platform gets a date', async () => {
  const { approve, call } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { title: 'Old connector', platform: 'tiktok' })
  const ref = created.commit.body.created[0].ref
  const posted = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: 1, phase: 'posted' })
  assert.equal(posted.commit.status, 200)
  const idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  assert.deepEqual(idea.publishing.publications, [{ platform: 'tiktok', status: 'posted', published_date: '2026-12-20', published_time: null, url: null, account_id: null, account_handle: null, date_verified: true, analytics_snapshots: 0 }])
  assert.equal((await call('/api/v1/content-ideas?scheduled=true')).body.items.length, 1)
})

// ---- Analytics ----------------------------------------------------------------------------------------------------
// The clock is 2026-12-20 18:00 in Singapore (the studio's timezone).

async function postedIdea(approve) {
  const created = await approve('/api/v1/content-ideas', 'POST', {
    title: 'Night market in 30 seconds', platforms: ['tiktok', 'ig-reel'], phase: 'production', caption: 'The caption', script: 'The script',
    publications: [{ platform: 'tiktok', status: 'posted', published_date: '2026-12-15' }],
  })
  return created.commit.body.created[0].ref
}

test('analytics: eligibility per platform, preview and approval, history kept, duplicates and retries refused, missing values stay null', async () => {
  const { approve, call } = await setup()
  const ref = await postedIdea(approve)
  const base = `/api/v1/content-ideas/${ref}/analytics`

  // Partially posted: TikTok can have analytics, Instagram (not posted) can't, and says why.
  let list = await call(base)
  assert.equal(list.status, 200)
  conforms('/api/v1/content-ideas/{id}/analytics', 'get', 200, list.body)
  assert.deepEqual(list.body.platforms.map((item) => [item.platform, item.eligible, item.snapshot_count]), [['tiktok', true, 0], ['ig-reel', false, 0]])
  assert.match(list.body.platforms[1].unavailable_reason, /marked Posted/)
  assert.equal(list.body.timezone, 'Asia/Singapore')
  const notPosted = await call(base, { method: 'POST', body: { platform: 'ig-reel', captured_at: '2026-12-20T09:00', metrics: { views: 10 } } })
  assert.deepEqual([notPosted.status, notPosted.body.error.code], [409, 'analytics_not_allowed'])

  // Capture times: required, not before the published date, not in the future.
  const bad = async (body) => (await call(base, { method: 'POST', body: { platform: 'tiktok', metrics: { views: 10 }, ...body } })).body.error
  assert.deepEqual((await bad({})).details.map((item) => item.field), ['captured_at'])
  assert.equal((await bad({ captured_at: '2026-12-14T23:00' })).details[0].code, 'before_publication')
  assert.equal((await bad({ captured_at: '2026-12-20T18:30' })).details[0].code, 'future_date')
  assert.equal((await bad({ captured_at: '2026-12-16T09:00', metrics: { views: -1, likes: 2.5, plays: 3 } })).details.length, 3)

  // A snapshot from a screenshot taken earlier: preview (nothing saved), then commit.
  const first = await approve(base, 'POST', { platform: 'tiktok', captured_at: '2026-12-16T21:15', source: 'screenshot', metrics: { views: 4200, likes: 310, saves: 95 }, notes: 'Slow start' })
  conforms('/api/v1/content-ideas/{id}/analytics', 'post', 200, first.preview.body)
  assert.equal(first.preview.body.proposed.post_age_days, 1)
  assert.equal(first.commit.status, 201)
  conforms('/api/v1/content-ideas/{id}/analytics', 'post', 201, first.commit.body)
  const snapshot = first.commit.body.snapshot
  assert.equal(snapshot.metrics.comments, null) // not recorded: null, never 0
  assert.equal(snapshot.calculated.engagement_rate.value_percent, null)
  assert.match(snapshot.calculated.engagement_rate.unavailable_reason, /comments, shares/)
  assert.equal(snapshot.calculated.save_rate.value_percent, 2.26)
  assert.equal(snapshot.calculated.save_rate.denominator, 'views')
  assert.notEqual(snapshot.created_at.slice(0, 16), snapshot.captured_at) // entered now, captured earlier

  // A commit without the person's approval records nothing; a retry with the same Idempotency-Key adds nothing.
  const unapproved = await call(base, { method: 'POST', body: { platform: 'tiktok', captured_at: '2026-12-17T09:00', metrics: { views: 5000 }, mode: 'commit' }, headers: { 'Idempotency-Key': 'k-unapproved' } })
  assert.equal(unapproved.body.error.code, 'approval_required')
  const second = { platform: 'tiktok', captured_at: '2026-12-19T06:00:00Z', metrics: { views: 18250, likes: 1204, comments: 61, shares: 233, saves: 512 } } // 14:00 in Singapore
  const preview = await call(base, { method: 'POST', body: { ...second, mode: 'preview' } })
  const commit = (key) => call(base, { method: 'POST', body: { ...second, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true }, headers: { 'Idempotency-Key': key } })
  const done = await commit('k-second')
  assert.equal(done.status, 201)
  assert.equal(done.body.snapshot.captured_at, '2026-12-19T14:00')
  assert.equal(done.body.snapshot.calculated.engagement_rate.value_percent, 11.01)
  const retried = await commit('k-second')
  assert.deepEqual([retried.status, retried.body.replayed, retried.body.snapshot.id], [200, true, done.body.snapshot.id])
  conforms('/api/v1/content-ideas/{id}/analytics', 'post', 200, retried.body)
  // The same capture time again (a different request) is a duplicate.
  const again = await approve(base, 'POST', { ...second, metrics: { views: 18300 } })
  assert.deepEqual([again.preview.status, again.preview.body.error.code], [409, 'duplicate_snapshot'])

  // Both kept, latest first, the first unchanged; other platforms untouched.
  list = await call(base)
  const tiktok = list.body.platforms[0]
  assert.deepEqual(tiktok.snapshots.map((item) => item.captured_at), ['2026-12-19T14:00', '2026-12-16T21:15'])
  assert.deepEqual(tiktok.snapshots[1], snapshot)
  assert.equal(tiktok.latest_snapshot_id, done.body.snapshot.id)
  assert.equal(list.body.platforms[1].snapshot_count, 0)
  assert.equal((await call(`${base}?platform=ig-reel`)).body.platforms.length, 1)
  const idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  assert.deepEqual(idea.publishing.publications.map((item) => item.analytics_snapshots), [2, 0])
  // Recording analytics never touched the creative content.
  assert.deepEqual([idea.creative.caption, idea.creative.script, idea.publishing.phase], ['The caption', 'The script', 'production'])
})

test('analytics: correcting a snapshot through the API changes only what was sent; a read-only credential can read but not record', async () => {
  const { approve, call, tokens } = await setup()
  const ref = await postedIdea(approve)
  const base = `/api/v1/content-ideas/${ref}/analytics`
  const made = (await approve(base, 'POST', { platform: 'tiktok', captured_at: '2026-12-17T10:00', metrics: { views: 900, likes: 40, shares: 5 } })).commit.body.snapshot

  const fix = await approve(`${base}/${made.id}`, 'PATCH', { metrics: { views: 1900, shares: null }, notes: 'Views were mistyped' })
  conforms('/api/v1/content-ideas/{id}/analytics/{snapshot_id}', 'patch', 200, fix.preview.body)
  assert.deepEqual(fix.preview.body.changes.map((change) => change.field), ['notes', 'metrics.views', 'metrics.shares'])
  assert.equal(fix.commit.status, 200)
  conforms('/api/v1/content-ideas/{id}/analytics/{snapshot_id}', 'patch', 200, fix.commit.body)
  const after = (await call(base)).body.platforms[0].snapshots
  assert.equal(after.length, 1) // corrected in place, not added
  assert.deepEqual([after[0].metrics.views, after[0].metrics.likes, after[0].metrics.shares, after[0].notes], [1900, 40, null, 'Views were mistyped'])
  assert.equal(after[0].created_at, made.created_at)

  const nothing = await call(`${base}/${made.id}`, { method: 'PATCH', body: { metrics: { views: 1900 } } })
  assert.deepEqual(nothing.body.changes, [])
  assert.equal((await call(`${base}/nope`, { method: 'PATCH', body: { notes: 'x' } })).status, 404)
  assert.equal((await call(base, { token: tokens.read })).status, 200)
  assert.equal((await call(base, { method: 'POST', token: tokens.read, body: { platform: 'tiktok', captured_at: '2026-12-18T10:00', metrics: { views: 1 } } })).status, 403)
  // Analytics can't be written through the idea update.
  const current = (await call(`/api/v1/content-ideas/${ref}`)).body.version
  const sneaky = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: current, analytics: {} } })
  assert.equal(sneaky.body.error.details[0].code, 'unknown_field')
})

test('analytics: publishing changes that would leave analytics invalid are refused, through the API and the website', async () => {
  const { approve, call, site } = await setup()
  const ref = await postedIdea(approve)
  const base = `/api/v1/content-ideas/${ref}/analytics`
  await approve(base, 'POST', { platform: 'tiktok', captured_at: '2026-12-17T10:00', metrics: { views: 900 } })
  const version = (await call(`/api/v1/content-ideas/${ref}`)).body.version
  const refused = async (body) => (await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: version, ...body } })).body.error
  assert.equal((await refused({ publications: [{ platform: 'tiktok', status: 'scheduled' }] })).code, 'analytics_conflict')
  assert.equal((await refused({ publications: [{ platform: 'tiktok', published_date: '2026-12-18' }] })).details[0].code, 'published_after_analytics')
  // Clearing a posted date gives it today's date (publishing rule), which is after the snapshot.
  assert.equal((await refused({ publications: [{ platform: 'tiktok', published_date: null }] })).details[0].code, 'published_after_analytics')
  assert.equal((await refused({ platforms: ['ig-reel'] })).details[0].code, 'platform_removed')
  // Changes that leave the analytics valid still work: an earlier date, the other platform.
  const fine = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: version, publications: [{ platform: 'tiktok', published_date: '2026-12-14' }, { platform: 'ig-reel', status: 'scheduled' }] })
  assert.equal(fine.commit.status, 200)

  // The website's save is checked the same way, and nothing is stored when it's refused.
  const card = (await site('/api/planner')).body.cards.find((item) => item.ref === ref)
  const unposted = { ...card, publications: { ...card.publications, tiktok: { ...card.publications.tiktok, status: 'not-posted' } } }
  const saved = await site('/api/planner', { method: 'PUT', body: { save: [unposted], remove: [] } })
  assert.deepEqual([saved.status, saved.body.analytics], [409, true])
  assert.match(saved.body.error, /stay Posted/)
  const future = { ...card, analytics: { tiktok: [...card.analytics.tiktok, { id: 'f', capturedAt: '2099-01-01T09:00', createdAt: '', updatedAt: '', source: 'manual', metrics: { views: 5 }, notes: '' }] } }
  assert.match((await site('/api/planner', { method: 'PUT', body: { save: [future], remove: [] } })).body.error, /in the future/)
  const stored = (await site('/api/planner')).body.cards.find((item) => item.ref === ref)
  assert.deepEqual([stored.publications.tiktok.status, stored.analytics.tiktok.length], ['posted', 1])
  // A snapshot added on the website (as the idea page does) is kept, and the API sees it.
  const added = { ...stored, analytics: { tiktok: [...stored.analytics.tiktok, { id: 'w', capturedAt: '2026-12-20T17:55', createdAt: '2026-12-20T10:00:00.000Z', updatedAt: '2026-12-20T10:00:00.000Z', source: 'screenshot', metrics: { views: 2000 }, notes: '' }] } }
  assert.equal((await site('/api/planner', { method: 'PUT', body: { save: [added], remove: [] } })).status, 200)
  assert.deepEqual((await call(base)).body.platforms[0].snapshots.map((item) => item.id).at(0), 'w')
})

test('blog article link: set on the website, shown to the API (read-only), and kept when the API updates the idea', async () => {
  const { approve, call, site } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { ideas: [{ title: 'Where I stay for $15 a night', platforms: ['blog'] }] })
  const ref = created.commit.body.created[0].ref
  let idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  assert.equal(idea.publishing.blog_article, null)

  // The Blog Articles page links the article (saved on the idea through the website).
  const card = (await site('/api/planner')).body.cards.find((c) => c.ref === ref)
  assert.equal((await site('/api/planner', { method: 'PUT', body: { save: [{ ...card, article: 'how-i-save-hundreds-on-accommodation' }], remove: [] } })).status, 200)
  idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  assert.deepEqual(idea.publishing.blog_article, { slug: 'how-i-save-hundreds-on-accommodation', url: 'https://actuallyonmymind.com/stories/how-i-save-hundreds-on-accommodation/' })

  // An update through the API leaves the link alone, and the API can't set it.
  const updated = await approve(`/api/v1/content-ideas/${ref}`, 'PATCH', { expected_version: idea.version, priority: 'high' })
  assert.equal(updated.commit.status, 200)
  idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  assert.deepEqual([idea.publishing.priority, idea.publishing.blog_article?.slug], ['high', 'how-i-save-hundreds-on-accommodation'])
  const refused = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: idea.version, blog_article: { slug: 'other' }, mode: 'preview' } })
  assert.equal(refused.status, 400)
  assert.equal((await site('/api/planner')).body.cards.find((c) => c.ref === ref).article, 'how-i-save-hundreds-on-accommodation')
})

test('analytics batch: several ideas and platforms in one preview and approval, all or nothing, partial metrics, history kept, retries replay', async () => {
  const { approve, call, tokens } = await setup()
  const market = await postedIdea(approve) // TikTok posted 2026-12-15; Instagram Reel not posted
  const second = await approve('/api/v1/content-ideas', 'POST', {
    title: 'Hawker centre ordering guide', platforms: ['ig-post', 'tiktok'], phase: 'production',
    publications: [{ platform: 'ig-post', status: 'posted', published_date: '2026-12-10' }, { platform: 'tiktok', status: 'posted', published_date: '2026-12-11' }],
  })
  const guide = second.commit.body.created[0].ref
  const url = '/api/v1/analytics/snapshots'
  const entries = [
    { idea: market, platform: 'tiktok', captured_at: '2026-12-16T21:15', source: 'screenshot', metrics: { views: 4200, likes: 310 } }, // partial
    { idea: market, platform: 'tiktok', captured_at: '2026-12-19T14:00', metrics: { views: 18250, likes: 1204, comments: 61 } }, // a later reading of the same post
    { idea: guide, platform: 'ig-post', captured_at: '2026-12-12T09:00', metrics: { views: 900 }, notes: 'Entered from an old screenshot' },
    { idea: guide.toLowerCase(), platform: 'tiktok', captured_at: '2026-12-20T08:00', metrics: { views: 3100, shares: 40 } },
  ]

  // Preview: every entry, with its idea and what's there already; nothing saved yet.
  const preview = await call(url, { method: 'POST', body: { snapshots: entries } })
  assert.equal(preview.status, 200)
  conforms(url, 'post', 200, preview.body)
  assert.deepEqual(preview.body.snapshots.map((s) => [s.change_id, s.ref, s.platform, s.proposed.captured_at]), [['0', market, 'tiktok', '2026-12-16T21:15'], ['1', market, 'tiktok', '2026-12-19T14:00'], ['2', guide, 'ig-post', '2026-12-12T09:00'], ['3', guide, 'tiktok', '2026-12-20T08:00']])
  assert.equal(preview.body.ideas, 2)
  assert.equal(preview.body.snapshots[0].proposed.metrics.comments, null) // not sent: null, never 0
  assert.equal((await call(`/api/v1/content-ideas/${market}/analytics?platform=tiktok`)).body.platforms[0].snapshot_count, 0)

  // All or nothing: one bad entry refuses the batch, with each problem listed by entry.
  const refused = await call(url, { method: 'POST', body: { snapshots: [...entries, { idea: market, platform: 'ig-reel', captured_at: '2026-12-20T09:00', metrics: { views: 5 } }, { idea: 'IDEA-999', platform: 'tiktok', captured_at: '2026-12-20T09:00' }, { idea: guide, platform: 'tiktok', captured_at: 'yesterday', metrics: { views: -3 } }] } })
  assert.equal(refused.status, 400)
  assert.deepEqual(refused.body.error.details.map((d) => [d.field, d.code]), [['snapshots[4].platform', 'not_posted'], ['snapshots[5].idea', 'not_found'], ['snapshots[6].captured_at', 'invalid_date'], ['snapshots[6].metrics.views', 'invalid_value']])
  // Two entries for the same post at the same moment: refused like a single duplicate.
  const twice = await call(url, { method: 'POST', body: { snapshots: [entries[0], { ...entries[0], metrics: { views: 4300 } }] } })
  assert.deepEqual([twice.status, twice.body.error.code, twice.body.error.details[0].field], [409, 'batch_refused', 'snapshots[1].captured_at'])

  // Commit needs approval and an Idempotency-Key; leave one entry out with exclude.
  const commitBody = { snapshots: entries, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true, exclude: ['3'] }
  assert.equal((await call(url, { method: 'POST', body: { ...commitBody, user_approved: undefined }, headers: { 'Idempotency-Key': 'batch-y' } })).body.error.code, 'approval_required')
  assert.equal((await call(url, { method: 'POST', body: commitBody })).body.error.code, 'idempotency_key_required')
  assert.equal((await call(url, { method: 'POST', body: { ...commitBody, exclude: ['9'] }, headers: { 'Idempotency-Key': 'batch-x' } })).body.error.code, 'invalid_request')
  const done = await call(url, { method: 'POST', body: commitBody, headers: { 'Idempotency-Key': 'batch-1' } })
  assert.equal(done.status, 201)
  conforms(url, 'post', 201, done.body)
  assert.deepEqual(done.body.recorded.map((r) => [r.change_id, r.ref, r.snapshot.platform, r.snapshot.captured_at]), [['0', market, 'tiktok', '2026-12-16T21:15'], ['1', market, 'tiktok', '2026-12-19T14:00'], ['2', guide, 'ig-post', '2026-12-12T09:00']])
  assert.deepEqual(done.body.excluded, ['3'])

  // History kept with the real capture times, latest first; the excluded one isn't there.
  const tiktok = (await call(`/api/v1/content-ideas/${market}/analytics?platform=tiktok`)).body.platforms[0]
  assert.deepEqual(tiktok.snapshots.map((s) => [s.captured_at, s.metrics.views, s.metrics.comments]), [['2026-12-19T14:00', 18250, 61], ['2026-12-16T21:15', 4200, null]])
  assert.equal((await call(`/api/v1/content-ideas/${guide}/analytics?platform=tiktok`)).body.platforms[0].snapshot_count, 0)
  assert.equal((await call(`/api/v1/content-ideas/${guide}/analytics?platform=ig-post`)).body.platforms[0].snapshots[0].notes, 'Entered from an old screenshot')

  // A retry with the same key returns what was recorded and adds nothing.
  const retry = await call(url, { method: 'POST', body: commitBody, headers: { 'Idempotency-Key': 'batch-1' } })
  assert.deepEqual([retry.status, retry.body.replayed, retry.body.recorded.length], [200, true, 3])
  assert.equal((await call(`/api/v1/content-ideas/${market}/analytics?platform=tiktok`)).body.platforms[0].snapshot_count, 2)

  // A read-only credential can read but not record.
  const readOnly = await call(url, { method: 'POST', body: { snapshots: [entries[3]] }, token: tokens.read })
  assert.equal(readOnly.status, 403)
})

test('backlog ranking: move one or several ideas with a preview of the whole new order; posted ideas are not ranked; a stale preview is refused', async () => {
  const { approve, call, site, tokens } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', { ideas: ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((title) => ({ title, platforms: ['tiktok'] })) })
  const [A, B, C, D, E] = created.commit.body.created.map((item) => item.ref)
  const done = await approve('/api/v1/content-ideas', 'POST', { title: 'Already posted', platforms: ['tiktok'], publications: [{ platform: 'tiktok', status: 'posted', published_date: '2026-12-10' }] })
  const P = done.commit.body.created[0].ref
  const ranked = async () => (await call('/api/v1/content-ideas?sort=rank')).body.items.filter((item) => Number.isInteger(item.rank)).map((item) => item.ref) // lists leave empty fields out: posted ideas have no rank
  assert.deepEqual(await ranked(), [A, B, C, D, E])
  assert.equal((await call(`/api/v1/content-ideas/${P}`)).body.rank, null) // posted: not in the backlog ranking

  // Preview: the whole new order, with where each idea was; nothing saved yet.
  const url = '/api/v1/backlog/rank'
  const moves = [{ idea: E, position: 1 }, { idea: A, position: 3 }]
  const preview = await call(url, { method: 'POST', body: { moves } })
  assert.equal(preview.status, 200)
  conforms(url, 'post', 200, preview.body)
  assert.deepEqual(preview.body.order.map((o) => [o.position, o.ref, o.previous_position, o.moved]), [[1, E, 5, true], [2, B, 2, false], [3, A, 1, true], [4, C, 3, false], [5, D, 4, false]])
  assert.deepEqual(preview.body.moves.map((m) => [m.ref, m.from, m.to]), [[E, 5, 1], [A, 1, 3]])
  assert.deepEqual(await ranked(), [A, B, C, D, E])

  // Problems are listed by move: a posted idea (409 when that's the only problem), duplicates, out of range.
  const postedMove = await call(url, { method: 'POST', body: { moves: [{ idea: P, position: 1 }] } })
  assert.deepEqual([postedMove.status, postedMove.body.error.code, postedMove.body.error.details[0].code], [409, 'not_in_backlog', 'not_in_backlog'])
  const bad = await call(url, { method: 'POST', body: { moves: [{ idea: A, position: 1 }, { idea: A, position: 2 }, { idea: B, position: 1 }, { idea: C, position: 6 }, { idea: 'IDEA-999', position: 2 }] } })
  assert.equal(bad.status, 400)
  assert.deepEqual(bad.body.error.details.map((d) => [d.field, d.code]), [['moves[1].idea', 'duplicate'], ['moves[2].position', 'duplicate'], ['moves[3].position', 'invalid_value'], ['moves[4].idea', 'not_found'], ['moves[4].position', 'duplicate']])
  const same = await call(url, { method: 'POST', body: { moves: [{ idea: C, position: 3 }] } })
  assert.deepEqual([same.status, same.body.preview_token, same.body.message], [200, undefined, 'Nothing would change: those ideas are already in those positions.'])

  // Commit needs approval; then the API and the website agree on the new order, with no duplicate ranks.
  const commitBody = { moves, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true }
  assert.equal((await call(url, { method: 'POST', body: { ...commitBody, user_approved: undefined } })).body.error.code, 'approval_required')
  const committed = await call(url, { method: 'POST', body: commitBody, headers: { 'Idempotency-Key': 'rank-1' } })
  assert.equal(committed.status, 200)
  conforms(url, 'post', 200, committed.body)
  assert.deepEqual(await ranked(), [E, B, A, C, D])
  const cards = (await site('/api/planner')).body.cards.filter((c) => c.kind === 'content' && c.phase !== 'posted')
  assert.equal(new Set(cards.map((c) => c.rank)).size, cards.length)
  // Only rank changed on the moved ideas.
  const alpha = (await call(`/api/v1/content-ideas/${A}`)).body
  assert.deepEqual([alpha.concept.title, alpha.publishing.platforms], ['Alpha', ['tiktok']])

  // A retry of the commit that went through says it's already done, and changes nothing.
  const retry = await call(url, { method: 'POST', body: commitBody, headers: { 'Idempotency-Key': 'rank-1' } })
  assert.deepEqual([retry.status, retry.body.replayed, retry.body.unchanged], [200, true, true])
  assert.deepEqual(await ranked(), [E, B, A, C, D])
  // A preview made before someone else reordered is refused at commit: preview again.
  const later = await call(url, { method: 'POST', body: { moves: [{ idea: C, position: 1 }] } })
  const other = await approve(url, 'POST', { moves: [{ idea: D, position: 2 }] }, { idem: null })
  assert.equal(other.commit.status, 200)
  assert.deepEqual(await ranked(), [E, D, B, A, C])
  const stale = await call(url, { method: 'POST', body: { moves: [{ idea: C, position: 1 }], mode: 'commit', preview_token: later.body.preview_token, user_approved: true } })
  assert.deepEqual([stale.status, stale.body.error.code], [409, 'version_conflict'])
  assert.deepEqual(await ranked(), [E, D, B, A, C])

  // A read-only credential can't rerank.
  assert.equal((await call(url, { method: 'POST', body: { moves: [{ idea: D, position: 1 }] }, token: tokens.read })).status, 403)
})

test('per-post additions through the API: publication time, Reel distribution, production hours, scope, new metrics and rates', async () => {
  const { approve, call } = await setup()
  const created = await approve('/api/v1/content-ideas', 'POST', {
    title: 'Trial reel test', platforms: ['ig-reel', 'tiktok'], production_hours: 3.5,
    publications: [{ platform: 'ig-reel', status: 'posted', published_date: '2026-12-15', published_time: '18:30', distribution: 'trial-shared' }],
  })
  assert.equal(created.commit.status, 201)
  const ref = created.commit.body.created[0].ref
  let idea = (await call(`/api/v1/content-ideas/${ref}`)).body
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  assert.equal(idea.production.production_hours, 3.5)
  const reelPub = idea.publishing.publications.find((p) => p.platform === 'ig-reel')
  const tiktokPub = idea.publishing.publications.find((p) => p.platform === 'tiktok')
  assert.deepEqual([reelPub.published_time, reelPub.distribution, 'distribution' in tiktokPub], ['18:30', 'trial-shared', false])

  // Checks: a bad time, distribution on the wrong platform, production hours out of range.
  const bad = await call(`/api/v1/content-ideas/${ref}`, { method: 'PATCH', body: { expected_version: idea.version, production_hours: -1, publications: [{ platform: 'ig-reel', published_time: '7pm' }, { platform: 'tiktok', distribution: 'regular' }] } })
  assert.equal(bad.status, 400)
  assert.deepEqual(bad.body.error.details.map((d) => [d.field, d.code]).sort(), [['production_hours', 'invalid_value'], ['publications[0].published_time', 'invalid_time'], ['publications[1].distribution', 'not_applicable']])

  // A snapshot from before the publication time is refused; one after it gets an hour-level age.
  const base = `/api/v1/content-ideas/${ref}/analytics`
  const early = await call(base, { method: 'POST', body: { platform: 'ig-reel', captured_at: '2026-12-15T17:00', metrics: { views: 10 } } })
  assert.equal(early.body.error.details[0].code, 'before_publication')
  const wrongScope = await call(base, { method: 'POST', body: { platform: 'tiktok', captured_at: '2026-12-16T10:00', scope: 'instagram', metrics: { views: 10 } } })
  assert.equal(wrongScope.status, 409) // TikTok isn't posted here: not allowed at all
  const metrics = { views: 20000, accounts_reached: 12000, likes: 900, comments: 60, shares: 140, saves: 400, retention_3s_percent: 61.5, completion_rate_percent: 18, link_clicks: 37 }
  const first = await approve(base, 'POST', { platform: 'ig-reel', captured_at: '2026-12-16T09:30', scope: 'facebook-instagram', metrics })
  assert.equal(first.commit.status, 201)
  conforms('/api/v1/content-ideas/{id}/analytics', 'post', 201, first.commit.body)
  const snapshot = first.commit.body.snapshot
  assert.deepEqual([snapshot.post_age_hours, snapshot.post_age, snapshot.scope], [15, '15 hours after posting', 'facebook-instagram'])
  assert.deepEqual([snapshot.metrics.retention_3s_percent, snapshot.metrics.completion_rate_percent, snapshot.metrics.link_clicks, snapshot.metrics.skip_rate_percent], [61.5, 18, 37, null])
  assert.deepEqual(snapshot.calculated.engagement_rate_by_reach, { value: 12.5, unit: 'percent', value_percent: 12.5, formula: '(likes + comments + shares + saves) ÷ accounts reached', denominator: 'accounts_reached' })
  assert.deepEqual([snapshot.calculated.utility_actions_per_1000.value, snapshot.calculated.utility_actions_per_1000.unit, snapshot.calculated.utility_actions_per_1000.value_percent], [27, 'per_1000_views', null])

  // Correcting the scope is a change of its own; the platform analytics show the publication time.
  const fix = await approve(`${base}/${snapshot.id}`, 'PATCH', { scope: 'instagram' })
  assert.deepEqual(fix.preview.body.changes.map((c) => [c.field, c.current, c.proposed]), [['scope', 'facebook-instagram', 'instagram']])
  const list = (await call(`${base}?platform=ig-reel`)).body.platforms[0]
  assert.deepEqual([list.published_time, list.snapshots[0].scope], ['18:30', 'instagram'])
})

test('blog articles through the API: drafts, scheduled and published stories with the linked idea, read-only, nothing secret', async () => {
  const github = fakeGithub({
    'old-draft.mdx': story({ title: '"Old draft"', date: '2026-11-01', draft: 'true', needs_verification: 'true' }, '<Todo>fill</Todo> <PhotoSlot /> <PhotoSlot />'),
    'soon.mdx': story({ title: '"Coming soon"', description: '"x"', date: '2026-12-01', publishAt: '"2026-12-30T09:00"', draft: 'true', needs_verification: 'false' }),
    'kyoto.mdx': story({ title: '"Kyoto"', description: '"x"', date: '2026-12-10', draft: 'false' }),
    'bali.mdx': story({ title: '"Bali"', description: '"x"', date: '2026-12-20', draft: 'false' }),
  })
  const { call, approve, site, tokens } = await setup({ github })
  const created = await approve('/api/v1/content-ideas', 'POST', { title: 'Kyoto article', platforms: ['blog'] })
  const id = created.commit.body.created[0].id
  const card = (await site('/api/planner')).body.cards.find((item) => item.id === id)
  assert.equal((await site('/api/planner', { method: 'PUT', body: { save: [{ ...card, article: 'kyoto' }], remove: [] } })).status, 200)

  const all = await call('/api/v1/blog-articles', { token: tokens.read })
  assert.equal(all.status, 200)
  conforms('/api/v1/blog-articles', 'get', 200, all.body)
  assert.equal(all.body.timezone, 'Asia/Singapore')
  assert.deepEqual(all.body.items.map((item) => [item.slug, item.status]), [['old-draft', 'draft'], ['soon', 'scheduled'], ['bali', 'published'], ['kyoto', 'published']])
  const [old, soon, , kyoto] = all.body.items
  assert.deepEqual(old, { slug: 'old-draft', title: 'Old draft', status: 'draft', url: null, date: '2026-11-01', publish_at: null, needs_fact_check: true, ready: false, blocking: ['No description', '1 “To fill” mark left', '2 photo placeholders left'], linked_idea: null })
  assert.equal(soon.publish_at, '2026-12-30T09:00')
  assert.equal(soon.ready, true)
  assert.equal(kyoto.url, 'https://actuallyonmymind.com/stories/kyoto/')
  assert.deepEqual(kyoto.linked_idea, { id, ref: created.commit.body.created[0].ref, title: 'Kyoto article' })
  assert.doesNotMatch(JSON.stringify(all.body), /preview|token/i)

  const scheduled = await call('/api/v1/blog-articles?status=scheduled,draft')
  assert.deepEqual(scheduled.body.items.map((item) => item.slug), ['old-draft', 'soon'])
  const wrong = await call('/api/v1/blog-articles?status=live&sort=date')
  assert.equal(wrong.status, 400)
  assert.deepEqual(wrong.body.error.details.map((d) => `${d.field}:${d.code}`), ['sort:unknown_parameter', 'status:invalid_value'])
  assert.equal((await call('/api/v1/blog-articles', { token: null })).status, 401)
  assert.equal((await call('/api/v1/blog-articles', { method: 'POST', body: {} })).status, 405)
  assert.equal(github.commits.length, 0)
})

test('blog articles: a clear 503 when the site repo isn’t connected', async () => {
  const { call } = await setup()
  const response = await call('/api/v1/blog-articles')
  assert.equal(response.status, 503)
  assert.equal(response.body.error.code, 'not_set_up')
})

test('accounts through the API: add, link existing publications with approval, pick per publication, rename and archive keep links', async () => {
  const { call, approve, site, tokens } = await setup()
  // Existing ideas from before accounts: one posted Reel, one TikTok.
  const before = await approve('/api/v1/content-ideas', 'POST', { ideas: [
    { title: 'Kyoto reel', platforms: ['ig-reel', 'tiktok'], publications: [{ platform: 'ig-reel', status: 'posted', published_date: '2026-12-01' }] },
    { title: 'Bali post', platforms: ['ig-post'] },
  ] })
  const [kyoto, bali] = before.commit.body.created

  // The first Instagram account, taking over the existing Instagram publications: the preview lists each one.
  const body = { platform: 'instagram', handle: '@Mercedes.Schmitt', display_name: 'Mercedes', link_existing_publications: true }
  const preview = await call('/api/v1/accounts', { method: 'POST', body: { ...body, mode: 'preview' } })
  assert.equal(preview.status, 200)
  conforms('/api/v1/accounts', 'post', 200, preview.body)
  assert.equal(preview.body.first_for_platform, true)
  assert.deepEqual(preview.body.links.map((link) => [link.ref, link.platform]), [[kyoto.ref, 'ig-reel'], [bali.ref, 'ig-post']])
  assert.equal((await call('/api/v1/accounts')).body.items.length, 0) // a preview changes nothing
  const idem = crypto.randomUUID()
  const commit = await call('/api/v1/accounts', { method: 'POST', headers: { 'Idempotency-Key': idem }, body: { ...body, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true, exclude: [preview.body.links[1].change_id] } })
  assert.equal(commit.status, 201)
  conforms('/api/v1/accounts', 'post', 201, commit.body)
  assert.deepEqual(commit.body.linked_ideas.map((item) => item.ref), [kyoto.ref])
  assert.deepEqual(commit.body.excluded, [preview.body.links[1].change_id])
  const igId = commit.body.account.id
  // A retry returns the first result; it doesn't add the account twice.
  const retry = await call('/api/v1/accounts', { method: 'POST', headers: { 'Idempotency-Key': idem }, body: { ...body, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true, exclude: [preview.body.links[1].change_id] } })
  assert.equal(retry.status, 200)
  assert.equal(retry.body.replayed, true)
  assert.equal(retry.body.account.id, igId)

  let idea = (await call(`/api/v1/content-ideas/${kyoto.ref}`)).body
  conforms('/api/v1/content-ideas/{id}', 'get', 200, idea)
  const pubs = Object.fromEntries(idea.publishing.publications.map((item) => [item.platform, item]))
  assert.deepEqual([pubs['ig-reel'].account_id, pubs['ig-reel'].account_handle, pubs['ig-reel'].published_date], [igId, 'Mercedes.Schmitt', '2026-12-01']) // date unchanged
  assert.equal(pubs.tiktok.account_id, null)
  assert.equal((await call(`/api/v1/content-ideas/${bali.ref}`)).body.publishing.publications[0].account_id, null) // excluded: not linked

  // Duplicates (ignoring case and the @) are refused; the same handle on another platform is fine.
  const dup = await call('/api/v1/accounts', { method: 'POST', body: { platform: 'instagram', handle: 'mercedes.schmitt', mode: 'preview' } })
  assert.equal(dup.status, 409)
  assert.equal(dup.body.error.code, 'duplicate_account')
  const tiktok = await approve('/api/v1/accounts', 'POST', { platform: 'tiktok', handle: 'mercedes.schmitt' })
  assert.equal(tiktok.commit.status, 201)
  const ttId = tiktok.commit.body.account.id
  // A second Instagram account: link_existing_publications is only for the first.
  const notFirst = await call('/api/v1/accounts', { method: 'POST', body: { platform: 'instagram', handle: 'actuallyonmymind', link_existing_publications: true, mode: 'preview' } })
  assert.equal(notFirst.status, 400)
  assert.equal(notFirst.body.error.details[0].code, 'not_first_account')
  const ig2 = await approve('/api/v1/accounts', 'POST', { platform: 'instagram', handle: 'actuallyonmymind' })
  const ig2Id = ig2.commit.body.account.id

  // New ideas: one TikTok account, linked on its own; two Instagram accounts, so none is picked (with a warning).
  const fresh = await approve('/api/v1/content-ideas', 'POST', { title: 'Hanoi', platforms: ['tiktok', 'ig-reel'] })
  assert.deepEqual(fresh.preview.body.ideas[0].accounts, [{ platform: 'tiktok', account_id: ttId, account_handle: 'mercedes.schmitt' }])
  assert.deepEqual(fresh.preview.body.warnings.map((w) => w.code), ['account_needed'])
  const hanoi = (await call(`/api/v1/content-ideas/${fresh.commit.body.created[0].ref}`)).body
  assert.deepEqual(hanoi.publishing.publications.map((item) => [item.platform, item.account_id]), [['tiktok', ttId], ['ig-reel', null]])

  // Picking an account per publication: the right platform only.
  const wrong = await call(`/api/v1/content-ideas/${hanoi.ref}`, { method: 'PATCH', body: { expected_version: hanoi.version, publications: [{ platform: 'ig-reel', account_id: ttId }], mode: 'preview' } })
  assert.equal(wrong.status, 400)
  assert.equal(wrong.body.error.details[0].code, 'wrong_platform')
  const blog = await call(`/api/v1/content-ideas/${hanoi.ref}`, { method: 'PATCH', body: { expected_version: hanoi.version, platforms: ['tiktok', 'ig-reel', 'blog'], publications: [{ platform: 'blog', account_id: igId }], mode: 'preview' } })
  assert.equal(blog.body.error.details[0].code, 'not_applicable')
  const picked = await approve(`/api/v1/content-ideas/${hanoi.ref}`, 'PATCH', { expected_version: hanoi.version, publications: [{ platform: 'ig-reel', account_id: ig2Id }] })
  assert.equal(picked.commit.status, 200)
  assert.deepEqual(picked.preview.body.changes.map((change) => [change.change_id, change.proposed.account_id]), [['publications.ig-reel', ig2Id]])

  // Filtering ideas by account.
  const byAccount = await call(`/api/v1/content-ideas?account_id=${igId}&fields=title`)
  assert.deepEqual(byAccount.body.items.map((item) => item.title), ['Kyoto reel'])

  // Renaming keeps the links; the new handle shows everywhere.
  let ig = (await call(`/api/v1/accounts/${igId}`)).body
  conforms('/api/v1/accounts/{id}', 'get', 200, ig)
  assert.deepEqual(ig.publications.map((item) => [item.ref, item.platform]), [[kyoto.ref, 'ig-reel']])
  const renamed = await approve(`/api/v1/accounts/${igId}`, 'PATCH', { expected_version: ig.version, handle: 'mercedes.travels' })
  conforms('/api/v1/accounts/{id}', 'patch', 200, renamed.preview.body)
  conforms('/api/v1/accounts/{id}', 'patch', 200, renamed.commit.body)
  assert.equal(renamed.commit.status, 200)
  idea = (await call(`/api/v1/content-ideas/${kyoto.ref}`)).body
  assert.deepEqual(idea.publishing.publications.filter((item) => item.platform === 'ig-reel').map((item) => [item.account_id, item.account_handle]), [[igId, 'mercedes.travels']])
  // Renaming to a handle another Instagram account has is refused; the platform can't change.
  ig = (await call(`/api/v1/accounts/${igId}`)).body
  assert.equal((await call(`/api/v1/accounts/${igId}`, { method: 'PATCH', body: { expected_version: ig.version, handle: 'ActuallyOnMyMind', mode: 'preview' } })).body.error.code, 'duplicate_account')
  assert.equal((await call(`/api/v1/accounts/${igId}`, { method: 'PATCH', body: { expected_version: ig.version, platform: 'youtube', mode: 'preview' } })).body.error.details[0].code, 'not_changeable')

  // Archiving keeps the history, but it can't be picked for a publication any more (one already linked stays).
  const archived = await approve(`/api/v1/accounts/${igId}`, 'PATCH', { expected_version: ig.version, archived: true })
  assert.equal(archived.commit.status, 200)
  ig = (await call(`/api/v1/accounts/${igId}`)).body
  assert.deepEqual([ig.status, ig.linked_publications], ['archived', 1])
  assert.deepEqual((await call('/api/v1/accounts?status=archived')).body.items.map((item) => item.id), [igId])
  conforms('/api/v1/accounts', 'get', 200, (await call('/api/v1/accounts')).body)
  const baliNow = (await call(`/api/v1/content-ideas/${bali.ref}`)).body
  const pickArchived = await call(`/api/v1/content-ideas/${bali.ref}`, { method: 'PATCH', body: { expected_version: baliNow.version, publications: [{ platform: 'ig-post', account_id: igId }], mode: 'preview' } })
  assert.equal(pickArchived.body.error.details[0].code, 'account_archived')
  idea = (await call(`/api/v1/content-ideas/${kyoto.ref}`)).body
  const keep = await approve(`/api/v1/content-ideas/${kyoto.ref}`, 'PATCH', { expected_version: idea.version, priority: 'high' })
  assert.equal(keep.commit.status, 200)
  assert.equal((await call(`/api/v1/content-ideas/${kyoto.ref}`)).body.publishing.publications.find((item) => item.platform === 'ig-reel').account_id, igId)

  // A read-only token can look but not add; nothing commits without approval.
  assert.equal((await call('/api/v1/accounts', { token: tokens.read })).status, 200)
  assert.equal((await call('/api/v1/accounts', { method: 'POST', token: tokens.read, body: { platform: 'youtube', handle: 'x', mode: 'preview' } })).status, 403)
  const sneaky = await call('/api/v1/accounts', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: { platform: 'youtube', handle: 'x', mode: 'commit', user_approved: true } })
  assert.equal(sneaky.status, 400)
  assert.equal((await call('/api/v1/accounts?platform=youtube')).body.items.length, 0)

  // The website sees the same accounts and links.
  const cards = (await site('/api/planner')).body.cards
  assert.deepEqual(cards.filter((card) => card.kind === 'account').map((card) => card.handle).sort(), ['actuallyonmymind', 'mercedes.schmitt', 'mercedes.travels'])
})

test('accounts on the website: duplicate handles and platform changes are refused by the save check', async () => {
  const { site } = await setup()
  const ig = { id: 'acc-1', kind: 'account', title: 'me', platform: 'instagram', handle: 'me', archived: false }
  assert.equal((await site('/api/planner', { method: 'PUT', body: { save: [ig], remove: [] } })).status, 200)
  const dup = await site('/api/planner', { method: 'PUT', body: { save: [{ ...ig, id: 'acc-2', handle: 'ME', title: 'ME' }], remove: [] } })
  assert.equal(dup.status, 409)
  assert.match(dup.body.error, /already set up on Instagram/)
  const stored = (await site('/api/planner')).body.cards.find((card) => card.id === 'acc-1')
  const moved = await site('/api/planner', { method: 'PUT', body: { save: [{ ...stored, platform: 'tiktok' }], remove: [] } })
  assert.equal(moved.status, 409)
  assert.match(moved.body.error, /platform can’t be changed/)
  assert.equal((await site('/api/planner', { method: 'PUT', body: { save: [{ ...ig, id: 'acc-3', platform: 'tiktok' }], remove: [] } })).status, 200)
})

test('account snapshots through the API: record with approval, platform metrics only, history kept, correct without duplicating, filter by date', async () => {
  const { call, approve, site, tick, tokens } = await setup()
  const ig = (await approve('/api/v1/accounts', 'POST', { platform: 'instagram', handle: 'me' })).commit.body.account.id
  const yt = (await approve('/api/v1/accounts', 'POST', { platform: 'youtube', handle: 'me' })).commit.body.account.id
  const base = `/api/v1/accounts/${ig}/snapshots`

  let read = await call(base)
  conforms('/api/v1/accounts/{id}/snapshots', 'get', 200, read.body)
  assert.equal(read.body.snapshots.length, 0)
  assert.ok(read.body.available_metrics.some((m) => m.name === 'followers' && m.point_in_time))

  // A follower total on its own (no period), then a weekly snapshot.
  const first = await approve(base, 'POST', { captured_at: '2026-12-13T09:00', metrics: { followers: 1000 } })
  assert.equal(first.commit.status, 201)
  conforms('/api/v1/accounts/{id}/snapshots', 'post', 200, first.preview.body)
  conforms('/api/v1/accounts/{id}/snapshots', 'post', 201, first.commit.body)
  const week = { captured_at: '2026-12-20T09:30', period_start: '2026-12-14', period_end: '2026-12-20', source: 'screenshot', metrics: { followers: 1080, followers_gained: 95, followers_lost: 15, views: 20400, accounts_reached: 9100, profile_visits: null } }
  const idem = crypto.randomUUID()
  const preview = await call(base, { method: 'POST', body: { ...week, mode: 'preview' } })
  assert.deepEqual([preview.body.proposed.period_days, preview.body.proposed.metrics.external_link_clicks, preview.body.proposed.metrics.profile_visits], [7, null, null]) // blank, never 0
  const commit = await call(base, { method: 'POST', headers: { 'Idempotency-Key': idem }, body: { ...week, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true } })
  assert.equal(commit.status, 201)
  const retry = await call(base, { method: 'POST', headers: { 'Idempotency-Key': idem }, body: { ...week, mode: 'commit', preview_token: preview.body.preview_token, user_approved: true } })
  assert.deepEqual([retry.status, retry.body.replayed, retry.body.snapshot.id], [200, true, commit.body.snapshot.id])

  // Refused: a metric Instagram doesn't have, a period number without a period, the future, the same moment twice.
  const badMetric = await call(`/api/v1/accounts/${yt}/snapshots`, { method: 'POST', body: { captured_at: '2026-12-20T09:00', period_start: '2026-12-14', period_end: '2026-12-20', metrics: { profile_visits: 3 }, mode: 'preview' } })
  assert.equal(badMetric.body.error.details[0].code, 'not_available')
  const noPeriod = await call(base, { method: 'POST', body: { captured_at: '2026-12-19T09:00', metrics: { views: 5 }, mode: 'preview' } })
  assert.equal(noPeriod.body.error.details[0].code, 'period_required')
  const future = await call(base, { method: 'POST', body: { captured_at: '2027-01-05T09:00', metrics: { followers: 5 }, mode: 'preview' } })
  assert.equal(future.body.error.details[0].code, 'future_date')
  const twice = await call(base, { method: 'POST', body: { captured_at: '2026-12-20T09:30', metrics: { followers: 1 }, mode: 'preview' } })
  assert.deepEqual([twice.status, twice.body.error.code], [409, 'duplicate_snapshot'])
  // Nothing is recorded without approval.
  const sneaky = await call(base, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: { captured_at: '2026-12-18T09:00', metrics: { followers: 1 }, mode: 'commit', user_approved: true } })
  assert.equal(sneaky.status, 400)
  assert.equal((await call(base, { method: 'POST', token: tokens.read, body: { captured_at: '2026-12-18T09:00', metrics: { followers: 1 }, mode: 'preview' } })).status, 403)

  read = await call(base)
  assert.deepEqual(read.body.snapshots.map((s) => s.captured_at), ['2026-12-20T09:30', '2026-12-13T09:00']) // latest first, both kept
  assert.equal((await call(`/api/v1/accounts/${ig}`)).body.snapshot_count, 2)

  // A correction changes the same snapshot (no duplicate); null clears a metric.
  const id = commit.body.snapshot.id
  tick(60_000)
  const fix = await approve(`${base}/${id}`, 'PATCH', { metrics: { views: 21400, accounts_reached: null } })
  conforms('/api/v1/accounts/{id}/snapshots/{snapshot_id}', 'patch', 200, fix.preview.body)
  conforms('/api/v1/accounts/{id}/snapshots/{snapshot_id}', 'patch', 200, fix.commit.body)
  assert.deepEqual(fix.preview.body.changes.map((c) => c.field), ['metrics.views', 'metrics.accounts_reached'])
  read = await call(base)
  assert.equal(read.body.snapshots.length, 2)
  assert.deepEqual([read.body.snapshots[0].id, read.body.snapshots[0].metrics.views, read.body.snapshots[0].metrics.accounts_reached, read.body.snapshots[0].metrics.followers], [id, 21400, null, 1080])

  // Separate histories per account; date filters.
  assert.equal((await call(`/api/v1/accounts/${yt}/snapshots`)).body.snapshots.length, 0)
  assert.deepEqual((await call(`${base}?captured_from=2026-12-14`)).body.snapshots.map((s) => s.id), [id])
  assert.equal((await call(`${base}?captured_from=soon`)).status, 400)

  // Audience and content cards: the platform's own set, checked like the website.
  assert.ok(read.body.available_breakdowns.some((card) => card.name === 'active_times' && card.kind === 'times'))
  const igTotals = await call(base, { method: 'POST', body: { captured_at: '2026-12-20T12:00', period_start: '2026-12-14', period_end: '2026-12-20', metrics: { likes: 40 }, mode: 'preview' } })
  assert.equal(igTotals.body.error.details[0].code, 'not_available') // Instagram interactions go by content type
  const cards = await approve(base, 'POST', { captured_at: '2026-12-20T12:00', period_start: '2026-12-14', period_end: '2026-12-20', metrics: { followers: 1100 }, breakdowns: {
    gender: { women: 62, men: 37 }, top_countries: [{ name: 'Singapore', percent: 24 }, { name: 'Spain', percent: 11 }], views_by_content_type: { reels: { followers: 1200, non_followers: 8400 }, stories: { followers: 900 } },
    active_times: { utc_offset: '+08:00', peaks: [{ days: ['wed', 'tue'], from: 3, to: 6 }], levels: { sun: [80, 81, 82, 77, 50, 22, 23, 64] } }, interactions_by_content_type: { reels: { likes: 1200, reposts: 12 }, stories: { replies: 9 } },
  } })
  assert.equal(cards.commit.status, 201)
  conforms('/api/v1/accounts/{id}/snapshots', 'post', 201, cards.commit.body)
  const out = cards.commit.body.snapshot
  assert.deepEqual([out.metrics.followers, out.breakdowns.gender, out.breakdowns.active_times, out.breakdowns.top_cities, out.breakdowns.interactions_by_content_type],
    [1100, { women: 62, men: 37 }, { utc_offset: '+08:00', peaks: [{ days: ['tue', 'wed'], from: 3, to: 6 }], levels: { sun: [80, 81, 82, 77, 50, 22, 23, 64] } }, null, { reels: { likes: 1200, reposts: 12 }, stories: { replies: 9 } }])
  assert.ok(!('likes' in out.metrics)) // not offered for Instagram
  assert.deepEqual(out.breakdowns.views_by_content_type, { reels: { followers: 1200, non_followers: 8400 }, stories: { followers: 900 } })
  const tooMuch = await call(base, { method: 'POST', body: { captured_at: '2026-12-19T12:00', breakdowns: { gender: { women: 70, men: 40 } }, mode: 'preview' } })
  assert.equal(tooMuch.body.error.details[0].field, 'breakdowns.gender')
  const notOnYoutube = await call(`/api/v1/accounts/${yt}/snapshots`, { method: 'POST', body: { captured_at: '2026-12-19T12:00', breakdowns: { interactions_by_content_type: { reels: 50 } }, mode: 'preview' } })
  assert.equal(notOnYoutube.body.error.details[0].code, 'not_available')

  // The website sees the same snapshots on the account.
  const card = (await site('/api/planner')).body.cards.find((item) => item.id === ig)
  assert.deepEqual(card.snapshots.map((s) => s.metrics.followers ?? null), [1000, 1080, 1100])
})

test('TikTok snapshots through the API: its own numbers and cards, net followers below zero, rewards in dollars, quarter-hour peaks', async () => {
  const { call, approve } = await setup()
  const tt = (await approve('/api/v1/accounts', 'POST', { platform: 'tiktok', handle: 'me' })).commit.body.account.id
  const base = `/api/v1/accounts/${tt}/snapshots`
  const read = (await call(base)).body
  assert.deepEqual(read.available_metrics.map((m) => m.name), ['followers', 'net_followers', 'views', 'accounts_reached', 'new_viewers', 'profile_visits', 'likes', 'comments', 'shares', 'estimated_rewards_usd'])
  assert.deepEqual(read.available_metrics.filter((m) => ['net_followers', 'estimated_rewards_usd'].includes(m.name)).map((m) => m.unit), ['signed_count', 'usd'])
  assert.ok(read.available_breakdowns.some((b) => b.name === 'viewer_active_times' && b.kind === 'clock'))
  const body = {
    captured_at: '2026-12-20T09:00', period_start: '2026-12-14', period_end: '2026-12-20',
    metrics: { followers: 3120, net_followers: -3, views: 48200, estimated_rewards_usd: 12.4 },
    breakdowns: { traffic_sources: { for_you: 82, search: 9.5 }, search_queries: [{ name: 'akihabara japan', percent: 6.3 }], viewer_age: { '55+': 4 }, viewer_active_times: { utc_offset: '+08:00', peaks: [{ from: '20:15', to: '21:00' }] } },
  }
  const done = await approve(base, 'POST', body)
  assert.equal(done.commit.status, 201)
  conforms('/api/v1/accounts/{id}/snapshots', 'post', 201, done.commit.body)
  const out = done.commit.body.snapshot
  assert.deepEqual([out.metrics.net_followers, out.metrics.estimated_rewards_usd, out.breakdowns.viewer_active_times], [-3, 12.4, { utc_offset: '+08:00', peaks: [{ from: '20:15', to: '21:00' }], levels: null }])
  assert.ok(!('reposts' in out.metrics) && !('gender' in out.breakdowns), 'not part of TikTok’s view')
  const old = await call(base, { method: 'POST', body: { captured_at: '2026-12-19T09:00', metrics: { reposts: 4 }, mode: 'preview' } })
  assert.equal(old.body.error.details[0].code, 'not_available')
  const offQuarter = await call(base, { method: 'POST', body: { captured_at: '2026-12-19T09:00', breakdowns: { viewer_active_times: { peaks: [{ from: '20:10', to: '21:00' }] } }, mode: 'preview' } })
  assert.equal(offQuarter.body.error.details[0].field, 'breakdowns.viewer_active_times')
})
