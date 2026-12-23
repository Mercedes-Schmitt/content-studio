// Drafts: the blog stories in the private site repo that aren't published yet, with what still blocks each one, and
// a way to publish one now or at a set time. Publishing edits the story's frontmatter on GitHub (draft: false and
// the publish date); the site repo's deploy workflow then builds and deploys the blog by itself.
//
// Tokens (Worker secrets, never sent to the page):
// - GITHUB_PUBLISH_TOKEN: a fine-grained token for the site repo only, with Contents read and write. Needed to publish
//   or schedule. It's also used to read the drafts.
// - GITHUB_TOKEN: the existing read-only token. Enough to list the drafts, not to publish.
// A scheduled time is kept in the story itself (publishAt: "YYYY-MM-DDTHH:MM", studio time), so GitHub is the one
// place it lives; a cron trigger (every 15 minutes, see worker.mjs) publishes the ones that are due.
export const WRITING = 'apps/blog/src/content/writing'
const BRANCH = 'main'
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

// ---- Reading and editing a story's frontmatter (plain functions, tested on their own) ---------------------------

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/

/** A top-level frontmatter value as written (quotes removed), or undefined. Only simple `key: value` lines. */
export function field(source, name) {
  const front = source.match(FRONT)?.[1] || ''
  const raw = front.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'm'))?.[1]
  if (raw === undefined) return undefined
  return raw.trim().replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2')
}

/**
 * The story with some top-level frontmatter fields set (a value) or removed (null). Everything else, comments
 * included, stays exactly as it was. A field that isn't there yet is added just before `draft:` (or at the end).
 */
export function setFields(source, changes) {
  const match = source.match(FRONT)
  if (!match) throw new Error('This story has no frontmatter.')
  let lines = match[1].split(/\r?\n/)
  for (const [name, value] of Object.entries(changes)) {
    const at = lines.findIndex((line) => line.startsWith(`${name}:`))
    if (value === null) {
      if (at >= 0) lines = lines.filter((_, i) => i !== at)
      continue
    }
    const line = `${name}: ${value}`
    if (at >= 0) lines[at] = line
    else {
      const draftAt = lines.findIndex((item) => item.startsWith('draft:'))
      lines.splice(draftAt >= 0 ? draftAt : lines.length, 0, line)
    }
  }
  return source.replace(FRONT, `---\n${lines.join('\n')}\n---${match[2]}`)
}

const count = (source, pattern) => (source.match(pattern) || []).length

/** What the Drafts table shows for one story. Published stories come back with draft: false. */
export function readDraft(slug, source) {
  const title = field(source, 'title') || ''
  const todos = count(source, /<Todo[\s>/]/g)
  const photos = count(source, /<PhotoSlot[\s>/]/g)
  const problems = []
  if (!title) problems.push('No title')
  if (!field(source, 'description')) problems.push('No description')
  if (todos) problems.push(`${todos} “To fill” mark${todos === 1 ? '' : 's'} left`)
  if (photos) problems.push(`${photos} photo placeholder${photos === 1 ? '' : 's'} left`)
  const publishAt = field(source, 'publishAt') || ''
  return {
    slug,
    title: title.replace(/\*/g, ''),
    date: field(source, 'date') || '',
    draft: field(source, 'draft') !== 'false',
    needsVerification: field(source, 'needs_verification') !== 'false',
    publishAt: DATE_TIME.test(publishAt) ? publishAt : '',
    problems,
    ready: problems.length === 0,
  }
}

/** Why a story can't be published right now, or '' if it can. factsChecked confirms needs_verification. */
export function publishBlock(draft, { factsChecked = false } = {}) {
  if (!draft.draft) return 'This story is already published.'
  if (!draft.ready) return `Not ready yet: ${draft.problems.join(', ')}.`
  if (draft.needsVerification && !factsChecked) return 'Confirm the facts are checked first.'
  return ''
}

/** Why a publish time can't be used, or ''. at and now are "YYYY-MM-DDTHH:MM" in studio time. */
export function scheduleBlock(at, now) {
  if (!DATE_TIME.test(String(at || ''))) return 'Pick a date and time.'
  const [date, time] = at.split('T')
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const check = new Date(Date.UTC(y, m - 1, d))
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d || hh > 23 || mm > 59) return 'That date doesn’t exist.'
  if (at <= now) return 'Pick a time in the future.'
  return ''
}

/** The frontmatter changes that publish a story today (studio date). */
export const publishChanges = (today) => ({ draft: 'false', date: today, needs_verification: 'false', publishAt: null })

/** Scheduled drafts whose time has come (publishAt at or before now, studio time). */
export const dueDrafts = (drafts, now) => drafts.filter((draft) => draft.draft && draft.publishAt && draft.publishAt <= now)

// ---- GitHub ----------------------------------------------------------------------------------------------------

export class DraftError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

export function draftSetup(env) {
  const repo = env.SITE_REPO || env.SEO_REPO || ''
  return { repo, read: Boolean(repo && (env.GITHUB_PUBLISH_TOKEN || env.GITHUB_TOKEN)), publish: Boolean(repo && env.GITHUB_PUBLISH_TOKEN) }
}

function github(env, fetchImpl, { write = false } = {}) {
  const { repo } = draftSetup(env)
  const token = write ? env.GITHUB_PUBLISH_TOKEN : (env.GITHUB_PUBLISH_TOKEN || env.GITHUB_TOKEN)
  const base = `https://api.github.com/repos/${repo}/contents/`
  const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'content-studio', 'X-GitHub-Api-Version': '2022-11-28' }
  return (path, init = {}) => fetchImpl(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } })
}

