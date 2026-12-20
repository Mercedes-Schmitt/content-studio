// Test-only: a throwaway Postgres (PGlite, in memory) set up like Supabase, with the studio's real SQL files loaded,
// plus a fetch() that answers the Supabase REST calls the studio makes (/rest/v1/rpc/<function>). Every call runs
// as the role Supabase would use (anon for the API's public key, authenticated for a signed-in user), so row level
// security and the functions' own checks are exercised for real. Never touches a real database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const SQL_DIR = new URL('../../supabase/', import.meta.url)
export const ANON_KEY = 'test-anon-key'
export const SUPABASE_URL = 'https://test.supabase.local'

// What Supabase has before any of the studio's SQL runs: the auth schema, the two API roles, and its default
// grants (new tables and functions in public are open to anon/authenticated unless revoked, which is why the
// studio's SQL revokes them).
const SUPABASE_BASE = `
  create schema extensions;
  create extension pgcrypto schema extensions;
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth, extensions to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`

export async function createFakeSupabase({ files = ['studio.sql', 'studio-api.sql'], before = '' } = {}) {
  const db = await PGlite.create({ extensions: { pgcrypto } })
  await db.exec(SUPABASE_BASE)
  for (const file of files) {
    await db.exec(readFileSync(new URL(file, SQL_DIR), 'utf8'))
    if (file === 'studio.sql' && before) await db.exec(before) // data that existed before the API migration
  }

  const signatures = new Map()
  async function call(fn, args, { role, sub }) {
    if (!signatures.has(fn)) {
      const found = await db.query(
        'select proretset, prorettype::regtype::text as type from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = $1 and proname = $2',
        ['public', fn],
      )
      if (!found.rows.length) return { status: 404, body: { code: 'PGRST202', message: `Could not find the function public.${fn}` } }
      signatures.set(fn, found.rows[0])
    }
    const { proretset, type } = signatures.get(fn)
    const names = Object.keys(args)
    const params = names.map((name) => (args[name] !== null && typeof args[name] === 'object' ? JSON.stringify(args[name]) : args[name]))
    const callSql = `public.${fn}(${names.map((name, i) => `${name} => $${i + 1}`).join(', ')})`
    try {
      return await db.transaction(async (tx) => {
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [sub || ''])
        await tx.exec(`set local role ${role}`)
        if (proretset) return { status: 200, body: (await tx.query(`select * from ${callSql}`, params)).rows }
        const row = (await tx.query(`select ${callSql} as v`, params)).rows[0]
        return type === 'void' ? { status: 204, body: null } : { status: 200, body: row.v }
      })
    } catch (error) {
      return { status: error.code === '42501' ? 403 : 400, body: { code: error.code || 'XX000', message: error.message } }
    }
  }

  // fetch(): the anon key runs as anon; "Bearer user:<uuid>" runs as that signed-in user.
  const calls = []
  async function fetchImpl(input, init = {}) {
    const url = new URL(String(input))
    const match = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/)
    if (url.origin !== SUPABASE_URL || !match || (init.method || 'GET') !== 'POST') {
      return new Response('{"message":"not supported by the fake"}', { status: 501 })
    }
    const headers = new Headers(init.headers)
    if (headers.get('apikey') !== ANON_KEY) return new Response('{"message":"bad key"}', { status: 401 })
    const bearer = String(headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const who = bearer.startsWith('user:') ? { role: 'authenticated', sub: bearer.slice(5) } : { role: 'anon', sub: '' }
    calls.push(match[1])
    const result = await call(match[1], init.body ? JSON.parse(init.body) : {}, who)
    return new Response(result.body === null ? null : JSON.stringify(result.body), { status: result.status, headers: { 'Content-Type': 'application/json' } })
  }

  // Setup helpers, run as the database owner (like the Supabase SQL editor).
  async function addUser(email, { admin = false } = {}) {
    const id = crypto.randomUUID()
    await db.query('insert into auth.users (id, email) values ($1, $2)', [id, email])
    if (admin) await db.query('insert into public.studio_admins (user_id) values ($1)', [id])
    return id
  }
  const addAdmin = (email) => addUser(email, { admin: true })
  async function issueToken(email, scope = 'write', days = 90, name = 'Test integration') {
    return (await db.query('select * from public.studio_api_create_credential($1, $2, $3, $4)', [email, name, scope, days])).rows[0]
  }
  const sql = (text, params) => db.query(text, params)

  return { db, fetchImpl, calls, addUser, addAdmin, issueToken, sql, env: { SUPABASE_URL, SUPABASE_ANON_KEY: ANON_KEY, STUDIO_API_PREVIEW_SECRET: 'test-preview-secret-0123456789abcdef' } }
}
