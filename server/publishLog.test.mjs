import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanEntries, readPublishLog } from './publishLog.mjs'

const settings = { url: 'https://x.supabase.co', anon: 'anon', token: 'tok' }

test('entries come back newest first, with only the expected fields', () => {
  const entries = cleanEntries([
    { id: 'old', at: '2026-11-01T00:00:00Z', site: 'a.com', kind: 'history', evil: 'x', changes: [{ text: 'Old', sha: 'abcdef1', pr: 3 }] },
    { id: 'new', at: '2026-12-01T00:00:00Z', site: 'a.com', kind: 'deploy', summary: 'Went out', repo: 'owner/repo', sha: 'abcdef123456', changes: [{ text: 'T', files: ['a.astro'], fileCount: 3, alsoOther: true }] },
    { id: 'bad', at: 'not a date' },
    null,
  ])
  assert.deepEqual(entries.map((e) => e.id), ['new', 'old'])
  assert.equal(entries[0].changes[0].alsoOther, true)
  assert.deepEqual(entries[0].changes[0].files, ['a.astro'])
  assert.equal('evil' in entries[1], false)
  assert.equal(entries[1].kind, 'history')
})

test('reads the log from Supabase as the signed-in admin', async () => {
  let seen
  const result = await readPublishLog(settings, async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => [{ entry: { id: '1', at: '2026-12-01T00:00:00Z', site: 'a.com', kind: 'deploy', changes: [] } }] } })
  assert.equal(result.setup, true)
  assert.equal(result.entries.length, 1)
  assert.equal(seen.init.headers.Authorization, 'Bearer tok')
  assert.match(seen.url, /studio_publish_log/)
})

test('a missing table is reported as “not set up yet”, not as an empty log', async () => {
  const result = await readPublishLog(settings, async () => ({ ok: false, status: 404, json: async () => ({}) }))
  assert.deepEqual(result, { entries: [], setup: false })
})

test('other failures are errors', async () => {
  await assert.rejects(readPublishLog(settings, async () => ({ ok: false, status: 500, json: async () => ({}) })), /500/)
})
