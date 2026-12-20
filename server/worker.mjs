// The Cloudflare Worker. Cloudflare serves the built page itself; only /api/* reaches this (see wrangler.jsonc).
import { handle } from './router.mjs'

export default {
  async fetch(request, env) {
    return (await handle(request, env)) || new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  },
}
