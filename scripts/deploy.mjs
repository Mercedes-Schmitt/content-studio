// Deploys the studio to Cloudflare: refresh the stories snapshot, build the page, then `wrangler deploy` with the
// Supabase address and public key from .env. Run with `npm run deploy` from studio/.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' })

const env = {}
try {
  for (const line of readFileSync(`${root}.env`, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
} catch { /* handled below */ }
const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL
const anon = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
if (!url || !anon) {
  console.error('studio/.env needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (the same two values Quest uses).')
  process.exit(1)
}

run('node', ['scripts/sync-stories.mjs'])
run('npx', ['vite', 'build'])
run('npx', ['wrangler', 'deploy', '--var', `SUPABASE_URL:${url}`, '--var', `SUPABASE_ANON_KEY:${anon}`])
