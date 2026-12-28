// The studio's API, as a plain Request -> Response function. It runs as a Cloudflare Worker in production (worker.mjs)
// and inside the Vite dev server locally (devAdapter.mjs). Everything except /api/config needs a signed-in studio
// admin (auth.mjs); the admin's own token is then used for every database call, so Supabase's rules apply too.
import { checkAdmin, supabaseConfig } from './auth.mjs'
import { handleApi } from './api/handler.mjs'
import { AccountConflict, AnalyticsConflict, CardConflict, TooManyDeletes, supabaseStore } from './cardStore.mjs'
import { localNow, localToday } from '../shared/dates.mjs'
import { DraftError, cancelSchedule, draftSetup, listStories, publishDraft, scheduleDraft, splitStories } from './drafts.mjs'
import { supabaseKv } from './kv.mjs'
import { readPublishLog } from './publishLog.mjs'
import { fetchSeoFiles, mergeSeoReport } from './seo.mjs'
import { loadShare, markShared, undoShared } from './share.mjs'
import generatedStories from './generated/stories.json' with { type: 'json' }

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
})

const MAX_BODY = 2_000_000

// A change must come from the studio page itself, not another site the browser happens to have open.
function sameOrigin(request, url) {
  const origin = request.headers.get('origin')
  if (!origin) return true
  try { return new URL(origin).host === url.host } catch { return false }
}

async function readJson(request, limit = MAX_BODY) {
  const text = await request.text()
  if (text.length > limit) throw new Error('too large')
  return JSON.parse(text)
}

// Reads the planner, first folding in a newer SEO report if the daily run has pushed one to GitHub.
export async function loadPlanner({ store, kv, env, fetchImpl }) {
  let cards = await store.read()
  const seo = await fetchSeoFiles(env, { fetchImpl })
  const state = await kv.get('seo-sync').catch(() => null)
  if (seo && state?.signature !== seo.signature) {
    cards = await store.write(mergeSeoReport(cards, seo.report, seo.indexing))
    await kv.set('seo-sync', { signature: seo.signature, asOf: seo.asOf })
    return { cards, seo: { asOf: seo.asOf } }
  }
  const asOf = seo?.asOf || state?.asOf || ''
  return { cards, seo: asOf ? { asOf } : null }
}

/**
 * Handles one request. Returns null for anything that isn't /api (the dev server then serves the page).
 * deps are for tests: auth, store, kv, fetchImpl, stories, now.
 */
