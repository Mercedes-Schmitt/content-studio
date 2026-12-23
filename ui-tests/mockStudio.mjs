// A local copy of the studio for the UI tests: the real app and the real server code, signed in as an admin, against
// a throwaway in-memory database (server/testing/fakeSupabase.mjs) filled with example ideas dated around today.
// Never touches a real database or real content.
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { handle } from '../server/router.mjs'
import { cleanCards } from '../server/planner.mjs'
import { createFakeSupabase } from '../server/testing/fakeSupabase.mjs'
import { fakeGithub, story } from '../server/testing/fakeGithub.mjs'
import { addDays, localToday } from '../shared/dates.mjs'

export const TIMEZONE = 'Asia/Singapore'

/** Example planner: series, posted ideas, overdue and upcoming ones, a filmed one, an empty series. */
export function exampleCards(today = localToday(TIMEZONE)) {
  const d = (n) => addDays(today, n)
  return cleanCards([
    { id: 's1', kind: 'series', title: 'Japan by train' },
    { id: 's2', kind: 'series', title: 'Empty series' },
    { id: 'overdue', kind: 'content', title: 'Kyoto at 4am: Fushimi Inari with nobody there', seriesId: 's1', platforms: ['tiktok', 'ig-reel'], types: ['voiceover'], phase: 'production', footage: 'filmed', priority: 'high', postDate: d(-2), script: 'Script', rank: 1000, pillar: 'storytelling' },
    { id: 'soon', kind: 'content', title: 'Hawker centre ordering guide for first-timers', platforms: ['ig-post'], types: ['photo'], phase: 'scheduled', footage: 'not-required', priority: 'medium', postDate: d(2), rank: 2000, pillar: 'practical' },
    { id: 'film', kind: 'content', title: 'Nikko in 3 nights', seriesId: 's1', platforms: ['yt-long'], types: ['voiceover'], phase: 'script', footage: 'not-filmed', priority: 'medium', postDate: d(5), script: 'Draft', rank: 3000, pillar: 'educational' },
    { id: 'blog', kind: 'content', title: 'Japan rail pass: is it worth it?', platforms: ['blog'], phase: 'concept', priority: 'high', rank: 4000 },
    { id: 'posted-reel', kind: 'content', title: 'Capsule hotel tour', platforms: ['ig-reel'], phase: 'posted', postDate: d(-1), pillar: 'humor', rank: 5000 },
    { id: 'posted-old', kind: 'content', title: 'Packing for three weeks', platforms: ['ig-post'], types: ['photo'], phase: 'posted', postDate: d(-60), pillar: 'practical', rank: 6000 },
    { id: 'seo', kind: 'seo', title: 'An SEO to-do', priority: 'high' },
  ])
}

/** Example blog stories in the (fake) site repo: one ready draft, one blocked, one published. */
export const exampleStories = () => ({
  'bali-on-30-a-day.mdx': story({ title: '"Bali on *$30* a day"', description: '"A cheap week in Bali."', date: '2026-12-01', draft: 'true', needs_verification: 'true' }),
  'where-to-stay-in-singapore.mdx': story({ title: '"Where to stay in Singapore: 6 areas for every *budget*"', description: '"Neighborhoods."', date: '2026-12-07', draft: 'true' }, '<Todo>price</Todo> <PhotoSlot label="River" />'),
  'kyoto-all-nighter.mdx': story({ title: '"Kyoto all-nighter"', description: '"Night."', date: '2026-11-25', draft: 'false', needs_verification: 'false' }),
})

/** Starts the app on a free port. Returns { url, close, fake, github }. stories: the fake site repo's story files. */
export async function startMockStudio({ cards = exampleCards(), stories = exampleStories() } = {}) {
  const fake = await createFakeSupabase()
  const adminId = await fake.addAdmin('me@example.com')
  await fake.fetchImpl(`${fake.env.SUPABASE_URL}/rest/v1/rpc/studio_save_cards`, {
    method: 'POST',
    headers: { apikey: fake.env.SUPABASE_ANON_KEY, Authorization: `Bearer user:${adminId}` },
    body: JSON.stringify({ p_save: cards.map((card) => ({ card })), p_remove: [] }),
  })
  const github = fakeGithub(stories)
  const env = { ...fake.env, ...github.env, STUDIO_NAME: 'Tester', STUDIO_TIMEZONE: TIMEZONE, DRAFT_PREVIEW_URL: 'https://drafts-preview.example' }
  // GitHub calls go to the fake repo, everything else to the fake database.
  const fetchImpl = (input, init) => (String(typeof input === 'string' ? input : input.url).startsWith('https://api.github.com/') ? github.fetchImpl(input, init) : fake.fetchImpl(input, init))
  const api = {
    name: 'studio-test-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next()
        let body = ''
        for await (const chunk of req) body += chunk
        const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, ...(body && req.method !== 'GET' ? { body } : {}) })
        const deps = { auth: async () => ({ ok: true, token: `user:${adminId}`, email: 'me@example.com' }), fetchImpl, api: { fetchImpl: fake.fetchImpl } }
        const response = await handle(request, env, deps)
        res.writeHead(response.status, { 'Content-Type': 'application/json' })
        res.end(await response.text())
      })
    },
  }
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('./app/', import.meta.url)),
    publicDir: fileURLToPath(new URL('../public/', import.meta.url)), // the fonts
    plugins: [react(), api],
    logLevel: 'error',
    server: { port: 0, host: '127.0.0.1', fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] } },
  })
  await server.listen()
  const { port } = server.httpServer.address()
  return { url: `http://127.0.0.1:${port}`, fake, github, close: () => server.close() }
}
