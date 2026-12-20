// Local development only: lets the Vite dev server answer /api the same way the Worker does. It reads the Supabase
// address and key from the studio's own .env (never committed) and the GitHub token from there too, if you add one.
import { readFileSync } from 'node:fs'
import { handle } from './router.mjs'

const ENV_FILE = new URL('../.env', import.meta.url)

export function devEnv() {
  const env = { STUDIO_NAME: 'Mercedes', SEO_REPO: 'Mercedes-Schmitt/PersonalPage', SEO_BRANCHES: 'seo-reports,claude/seo-reports' }
  try {
    for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)
      if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  } catch { /* no .env: the studio will say it isn't connected to Supabase */ }
  return env
}

// Vite middleware: Node request -> Request -> handle() -> Node response.
export function apiMiddleware() {
  return async (req, res, next) => {
    if (!req.url.startsWith('/api/')) return next()
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? Buffer.concat(chunks) : undefined
      const request = new Request(new URL(req.url, `http://${req.headers.host || '127.0.0.1:5300'}`), {
        method: req.method,
        headers: req.headers,
        ...(body && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
      })
      const response = (await handle(request, devEnv())) || new Response('Not found', { status: 404 })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end('{"error":"Something went wrong."}')
    }
  }
}
