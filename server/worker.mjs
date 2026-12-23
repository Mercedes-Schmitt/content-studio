// The Cloudflare Worker. Cloudflare serves the built page itself; only /api/* reaches this (see wrangler.jsonc).
// Every 15 minutes the cron trigger publishes any scheduled blog drafts that are due (drafts.mjs).
import { handle } from './router.mjs'
import { runSchedule } from './drafts.mjs'
import { localNow, localToday } from '../shared/dates.mjs'

export default {
  async fetch(request, env) {
    return (await handle(request, env)) || new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  },
  async scheduled(event, env, ctx) {
    const timeZone = env.STUDIO_TIMEZONE || 'Asia/Singapore'
    const at = new Date(event.scheduledTime || Date.now())
    ctx.waitUntil(runSchedule(env, { now: localNow(timeZone, at), today: localToday(timeZone, at) })
      .then((result) => { if (result.published.length || result.skipped.length) console.log('Scheduled drafts', JSON.stringify(result)) })
      .catch((error) => console.error('Scheduled drafts failed:', error.message)))
  },
}
