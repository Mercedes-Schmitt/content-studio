import test from 'node:test'
import assert from 'node:assert/strict'
import { checkAdmin, clearAuthCache, supabaseConfig } from './auth.mjs'

const config = { url: 'https://example.supabase.co', anon: 'anon-key' }
const req = (token) => new Request('https://studio.test/api/me', { headers: token ? { authorization: `Bearer ${token}` } : {} })
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

// A pretend Supabase: one signed-in user, who is or isn't in studio_admins.
function fake({ user = { id: 'u1', email: 'me@example.com' }, admins = [{ user_id: 'u1' }], tokenOk = true } = {}) {
  const calls = []
  const fetchImpl = async (url, { headers }) => {
    calls.push({ url, headers })
    if (url.endsWith('/auth/v1/user')) return tokenOk ? reply(200, user) : reply(401, {})
    if (url.includes('/rest/v1/studio_admins')) return reply(200, admins)
    throw new Error(`unexpected ${url}`)
  }
  return { fetchImpl, calls }
}

test.beforeEach(() => clearAuthCache())

test('reads the Supabase address and key from either name', () => {
  assert.deepEqual(supabaseConfig({ SUPABASE_URL: 'https://a.supabase.co/', SUPABASE_ANON_KEY: 'k' }), { url: 'https://a.supabase.co', anon: 'k' })
  assert.deepEqual(supabaseConfig({ VITE_SUPABASE_URL: 'https://b.supabase.co', VITE_SUPABASE_ANON_KEY: 'k2' }), { url: 'https://b.supabase.co', anon: 'k2' })
  assert.deepEqual(supabaseConfig({}), { url: '', anon: '' })
})

test('no token means 401, and nothing is asked of Supabase', async () => {
  const { fetchImpl, calls } = fake()
  const result = await checkAdmin(req(''), { config, fetchImpl })
  assert.equal(result.status, 401)
  assert.equal(calls.length, 0)
})

test('an admin gets in, and the token is checked with Supabase using the public key', async () => {
  const { fetchImpl, calls } = fake()
  const result = await checkAdmin(req('good'), { config, fetchImpl })
  assert.deepEqual(result, { ok: true, id: 'u1', email: 'me@example.com', token: 'good' })
  assert.equal(calls[0].headers.apikey, 'anon-key')
  assert.equal(calls[0].headers.Authorization, 'Bearer good')
  assert.match(calls[1].url, /user_id=eq\.u1/)
})

test('a signed-in Quest user who is not an admin gets 403', async () => {
  const { fetchImpl } = fake({ admins: [] })
  assert.equal((await checkAdmin(req('t'), { config, fetchImpl })).status, 403)
})

test('an expired or forged token gets 401, and never reaches the admin lookup', async () => {
  const { fetchImpl, calls } = fake({ tokenOk: false })
  assert.equal((await checkAdmin(req('bad'), { config, fetchImpl })).status, 401)
  assert.equal(calls.length, 1)
})

test('a response that returns several rows is not trusted', async () => {
  const { fetchImpl } = fake({ admins: [{ user_id: 'u1' }, { user_id: 'u2' }] })
  assert.equal((await checkAdmin(req('t'), { config, fetchImpl })).status, 403)
})

test('a good answer is reused for a minute, then checked again', async () => {
  const { fetchImpl, calls } = fake()
  let time = 1_000
  const options = { config, fetchImpl, now: () => time }
  await checkAdmin(req('t'), options)
  await checkAdmin(req('t'), options)
  assert.equal(calls.length, 2)
  time += 61_000
  await checkAdmin(req('t'), options)
  assert.equal(calls.length, 4)
})

test('a denial is never cached, so removing an admin takes effect at once', async () => {
  const state = fake({ admins: [] })
  await checkAdmin(req('t'), { config, fetchImpl: state.fetchImpl })
  const later = fake()
  assert.equal((await checkAdmin(req('t'), { config, fetchImpl: later.fetchImpl })).ok, true)
})

test('without a Supabase address the studio stays locked', async () => {
  const result = await checkAdmin(req('t'), { config: { url: '', anon: '' }, fetchImpl: fake().fetchImpl })
  assert.equal(result.status, 503)
})

test('if Supabase can’t be reached, the answer is “not allowed”, not “allowed”', async () => {
  const result = await checkAdmin(req('t'), { config, fetchImpl: async () => { throw new Error('offline') } })
  assert.equal(result.ok, false)
  assert.equal(result.status, 503)
})
