import test from 'node:test'
import assert from 'node:assert/strict'
import { TooManyDeletes, supabaseStore } from './cardStore.mjs'

// A pretend studio_cards table behind Supabase's REST interface.
function fakeSupabase() {
  const rows = new Map()
  const calls = []
  const fetchImpl = async (url, { method = 'GET', headers, body } = {}) => {
    calls.push({ url, method, headers })
    const reply = (status, json) => ({ ok: status < 300, status, json: async () => json })
    // This pretend database is from before supabase/studio-api.sql: its functions don't exist yet.
    if (url.includes('/rpc/')) return reply(404, { code: 'PGRST202' })
    if (method === 'GET' && url.includes('select=id,data')) return reply(200, [...rows.values()])
    if (method === 'GET' && url.includes('select=id&')) return reply(200, [...rows.keys()].map((id) => ({ id })))
    if (method === 'POST') { for (const row of JSON.parse(body)) rows.set(row.id, row); return reply(201, null) }
    if (method === 'DELETE') {
      const list = decodeURIComponent(url.match(/id=in\.\((.*)\)/)[1]).match(/"((?:[^"\\]|\\.)*)"/g).map((q) => q.slice(1, -1).replace(/\\(["\\])/g, '$1'))
      for (const id of list) rows.delete(id)
      return reply(204, null)
    }
    throw new Error(`unexpected ${method} ${url}`)
  }
  return { rows, calls, fetchImpl }
}

const store = (fake) => supabaseStore({ url: 'https://x.supabase.co', anon: 'anon', token: 'tok' }, fake.fetchImpl)
const idea = (id, title = `Idea ${id}`) => ({ id, kind: 'content', title })

test('saves cards to the database, reads them back, and acts as the signed-in admin', async () => {
  const fake = fakeSupabase()
  const s = store(fake)
  await s.write([idea('a'), { id: 'b', kind: 'seo', title: 'Fix titles', priority: 'high' }])
  const back = await s.read()
  assert.deepEqual(back.map((c) => [c.id, c.kind]).sort(), [['a', 'content'], ['b', 'seo']])
  assert.ok(fake.calls.every((c) => c.headers.Authorization === 'Bearer tok' && c.headers.apikey === 'anon'))
})

test('a save updates changed cards and deletes the ones that were removed, including odd ids', async () => {
  const fake = fakeSupabase()
  const s = store(fake)
  await s.write([idea('a'), idea('b'), idea('c'), idea('weird "id", 1')])
  await s.write([idea('a', 'Renamed'), idea('c')])
  const back = await s.read()
  assert.deepEqual(back.map((c) => c.id).sort(), ['a', 'c'])
  assert.equal(back.find((c) => c.id === 'a').title, 'Renamed')
})

test('refuses a save that would delete most of the planner', async () => {
  const fake = fakeSupabase()
  const s = store(fake)
  await s.write(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => idea(id)))
  await assert.rejects(s.write([idea('a')]), TooManyDeletes)
  assert.equal((await s.read()).length, 6)
  await s.write(['a', 'b', 'c', 'd', 'e'].map((id) => idea(id)))
  assert.equal((await s.read()).length, 5)
})

test('a failed database call is an error, not a silent empty planner', async () => {
  const s = supabaseStore({ url: 'https://x.supabase.co', anon: 'a', token: 't' }, async () => ({ ok: false, status: 500, json: async () => ({}) }))
  await assert.rejects(s.read(), /read failed \(500\)/)
})
