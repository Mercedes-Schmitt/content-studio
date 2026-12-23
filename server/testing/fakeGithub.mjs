// An in-memory stand-in for the GitHub contents API, holding the blog's story files, for tests and the local mock
// studio. Never talks to GitHub. Writes need the write token, like a fine-grained token with Contents write would.
import { WRITING } from '../drafts.mjs'

export const READ_TOKEN = 'read-token'
export const WRITE_TOKEN = 'write-token'
const toBase64 = (text) => Buffer.from(text, 'utf8').toString('base64')
const fromBase64 = (text) => Buffer.from(text, 'base64').toString('utf8')

/** files: { 'slug.mdx': source }. Returns { files, commits, fetchImpl, env }. */
export function fakeGithub(initial = {}, { repo = 'me/site' } = {}) {
  const files = new Map(Object.entries(initial))
  const shas = new Map([...files.keys()].map((name) => [name, `sha-${name}-0`]))
  const commits = []
  let version = 0
  const reply = (status, body, raw = false) => new Response(raw ? body : JSON.stringify(body), { status, headers: { 'Content-Type': raw ? 'text/plain' : 'application/json' } })

  async function fetchImpl(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url)
    const prefix = `/repos/${repo}/contents/${WRITING}`
    if (url.host !== 'api.github.com' || !url.pathname.startsWith(prefix)) return reply(404, { message: 'Not Found' })
    const auth = new Headers(init.headers).get('authorization') || ''
    if (![`Bearer ${READ_TOKEN}`, `Bearer ${WRITE_TOKEN}`].includes(auth)) return reply(401, { message: 'Bad credentials' })
    const name = decodeURIComponent(url.pathname.slice(prefix.length).replace(/^\//, ''))
    const method = (init.method || 'GET').toUpperCase()
    if (!name && method === 'GET') return reply(200, [...files.keys()].map((file) => ({ name: file, type: 'file', sha: shas.get(file) })))
    if (method === 'GET') {
      if (!files.has(name)) return reply(404, { message: 'Not Found' })
      if (new Headers(init.headers).get('accept') === 'application/vnd.github.raw') return reply(200, files.get(name), true)
      return reply(200, { name, sha: shas.get(name), content: toBase64(files.get(name)), encoding: 'base64' })
    }
    if (method === 'PUT') {
      if (auth !== `Bearer ${WRITE_TOKEN}`) return reply(403, { message: 'Resource not accessible by personal access token' })
      const body = JSON.parse(init.body)
      if (!files.has(name) || body.sha !== shas.get(name)) return reply(409, { message: 'sha does not match' })
      version += 1
      files.set(name, fromBase64(body.content))
      shas.set(name, `sha-${name}-${version}`)
      commits.push({ file: name, message: body.message, branch: body.branch })
      return reply(200, { content: { name, sha: shas.get(name) } })
    }
    return reply(405, { message: 'Method not allowed' })
  }

  return { files, commits, fetchImpl, env: { SITE_REPO: repo, GITHUB_PUBLISH_TOKEN: WRITE_TOKEN }, readOnlyEnv: { SITE_REPO: repo, GITHUB_TOKEN: READ_TOKEN } }
}

/** A story file, for tests: fields are frontmatter lines; body is the text. */
export function story(fields, body = 'Some text.') {
  const front = Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')
  return `---\n${front}\n---\n\n${body}\n`
}