export async function handle(request, env = {}, deps = {}) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/api/')) return null

  const fetchImpl = deps.fetchImpl || ((...args) => fetch(...args))
  const config = supabaseConfig(env)

  // The external API (for apps like ChatGPT) has its own tokens and rules; it never uses the website's sign-in.
  if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) return handleApi(request, env, deps.api || {})

  // The page needs the Supabase address and public key before it can show a sign-in form. Both are public by design.
  if (request.method === 'GET' && url.pathname === '/api/config') return json(200, { supabaseUrl: config.url, supabaseAnonKey: config.anon })

  const who = await (deps.auth ? deps.auth(request) : checkAdmin(request, { config, fetchImpl }))
  if (!who.ok) return json(who.status, { error: who.error })

  const settings = { ...config, token: who.token }
  const store = deps.store || supabaseStore(settings, fetchImpl)
  const kv = deps.kv || supabaseKv(settings, fetchImpl)
  const stories = deps.stories || generatedStories
  const writing = request.method !== 'GET' && request.method !== 'HEAD'
  if (writing && !sameOrigin(request, url)) return json(403, { error: 'Not allowed.' })

  try {
    if (request.method === 'GET' && url.pathname === '/api/me') return json(200, { name: env.STUDIO_NAME || 'there', email: who.email || null, timezone: env.STUDIO_TIMEZONE || 'Asia/Singapore' })

    if (url.pathname === '/api/planner' && request.method === 'GET') return json(200, await loadPlanner({ store, kv, env, fetchImpl }))
    if (url.pathname === '/api/planner' && request.method === 'PUT') {
      let body
      try { body = await readJson(request) } catch { return json(400, { error: 'Could not save the planner.' }) }
      // The page sends only what changed: { save: [cards], remove: [{ id, version }] }. A page from before this
      // change (still open in a tab) would send the whole list and could undo newer changes, so it's asked to reload.
      if (!Array.isArray(body?.save) && !Array.isArray(body?.remove)) return json(409, { error: 'The studio was updated. Reload the page, then make your change again.', reload: true })
      // A snapshot captured "now" in the browser can be a few minutes ahead of the server's clock.
      const latest = localNow(env.STUDIO_TIMEZONE || 'Asia/Singapore', new Date((deps.now ? deps.now() : Date.now()) + 10 * 60_000))
      try { return json(200, { cards: await store.apply({ save: body.save || [], remove: body.remove || [], now: latest }) }) } catch (error) {
        if (error instanceof TooManyDeletes) return json(409, { error: error.message })
        if (error instanceof AnalyticsConflict) return json(409, { error: error.message, analytics: true })
        if (error instanceof AccountConflict) return json(409, { error: error.message })
        if (error instanceof CardConflict) return json(409, { error: error.message, conflict: true, ids: error.ids })
        throw error
      }
    }

    // Drafts in the site repo, and publishing or scheduling them (drafts.mjs). GitHub does the work; nothing here
    // touches the database.
    if (url.pathname === '/api/drafts' || url.pathname.startsWith('/api/drafts/')) {
      const timeZone = env.STUDIO_TIMEZONE || 'Asia/Singapore'
      const at = new Date(deps.now ? deps.now() : Date.now())
      const setup = draftSetup(env)
      // Drafts and published stories, plus the hidden preview site's address for reading drafts (DRAFT_PREVIEW_URL).
      const list = async () => ({ ...splitStories(setup.read ? await listStories(env, { fetchImpl }) : []), previewUrl: String(env.DRAFT_PREVIEW_URL || '').replace(/\/$/, '') })
      try {
        if (url.pathname === '/api/drafts' && request.method === 'GET') return json(200, { setup: { read: setup.read, publish: setup.publish }, timezone: timeZone, now: localNow(timeZone, at), ...(await list()) })
        let body
        try { body = await readJson(request, 10_000) } catch { return json(400, { error: 'Could not read that request.' }) }
        const slug = String(body?.slug || '')
        let done
        if (url.pathname === '/api/drafts/publish' && request.method === 'POST') done = await publishDraft(env, { slug, factsChecked: body.factsChecked === true, today: localToday(timeZone, at) }, { fetchImpl })
        else if (url.pathname === '/api/drafts/schedule' && request.method === 'POST') done = await scheduleDraft(env, { slug, at: String(body.at || ''), factsChecked: body.factsChecked === true, now: localNow(timeZone, at) }, { fetchImpl })
        else if (url.pathname === '/api/drafts/schedule' && request.method === 'DELETE') done = await cancelSchedule(env, { slug }, { fetchImpl })
        else return json(404, { error: 'Not found' })
        return json(200, { done, now: localNow(timeZone, at), ...(await list()) })
      } catch (error) {
        if (error instanceof DraftError) return json(error.status, { error: error.message })
        throw error
      }
    }

    if (url.pathname === '/api/publish-log' && request.method === 'GET') {
      return json(200, deps.publishLog ? await deps.publishLog() : await readPublishLog(settings, fetchImpl))
    }

    if (url.pathname === '/api/share' && request.method === 'GET') return json(200, await loadShare(kv, { stories, now: deps.now }))
    if (url.pathname === '/api/share' && (request.method === 'POST' || request.method === 'DELETE')) {
      let body
      try { body = await readJson(request, 10_000) } catch { return json(400, { error: 'Could not save that.' }) }
      if (request.method === 'DELETE') {
        await undoShared(kv, String(body.pick || ''))
        return json(200, await loadShare(kv, { stories, now: deps.now }))
      }
      const result = await markShared(kv, { pick: body.pick, thread: body.thread, slug: body.slug, now: deps.now })
      if (result.error) return json(result.duplicate ? 409 : 400, { error: result.error })
      return json(200, await loadShare(kv, { stories, now: deps.now }))
    }

    return json(404, { error: 'Not found' })
  } catch {
    return json(500, { error: 'Something went wrong.' })
  }
}
