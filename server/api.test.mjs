import test from 'node:test'
import assert from 'node:assert/strict'
import { handle, loadPlanner } from './router.mjs'
import { CardConflict, TooManyDeletes, applyChanges } from './cardStore.mjs'
import { cleanCards } from './planner.mjs'
import { clearSeoCache } from './seo.mjs'

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon', STUDIO_NAME: 'Mercedes' }
const allow = async () => ({ ok: true, email: 'me@example.com', token: 'tok' })

// In-memory stand-ins for the database tables.
function fakeStore(initial = []) {
  const state = { cards: initial }
  return {
    state,
    read: async () => state.cards,
    write: async (cards) => { state.cards = cleanCards(cards); return state.cards },
    apply: async (changes) => { state.cards = applyChanges(state.cards, { save: changes.save, remove: changes.remove.map((item) => item.id ?? item) }); return state.cards },
  }
}
function fakeKv() {
  const data = new Map()
  return { data, get: async (key) => data.get(key) ?? null, set: async (key, value) => { data.set(key, structuredClone(value)) } }
}

function call(path, { method = 'GET', body, headers = {}, env = ENV, ...deps } = {}) {
  const request = new Request(`https://studio.test${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return handle(request, env, { auth: allow, store: fakeStore(), kv: fakeKv(), ...deps })
}
const json = async (promise) => { const response = await promise; return { status: response.status, body: await response.json() } }

test('serves the public config, and nothing else, without signing in', async () => {
  const none = async () => ({ ok: false, status: 401, error: 'Sign in to use the studio.' })
  const config = await json(call('/api/config', { auth: none }))
  assert.equal(config.status, 200)
  assert.deepEqual(config.body, { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon' })
  for (const path of ['/api/me', '/api/planner', '/api/share', '/api/publish-log']) assert.equal((await json(call(path, { auth: none }))).status, 401, path)
  assert.equal((await json(call('/api/planner', { method: 'PUT', body: { cards: [] }, auth: none }))).status, 401)
})

test('a signed-in account that is not an admin is turned away (403)', async () => {
  const notAdmin = async () => ({ ok: false, status: 403, error: 'This account does not have access to the studio.' })
  assert.equal((await json(call('/api/planner', { auth: notAdmin }))).status, 403)
  assert.equal((await json(call('/api/planner', { method: 'PUT', body: { cards: [] }, auth: notAdmin }))).status, 403)
})

test('greets by the studio name and shows the admin’s email', async () => {
  const { status, body } = await json(call('/api/me'))
  assert.equal(status, 200)
  assert.deepEqual(body, { name: 'Mercedes', email: 'me@example.com', timezone: 'Asia/Singapore' })
  // The dashboard works out "today" in the studio's timezone, which comes from here.
  assert.equal((await json(call('/api/me', { env: { ...ENV, STUDIO_TIMEZONE: 'America/New_York' } }))).body.timezone, 'America/New_York')
})

test('leaves non-API paths alone and 404s unknown API paths', async () => {
  assert.equal(await call('/files'), null)
  assert.equal((await json(call('/api/nope'))).status, 404)
})

test('saved cards come back, and a save is checked and cleaned', async () => {
  const store = fakeStore()
  const kv = fakeKv()
  const empty = await json(call('/api/planner', { store, kv }))
  assert.deepEqual(empty.body, { cards: [], seo: null })
  const saved = await json(call('/api/planner', { method: 'PUT', body: { save: [{ id: 'a1', title: 'Penang reel', priority: 'high', evil: 'x' }, { id: 'no-title' }], remove: [] }, store, kv }))
  assert.equal(saved.status, 200)
  assert.equal(store.state.cards.length, 1)
})

test('a save that would delete most of the planner gets 409', async () => {
  const store = { read: async () => [], apply: async () => { throw new TooManyDeletes('refused') } }
  const result = await json(call('/api/planner', { method: 'PUT', body: { save: [], remove: [] }, store }))
  assert.equal(result.status, 409)
  assert.equal(result.body.error, 'refused')
})

test('a save of a card that changed elsewhere gets 409 with the card named', async () => {
  const store = { read: async () => [], apply: async () => { throw new CardConflict(['a1']) } }
  const result = await json(call('/api/planner', { method: 'PUT', body: { save: [{ id: 'a1', title: 'x', version: 1 }], remove: [] }, store }))
  assert.equal(result.status, 409)
  assert.equal(result.body.conflict, true)
  assert.deepEqual(result.body.ids, ['a1'])
})

test('a page from before the change (sending the whole list) is asked to reload instead of saving', async () => {
  const store = fakeStore([{ id: 'keep', kind: 'content', title: 'Made in ChatGPT' }])
  const result = await json(call('/api/planner', { method: 'PUT', body: { cards: [] }, store }))
  assert.equal(result.status, 409)
  assert.equal(result.body.reload, true)
  assert.equal(store.state.cards.length, 1)
})

test('rejects saves from another website', async () => {
  const result = await json(call('/api/planner', { method: 'PUT', body: { save: [], remove: [] }, headers: { Origin: 'https://evil.example' } }))
  assert.equal(result.status, 403)
  const same = await json(call('/api/planner', { method: 'PUT', body: { save: [], remove: [] }, headers: { Origin: 'https://studio.test' } }))
  assert.equal(same.status, 200)
})

test('a broken save body is a 400, not a crash', async () => {
  const request = new Request('https://studio.test/api/planner', { method: 'PUT', body: '{not json' })
  const response = await handle(request, ENV, { auth: allow, store: fakeStore(), kv: fakeKv() })
  assert.equal(response.status, 400)
})

test('the publish log comes back as the page expects it', async () => {
  const { status, body } = await json(call('/api/publish-log', { publishLog: async () => ({ entries: [{ id: '1' }], setup: true }) }))
  assert.equal(status, 200)
  assert.equal(body.entries.length, 1)
})

test('Share shows this week’s picks, and marks one done without a duplicate thread', async () => {
  const kv = fakeKv()
  const stories = [{ slug: 'nikko-3-nights', title: 'Nikko', draft: false, points: [{ q: 'Q?', a: 'A.' }] }]
  const now = new Date(2026, 11, 8)
  const first = await json(call('/api/share', { kv, stories, now }))
  assert.equal(first.body.picks.length, 1)
  const pick = first.body.picks[0].id
  const thread = 'https://www.reddit.com/r/JapanTravel/comments/1abc2d/nikko/'
  const marked = await json(call('/api/share', { method: 'POST', body: { pick, thread, slug: 'nikko-3-nights' }, kv, stories, now }))
  assert.equal(marked.status, 200)
  assert.ok(marked.body.picks[0].done)
  const again = await json(call('/api/share', { method: 'POST', body: { thread }, kv, stories, now }))
  assert.equal(again.status, 409)
  const undone = await json(call('/api/share', { method: 'DELETE', body: { pick }, kv, stories, now }))
  assert.equal(undone.body.picks[0].done, '')
})

// ---- SEO report sync -------------------------------------------------------------------------------------------

const REPORT = JSON.stringify({ as_of: '2026-12-14', todos: [{ task: 'Add alt text', site: 'a.com', impact: 'High', effort: 'Easy' }] })
const github = (files) => async (url) => {
  const match = url.match(/contents\/([^?]+)\?ref=(.+)$/)
  const text = files[`${decodeURIComponent(match[2])}:${match[1]}`]
  return text == null ? { ok: false, status: 404, text: async () => '' } : { ok: true, status: 200, text: async () => text }
}
const seoEnv = { ...ENV, GITHUB_TOKEN: 't', SEO_REPO: 'o/r', SEO_BRANCHES: 'seo-reports' }

test('a new SEO report is merged into the planner once, and again only when it changes', async () => {
  clearSeoCache()
  const store = fakeStore([{ id: 'c1', kind: 'content', title: 'Idea' }])
  const kv = fakeKv()
  const fetchImpl = github({ 'seo-reports:report.json': REPORT })
  const first = await loadPlanner({ store, kv, env: seoEnv, fetchImpl })
  assert.equal(first.seo.asOf, '2026-12-14')
  assert.equal(first.cards.filter((c) => c.kind === 'seo').length, 1)
  assert.equal(first.cards.find((c) => c.kind === 'content').title, 'Idea')

  // You tick it off; loading again with the same report must not undo that or write again.
  store.state.cards = store.state.cards.map((c) => (c.kind === 'seo' ? { ...c, done: true, doneBy: 'me' } : c))
  let writes = 0
  const counting = { ...store, write: async (cards) => { writes += 1; return store.write(cards) } }
  clearSeoCache()
  const second = await loadPlanner({ store: counting, kv, env: seoEnv, fetchImpl })
  assert.equal(writes, 0)
  assert.equal(second.cards.find((c) => c.kind === 'seo').done, true)

  clearSeoCache()
  const changed = github({ 'seo-reports:report.json': REPORT.replace('Add alt text', 'Add alt text and titles') })
  const third = await loadPlanner({ store: counting, kv, env: seoEnv, fetchImpl: changed })
  assert.equal(writes, 1)
  assert.ok(third.cards.some((c) => c.title === 'Add alt text and titles'))
})

test('with no GitHub token the planner still loads, and remembers the last report date', async () => {
  clearSeoCache()
  const kv = fakeKv()
  await kv.set('seo-sync', { signature: 'x', asOf: '2026-12-10' })
  const result = await loadPlanner({ store: fakeStore([{ id: 'c1', kind: 'content', title: 'Idea' }]), kv, env: ENV, fetchImpl: github({}) })
  assert.deepEqual(result.seo, { asOf: '2026-12-10' })
  assert.equal(result.cards.length, 1)
})