const decode = (base64) => new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, '')), (c) => c.charCodeAt(0)))
function encode(text) {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** Every story in the blog, as readDraft describes it (published ones have draft: false). */
export async function listStories(env, { fetchImpl = fetch } = {}) {
  const get = github(env, fetchImpl)
  const response = await get(`${WRITING}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new DraftError('Could not read the stories from GitHub.', 502)
  const files = (await response.json()).filter((item) => item.type === 'file' && /\.mdx?$/.test(item.name))
  const stories = await Promise.all(files.map(async (file) => {
    const raw = await get(`${WRITING}/${encodeURIComponent(file.name)}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } })
    if (!raw.ok) throw new DraftError('Could not read the stories from GitHub.', 502)
    return readDraft(file.name.replace(/\.mdx?$/, ''), await raw.text())
  }))
  return stories
}

/** Drafts oldest date first, published stories newest first. */
export function splitStories(stories) {
  const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || a.slug.localeCompare(b.slug)
  return {
    drafts: stories.filter((story) => story.draft).sort(byDate),
    published: stories.filter((story) => !story.draft).sort((a, b) => byDate(b, a)),
  }
}

/** Every unpublished story, oldest date first: [{ slug, title, date, needsVerification, publishAt, problems, ready }]. */
export async function listDrafts(env, { fetchImpl = fetch } = {}) {
  return splitStories(await listStories(env, { fetchImpl })).drafts
}

async function loadStory(env, slug, fetchImpl) {
  if (!SLUG.test(String(slug || ''))) throw new DraftError('That story wasn’t found.', 404)
  const path = `${WRITING}/${slug}.mdx`
  const response = await github(env, fetchImpl)(`${path}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github+json' } })
  if (response.status === 404) throw new DraftError('That story wasn’t found.', 404)
  if (!response.ok) throw new DraftError('Could not read the story from GitHub.', 502)
  const body = await response.json()
  return { path, sha: body.sha, source: decode(body.content || '') }
}

async function saveStory(env, story, source, message, fetchImpl) {
  const response = await github(env, fetchImpl, { write: true })(story.path, {
    method: 'PUT',
    headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: encode(source), sha: story.sha, branch: BRANCH }),
  })
  if (response.status === 409 || response.status === 422) throw new DraftError('The story changed on GitHub in the meantime. Reload and try again.', 409)
  if (response.status === 401 || response.status === 403 || response.status === 404) throw new DraftError('GitHub refused the change. Check that the publish token can write to the site repo.', 502)
  if (!response.ok) throw new DraftError('Could not save the change to GitHub.', 502)
}

function needPublishToken(env) {
  if (!draftSetup(env).publish) throw new DraftError('Publishing isn’t set up yet: the studio needs its GitHub publish token.', 503)
}

/** Publishes a draft now: { slug, title }. today: "YYYY-MM-DD" in studio time. */
export async function publishDraft(env, { slug, factsChecked, today, via = 'Content Studio' }, { fetchImpl = fetch } = {}) {
  needPublishToken(env)
  const story = await loadStory(env, slug, fetchImpl)
  const draft = readDraft(slug, story.source)
  const block = publishBlock(draft, { factsChecked })
  if (block) throw new DraftError(block, 409)
  await saveStory(env, story, setFields(story.source, publishChanges(today)), `Publish '${draft.title}' from ${via}`, fetchImpl)
  return { slug, title: draft.title }
}

/** Sets (or moves) a draft's publish time. Confirming the facts now means the scheduled publish needs nothing else. */
export async function scheduleDraft(env, { slug, at, factsChecked, now }, { fetchImpl = fetch } = {}) {
  needPublishToken(env)
  const timeBlock = scheduleBlock(at, now)
  if (timeBlock) throw new DraftError(timeBlock)
  const story = await loadStory(env, slug, fetchImpl)
  const draft = readDraft(slug, story.source)
  const block = publishBlock(draft, { factsChecked })
  if (block) throw new DraftError(block, 409)
  const source = setFields(story.source, { publishAt: `"${at}"`, needs_verification: 'false' })
  await saveStory(env, story, source, `Schedule '${draft.title}' for ${at.replace('T', ' ')} from Content Studio`, fetchImpl)
  return { slug, title: draft.title, publishAt: at }
}

export async function cancelSchedule(env, { slug }, { fetchImpl = fetch } = {}) {
  needPublishToken(env)
  const story = await loadStory(env, slug, fetchImpl)
  const draft = readDraft(slug, story.source)
  if (!draft.publishAt) return { slug, title: draft.title }
  await saveStory(env, story, setFields(story.source, { publishAt: null }), `Unschedule '${draft.title}' from Content Studio`, fetchImpl)
  return { slug, title: draft.title }
}

/**
 * The cron trigger: publishes every scheduled draft that's due and still ready. One that isn't ready keeps its
 * time, so the Drafts page shows it as overdue with the reason. Returns what happened, for the Worker's logs.
 */
export async function runSchedule(env, { now, today, fetchImpl = fetch }) {
  if (!draftSetup(env).publish) return { published: [], skipped: [] }
  const due = dueDrafts(await listDrafts(env, { fetchImpl }), now)
  const published = []
  const skipped = []
  for (const draft of due) {
    try {
      await publishDraft(env, { slug: draft.slug, factsChecked: false, today, via: 'Content Studio (scheduled)' }, { fetchImpl })
      published.push(draft.slug)
    } catch (error) {
      skipped.push({ slug: draft.slug, reason: error.message })
    }
  }
  return { published, skipped }
}
