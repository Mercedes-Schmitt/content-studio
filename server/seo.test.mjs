import test from 'node:test'
import assert from 'node:assert/strict'
import { clearSeoCache, fetchSeoFiles } from './seo.mjs'

const ENV = { GITHUB_TOKEN: 'ghp_test', SEO_REPO: 'owner/repo', SEO_BRANCHES: 'seo-reports,claude/seo-reports' }
const REPORT = JSON.stringify({ as_of: '2026-12-14', todos: [{ task: 'Fix titles', site: 'a.com' }] })

// A pretend GitHub: files exist on some branches only.
function fakeGitHub(files) {
  const calls = []
  const fetchImpl = async (url, { headers }) => {
    calls.push({ url, headers })
    const match = url.match(/contents\/([^?]+)\?ref=(.+)$/)
    const text = files[`${decodeURIComponent(match[2])}:${match[1]}`]
    return text == null ? { ok: false, status: 404, text: async () => '' } : { ok: true, status: 200, text: async () => text }
  }
  return { fetchImpl, calls }
}

test.beforeEach(() => clearSeoCache())

test('without a GitHub token there is nothing to fetch, and nothing breaks', async () => {
  const { fetchImpl, calls } = fakeGitHub({})
  assert.equal(await fetchSeoFiles({ ...ENV, GITHUB_TOKEN: '' }, { fetchImpl }), null)
  assert.equal(calls.length, 0)
})

test('reads the report and indexing files, asking GitHub with the read-only token', async () => {
  const { fetchImpl, calls } = fakeGitHub({ 'seo-reports:report.json': REPORT, 'seo-reports:indexing.json': '[{"url":"https://a.com/x"}]' })
  const result = await fetchSeoFiles(ENV, { fetchImpl })
  assert.equal(result.asOf, '2026-12-14')
  assert.equal(result.report.todos.length, 1)
  assert.deepEqual(result.indexing, [{ url: 'https://a.com/x' }])
  assert.match(result.signature, /^[0-9a-f]{64}$/)
  assert.equal(calls[0].headers.Authorization, 'Bearer ghp_test')
})

test('falls back to the claude/seo-reports branch', async () => {
  const { fetchImpl } = fakeGitHub({ 'claude/seo-reports:report.json': REPORT })
  const result = await fetchSeoFiles(ENV, { fetchImpl })
  assert.equal(result.asOf, '2026-12-14')
  assert.deepEqual(result.indexing, [])
})

test('a broken report file is ignored instead of replacing good data', async () => {
  const { fetchImpl } = fakeGitHub({ 'seo-reports:report.json': '{not json' })
  assert.equal(await fetchSeoFiles(ENV, { fetchImpl }), null)
})

test('the same report gives the same signature, a new one a different signature', async () => {
  const a = await fetchSeoFiles(ENV, { fetchImpl: fakeGitHub({ 'seo-reports:report.json': REPORT }).fetchImpl })
  clearSeoCache()
  const b = await fetchSeoFiles(ENV, { fetchImpl: fakeGitHub({ 'seo-reports:report.json': REPORT }).fetchImpl })
  clearSeoCache()
  const c = await fetchSeoFiles(ENV, { fetchImpl: fakeGitHub({ 'seo-reports:report.json': REPORT.replace('Fix titles', 'Fix more') }).fetchImpl })
  assert.equal(a.signature, b.signature)
  assert.notEqual(a.signature, c.signature)
})

test('answers are reused for ten minutes, so opening pages does not ask GitHub every time', async () => {
  const { fetchImpl, calls } = fakeGitHub({ 'seo-reports:report.json': REPORT })
  let time = 0
  await fetchSeoFiles(ENV, { fetchImpl, now: () => time })
  const first = calls.length
  await fetchSeoFiles(ENV, { fetchImpl, now: () => time + 60_000 })
  assert.equal(calls.length, first)
  await fetchSeoFiles(ENV, { fetchImpl, now: () => time + 11 * 60_000 })
  assert.ok(calls.length > first)
})
