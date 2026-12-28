// Checks an integration token step by step, without ever printing it: run `npm run api:check-token`, paste the token
// at the prompt (it isn't shown), and read which step fails.
//   1. Format: what the API accepts (csk_ + 43 characters, nothing else).
//   2. Database: whether Supabase recognises it (calls studio_api_whoami directly, like the API does).
//   3. Live API: what https://content.actuallyonmymind.com/api/v1/content-metadata answers.
// Nothing is logged or saved. Uses the Supabase address and public key from .env.
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const API = process.env.STUDIO_API_URL || 'https://content.actuallyonmymind.com/api/v1'
const env = {}
try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
} catch { /* no .env */ }
const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/$/, '')
const anon = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || ''

// Reads a line without echoing it.
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    rl._writeToOutput = (text) => { if (text.startsWith(question)) process.stdout.write(question) }
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer) })
  })
}

const raw = await askHidden('Paste the token (hidden), then press Return: ')
const describe = (text) => ({
  length: text.length,
  startsWithCsk: text.startsWith('csk_'),
  spaces: /\s/.test(text),
  quotes: /["'`]/.test(text),
  otherCharacters: /[^A-Za-z0-9_\-]/.test(text.replace(/["'`\s]/g, '')),
})
const token = raw.trim().replace(/^["'`]+|["'`]+$/g, '')
console.log('\n1. Format')
console.log('   as pasted:', describe(raw))
const ok = /^csk_[A-Za-z0-9_-]{20,100}$/.test(token)
console.log(`   ${ok ? 'PASS' : 'FAIL'}: ${ok ? 'looks like an integration token' : 'not the shape the API accepts (should be csk_ followed by 43 letters, digits, - or _)'}`)
if (raw !== token) console.log('   Note: spaces or quotes around it were removed for the next steps. The app must send it without them.')

console.log('\n2. Database (Supabase, directly)')
if (!url || !anon) console.log('   SKIPPED: .env has no Supabase address/key')
else {
  const response = await fetch(`${url}/rest/v1/rpc/studio_api_whoami`, {
    method: 'POST',
    headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_token: token, p_write: false }),
  })
  const body = await response.json().catch(() => null)
  if (response.ok && Array.isArray(body) && body[0]) console.log(`   PASS: recognised as "${body[0].name}" (${body[0].scope})`)
  else console.log(`   FAIL: ${`${response.status} ${body?.code || ''} ${body?.message || ''}`.trim()}`)
}

console.log('\n3. Live API')
const live = await fetch(`${API}/content-metadata`, { headers: { Authorization: `Bearer ${token}` } })
const liveBody = await live.json().catch(() => null)
console.log(`   ${live.ok ? 'PASS' : 'FAIL'}: ${live.status}${live.ok ? `, ${liveBody?.series?.length ?? 0} series, ${liveBody?.destinations?.length ?? 0} destinations` : ` ${liveBody?.error?.code || ''}: ${liveBody?.error?.message || ''}`}`)
