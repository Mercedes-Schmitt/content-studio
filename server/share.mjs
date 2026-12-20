// Share: each week, three Reddit threads worth answering from first-hand experience. Reddit doesn't allow automated
// searching without its official API, so this doesn't fetch anything from Reddit. Each pick is a ready-made "newest
// posts this week" search in one subreddit, plus talking points from the story's Quick answers to say in your own
// words. No article links: the blog lives on the Reddit profile only.
//
// The stories come from a snapshot made at deploy time (scripts/sync-stories.mjs); what you've answered is kept in
// the studio_kv table. Nothing here touches the file system.
export const PICKS_PER_WEEK = 3
const STATE_KEY = 'share'

// Where each story's questions get asked. A story only shows up once it's published (draft: false).
export const TOPICS = {
  'singapore-2-days': { query: 'Singapore (itinerary OR layover OR "2 days" OR "48 hours" OR budget)', subs: ['travel', 'solotravel', 'askSingapore', 'backpacking'] },
  'where-to-stay-in-singapore': { query: 'Singapore ("where to stay" OR hotel OR area OR neighborhood OR capsule)', subs: ['travel', 'askSingapore', 'solotravel'] },
  'nikko-3-nights': { query: 'Nikko', subs: ['JapanTravel', 'JapanTravelTips'] },
  'kyoto-all-nighter': { query: 'Kyoto (night OR "Fushimi Inari" OR overnight OR crowds)', subs: ['JapanTravel', 'JapanTravelTips', 'Kyoto'] },
  'house-sitting-trustedhousesitters': { query: 'TrustedHousesitters OR "house sitting" OR housesitting', subs: ['digitalnomad', 'solotravel', 'housesitting'] },
}

const plain = (value) => String(value || '').replace(/\*/g, '').trim()

// Title, draft flag and Quick answers from one story's MDX file.
export function parseStory(slug, source) {
  const front = source.match(/^---\n([\s\S]*?)\n---/)?.[1] || ''
  const field = (name) => front.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'))?.[1].trim().replace(/^(['"])(.*)\1$/, '$2')
  let points = []
  const block = source.match(/<QuickAnswers\s+items=\{(\[[\s\S]*?\])\}\s*\/>/)?.[1]
  if (block) {
    try {
      points = JSON.parse(block.replace(/,(\s*\])/g, '$1'))
        .filter((item) => Array.isArray(item) && item.length === 2)
        .map(([q, a]) => ({ q: plain(q), a: plain(a) }))
    } catch { /* a story whose answers can't be read just has no talking points */ }
  }
  return { slug, title: plain(field('title')), draft: field('draft') !== 'false', points }
}

// Weeks start on Monday. The week number only drives the rotation, so it just needs to go up by one each week.
export function weekOf(now = new Date()) {
  const day = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
  return { start: day.toISOString().slice(0, 10), number: Math.round(day.getTime() / (7 * 86400000)) }
}

export const searchUrl = (sub, query) =>
  `https://www.reddit.com/r/${sub}/search/?q=${encodeURIComponent(query)}&restrict_sr=1&sort=new&t=week`

// This week's picks: published stories take turns, and each story moves to its next subreddit every week.
export function weeklyPicks(stories, week, topics = TOPICS) {
  const eligible = stories.filter((story) => !story.draft && topics[story.slug])
  if (!eligible.length) return []
  const picks = []
  for (let i = 0; i < Math.min(PICKS_PER_WEEK, eligible.length); i += 1) {
    const story = eligible[(week.number * PICKS_PER_WEEK + i) % eligible.length]
    if (picks.some((pick) => pick.slug === story.slug)) continue
    const { query, subs } = topics[story.slug]
    const sub = subs[(week.number + i) % subs.length]
    picks.push({
      id: `${week.start}:${story.slug}`,
      slug: story.slug,
      title: story.title,
      sub,
      search: searchUrl(sub, query),
      rules: `https://www.reddit.com/r/${sub}/about/rules`,
      points: story.points.slice(0, 4),
    })
  }
  return picks
}

// A Reddit thread link, reduced to subreddit + post id, so the same thread is recognised however it was copied.
export function threadKey(link) {
  const match = String(link || '').match(/reddit\.com\/r\/([^/]+)\/comments\/([a-z0-9]+)/i) || String(link || '').match(/redd\.it\/([a-z0-9]+)/i)
  if (!match) return null
  return match.length === 3 ? `${match[1].toLowerCase()}/${match[2].toLowerCase()}` : `*/${match[1].toLowerCase()}`
}

export async function readShareState(kv) {
  const raw = await kv.get(STATE_KEY)
  return { answered: Array.isArray(raw?.answered) ? raw.answered : [], done: raw?.done && typeof raw.done === 'object' ? raw.done : {} }
}

const sameThread = (a, b) => a === b || ((a.startsWith('*/') || b.startsWith('*/')) && a.split('/')[1] === b.split('/')[1])

// Marks one of this week's picks done, optionally with the thread you answered. Answering the same thread twice is
// refused with when you answered it before.
export async function markShared(kv, { pick, thread, slug, now = new Date() }) {
  const state = await readShareState(kv)
  const at = now.toISOString()
  if (thread) {
    const key = threadKey(thread)
    if (!key) return { error: 'That doesn’t look like a Reddit thread link.' }
    const before = state.answered.find((entry) => sameThread(entry.key, key))
    if (before) return { error: `You already answered this thread on ${before.at.slice(0, 10)}.`, duplicate: true }
    state.answered.unshift({ key, thread: String(thread).trim().slice(0, 500), slug: String(slug || '').slice(0, 100), at })
    state.answered = state.answered.slice(0, 500)
  }
  if (pick) state.done[String(pick).slice(0, 200)] = at
  await kv.set(STATE_KEY, state)
  return { state }
}

export async function undoShared(kv, pick) {
  const state = await readShareState(kv)
  delete state.done[pick]
  await kv.set(STATE_KEY, state)
  return state
}

export async function loadShare(kv, { stories, now = new Date() }) {
  const week = weekOf(now)
  const state = await readShareState(kv)
  const picks = weeklyPicks(stories, week).map((pick) => ({ ...pick, done: state.done[pick.id] || '' }))
  return { week: week.start, picks, answered: state.answered.slice(0, 50) }
}
