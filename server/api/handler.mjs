// The external API, /api/v1/*: for apps such as ChatGPT (through an MCP connector) to read content ideas and,
// with the person's approval, create and update them. Separate from the website's own /api routes and sign-in:
// it accepts only integration tokens (Authorization: Bearer csk_...), checked by the database on every call.
// See docs/api/README.md and docs/api/openapi.json.
import { supabaseConfig } from '../auth.mjs'
import { destinationsOf } from '../../shared/ideaBank.mjs'
import { localToday } from '../../shared/dates.mjs'
import { ApiError, IDEA_FIELDS, detail, dupKey, metadataValues, summary } from './fields.mjs'
import { accountsNeeded, accountsOfRows, findIdea, ideasOf, listIdeas, parseListQuery, planCreate, planSeries, planUpdate, seriesOfRows, toRows } from './ideas.mjs'
import { accountOut, findAccount, listAccounts, parseAccountQuery, planAccountCreate, planAccountUpdate } from './accounts.mjs'
import { accountLabel, accountPlatformFor, linkPublications } from '../../shared/accounts.mjs'
import { accountAnalyticsOut, accountSnapshotOut, parseAccountSnapshotQuery, planAccountSnapshotCreate, planAccountSnapshotUpdate } from './accountSnapshots.mjs'
import { modeOf, operationOf, sha256, signPreview, verifyCommit } from './preview.mjs'
import { backlogSignature, planRerank } from './backlog.mjs'
import { findSnapshot, parseAnalyticsQuery, planAnalyticsBatch, planAnalyticsCreate, planAnalyticsUpdate, platformAnalyticsOut, snapshotOut } from './analytics.mjs'
import { snapshotCount } from '../../shared/analytics.mjs'
import { draftSetup, listStories } from '../drafts.mjs'
import { articlesOut, parseArticleQuery } from './articles.mjs'

export const MAX_BODY = 256 * 1024
const BEARER = /^Bearer\s+(csk_[A-Za-z0-9_-]{20,100})$/

const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
})
const problem = (status, code, message, details) => reply(status, { error: { code, message, ...(details?.length && { details }) } })

// Database errors (raised by the studio_api_* functions) as API errors. Messages never include SQL or internals.
function fromDatabase(status, body) {
  const code = body?.code || ''
  const message = String(body?.message || '')
  if (status === 404 && code === 'PGRST202') return new ApiError(503, 'not_set_up', 'The API isn’t set up yet: run supabase/studio-api.sql.')
  if (code === 'P0401') return new ApiError(401, 'invalid_credentials', 'The credential is missing, wrong, expired or revoked.')
  if (code === 'P0403') return new ApiError(403, 'forbidden', 'This credential can only read.')
  if (code === 'P0429') return new ApiError(429, 'rate_limited', 'Too many requests. Wait a minute and try again.')
  if (code === 'P0410') return new ApiError(409, 'idempotency_conflict', 'This Idempotency-Key was already used for a different request.')
  if (code === 'P0404') return new ApiError(404, 'not_found', 'No idea with that id or reference.')
  if (code === 'P0409' && message.startsWith('duplicate_account:')) return new ApiError(409, 'duplicate_account', 'An account with that handle is already set up on that platform.')
  if (code === 'P0409' && message.startsWith('duplicate:')) return new ApiError(409, 'duplicate', `An idea with the same title and destination exists${message.slice(10) ? ` (${message.slice(10)})` : ''}. Set allow_duplicate: true to create it anyway.`)
  if (code === 'P0409') return new ApiError(409, 'version_conflict', 'The idea changed since you read it. Get it again and preview the change again.')
  return new ApiError(500, 'server_error', 'Something went wrong on the server.')
}

/** The few database calls the API makes, all through the studio_api_* functions with the integration's token. */
export function apiDatabase({ url, anon }, token, fetchImpl) {
  async function rpc(fn, args) {
    let response
    try {
      response = await fetchImpl(`${url}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_token: token, ...args }),
      })
    } catch {
      throw new ApiError(503, 'unavailable', 'The database couldn’t be reached. Try again shortly.')
    }
    const body = response.status === 204 ? null : await response.json().catch(() => null)
    if (!response.ok) throw fromDatabase(response.status, body)
    return body
  }
  return {
    whoami: async (write) => (await rpc('studio_api_whoami', { p_write: write }))[0],
    read: async () => toRows(await rpc('studio_api_read', {})),
    write: (action, ops, idempotency) => rpc('studio_api_write', { p_action: action, p_ops: ops, p_idem_key: idempotency?.key ?? null, p_idem_hash: idempotency?.hash ?? null }),
  }
}

async function readBody(request) {
  const text = await request.text()
  if (text.length > MAX_BODY) throw new ApiError(413, 'too_large', `Requests can be at most ${MAX_BODY / 1024} KB.`)
  if (!text.trim()) return {}
  try { return JSON.parse(text) } catch { throw new ApiError(400, 'invalid_json', 'The body isn’t valid JSON.') }
}

// Today's date where the studio's owner is, for a new idea's "idea created" date (same as a new idea on the website).
export { localToday }

/**
 * Handles one /api/v1 request. deps (for tests): fetchImpl, now (ms), newId.
 */
export async function handleApi(request, env = {}, deps = {}) {
  const url = new URL(request.url)
  const fetchImpl = deps.fetchImpl || ((...args) => fetch(...args))
  const nowMs = deps.now ? deps.now() : Date.now()
  const newId = deps.newId || (() => crypto.randomUUID())
  try {
    const local = ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.protocol !== 'https:' && !local) throw new ApiError(400, 'https_required', 'Use https.')
    const config = supabaseConfig(env)
    if (!config.url || !config.anon) throw new ApiError(503, 'not_set_up', 'The API isn’t connected to the database.')
    const token = String(request.headers.get('authorization') || '').match(BEARER)?.[1]
    if (!token) throw new ApiError(401, 'invalid_credentials', 'Send an integration token as "Authorization: Bearer csk_...".')
    const db = apiDatabase(config, token, fetchImpl)
    const path = url.pathname.replace(/\/+$/, '')
    const method = request.method

    if (method === 'GET' && path === '/api/v1/content-ideas') {
      const query = parseListQuery(url.searchParams)
      const rows = await db.read()
      const seriesNames = Object.fromEntries(seriesOfRows(rows).map((series) => [series.id, series.name]))
      const page = listIdeas(rows, query, seriesNames)
      return reply(200, { items: page.items.map((row) => summary(row, query.fields)), next_cursor: page.next_cursor, ...(page.total !== undefined && { total: page.total }) })
    }

    const one = path.match(/^\/api\/v1\/content-ideas\/([^/]+)$/)
    if (method === 'GET' && one) {
      const fields = url.searchParams.get('fields')?.split(',').map((name) => name.trim()).filter(Boolean) || null
      const unknown = [...url.searchParams.keys()].filter((key) => key !== 'fields')
      if (unknown.length) throw new ApiError(400, 'invalid_request', 'Only "fields" is supported here.', unknown.map((key) => ({ field: key, code: 'unknown_parameter', message: 'Unknown parameter.' })))
      const rows = await db.read()
      const row = findIdea(rows, decodeURIComponent(one[1]))
      if (!row) throw new ApiError(404, 'not_found', 'No idea with that id or reference.')
      const seriesNames = Object.fromEntries(seriesOfRows(rows).map((series) => [series.id, series.name]))
      if (fields) {
        const allowed = IDEA_FIELDS.map((field) => field.name)
        const wrong = fields.filter((name) => !allowed.includes(name))
        if (wrong.length) throw new ApiError(400, 'invalid_request', `Unknown fields: ${wrong.join(', ')}.`, [{ field: 'fields', code: 'invalid_value', message: `Supported: ${allowed.join(', ')}.` }])
      }
      return reply(200, detail(row, seriesNames, fields, accountsOfRows(rows)))
    }

    if (method === 'GET' && path === '/api/v1/content-metadata') {
      const rows = await db.read()
      return reply(200, { ...metadataValues(), series: seriesOfRows(rows), destinations: destinationsOf(ideasOf(rows).map((row) => row.card)) })
    }

    // An idea's performance analytics: GET .../analytics, POST .../analytics (a new snapshot), PATCH .../analytics/{id}.
    const analytics = path.match(/^\/api\/v1\/content-ideas\/([^/]+)\/analytics(?:\/([^/]+))?$/)
    const timeZone = env.STUDIO_TIMEZONE || 'Asia/Singapore'
    if (method === 'GET' && analytics && !analytics[2]) {
      const query = parseAnalyticsQuery(url.searchParams)
      const rows = await db.read()
      const row = findIdea(rows, decodeURIComponent(analytics[1]))
      if (!row) throw new ApiError(404, 'not_found', 'No idea with that id or reference.')
      const today = localToday(timeZone, new Date(nowMs))
      const platforms = query.platform ? [query.platform] : row.card.platforms
      return reply(200, { id: row.card.id, ref: row.ref, version: row.version, timezone: timeZone, platforms: platforms.map((platform) => platformAnalyticsOut(row.card, platform, today)) })
    }

    // Social media accounts (read): GET /api/v1/accounts and GET /api/v1/accounts/{id}.
    const accountPath = path.match(/^\/api\/v1\/accounts\/([^/]+)$/)
    if (method === 'GET' && path === '/api/v1/accounts') {
      const query = parseAccountQuery(url.searchParams)
      return reply(200, { items: listAccounts(await db.read(), query) })
    }
    if (method === 'GET' && accountPath) {
      if ([...url.searchParams.keys()].length) throw new ApiError(400, 'invalid_request', 'No parameters are supported here.')
      const rows = await db.read()
      const found = findAccount(rows, decodeURIComponent(accountPath[1]))
      if (!found) throw new ApiError(404, 'not_found', 'No account with that id.')
      return reply(200, accountOut(found, rows, { withPublications: true }))
    }

    // An account's analytics snapshots: GET /api/v1/accounts/{id}/snapshots (POST adds one, PATCH .../{snapshot_id} corrects).
    const accountSnapshots = path.match(/^\/api\/v1\/accounts\/([^/]+)\/snapshots(?:\/([^/]+))?$/)
    if (method === 'GET' && accountSnapshots && !accountSnapshots[2]) {
      const query = parseAccountSnapshotQuery(url.searchParams)
      const rows = await db.read()
      const found = findAccount(rows, decodeURIComponent(accountSnapshots[1]))
      if (!found) throw new ApiError(404, 'not_found', 'No account with that id.')
      return reply(200, accountAnalyticsOut(found, query, timeZone))
    }

    // Blog articles in the site repo (read-only): GET /api/v1/blog-articles. The credential is checked first.
    if (method === 'GET' && path === '/api/v1/blog-articles') {
      const query = parseArticleQuery(url.searchParams)
      const rows = await db.read()
      if (!draftSetup(env).read) throw new ApiError(503, 'not_set_up', 'Blog articles aren’t connected yet (the site repo isn’t set up).')
      let stories
      try { stories = await listStories(env, { fetchImpl }) } catch { throw new ApiError(503, 'unavailable', 'The blog articles couldn’t be read from GitHub. Try again shortly.') }
      return reply(200, { timezone: timeZone, items: articlesOut(stories, ideasOf(rows), query) })
    }

    // ---- Writes: always preview first, then commit with the person's approval ----
    // Several snapshots across ideas at once: POST /api/v1/analytics/snapshots.
    const batch = path === '/api/v1/analytics/snapshots'
    // Moving ideas in the backlog: POST /api/v1/backlog/rank.
    const rerankPath = path === '/api/v1/backlog/rank'
    const writes = (method === 'POST' && (path === '/api/v1/content-ideas' || path === '/api/v1/series' || path === '/api/v1/accounts' || batch || rerankPath)) || (method === 'PATCH' && (one || accountPath))
      || (analytics && ((method === 'POST' && !analytics[2]) || (method === 'PATCH' && analytics[2])))
      || (accountSnapshots && ((method === 'POST' && !accountSnapshots[2]) || (method === 'PATCH' && accountSnapshots[2])))
    if (!writes) {
      const known = path === '/api/v1/content-ideas' || path === '/api/v1/series' || path === '/api/v1/content-metadata' || path === '/api/v1/blog-articles' || path === '/api/v1/accounts' || accountPath || accountSnapshots || one || analytics || batch || rerankPath
      throw new ApiError(known ? 405 : 404, known ? 'method_not_allowed' : 'not_found', known ? 'That method isn’t supported here.' : 'Unknown endpoint.')
    }
    const secret = env.STUDIO_API_PREVIEW_SECRET
    if (!secret || secret.length < 32) throw new ApiError(503, 'not_set_up', 'Writing through the API isn’t set up yet (STUDIO_API_PREVIEW_SECRET).')
    const body = await readBody(request)
    const mode = modeOf(body)
    const who = await db.whoami(true)
    const rows = await db.read()
    const nowIso = new Date(nowMs).toISOString()
    const idemKey = request.headers.get('idempotency-key')?.trim() || ''
    if (idemKey && (idemKey.length > 200 || !/^[\x21-\x7e]+$/.test(idemKey))) throw new ApiError(400, 'invalid_request', 'Idempotency-Key must be 1-200 visible characters.')

    // Creating ideas
    if (method === 'POST' && path === '/api/v1/content-ideas') {
      const operation = operationOf('POST', 'content-ideas', body)
      if (mode === 'preview') {
        const plan = planCreate(body, rows, { newId, today: localToday(env.STUDIO_TIMEZONE, new Date(nowMs)), now: nowIso })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, changeIds: plan.changeIds, now: nowMs })
        const blocked = plan.proposals.filter((p) => p.duplicates.length && !p.allowDuplicate)
        return reply(200, {
          mode: 'preview',
          preview_token: preview.token,
          expires_at: preview.expiresAt,
          ideas: plan.proposals.map((p) => ({ change_id: p.change_id, accounts: linkedAccountsOf(p.card, rows), proposed: summary({ card: p.card, ref: null, version: null }, ['title', 'destination', 'series_id', 'platforms', 'phase', 'priority', 'content_types', 'content_pillar', 'footage_status', 'estimated_effort', 'target_post_date', 'has_hooks', 'has_caption', 'has_script', 'has_shot_list']), ...(p.duplicates.length && { possible_duplicates: p.duplicates }) })),
          ...((blocked.length || plan.proposals.some((p) => accountsNeeded(p.card, accountsOfRows(rows)).length)) && { warnings: [
            ...blocked.map((p) => ({ change_id: p.change_id, code: 'possible_duplicate', message: 'Matches an existing idea. Leave it out with "exclude", or set allow_duplicate: true on it and preview again.' })),
            ...plan.proposals.flatMap((p) => accountsNeeded(p.card, accountsOfRows(rows)).map((platform) => ({ change_id: p.change_id, code: 'account_needed', message: `There are several accounts for ${platform}, so none was linked. Send publications[].account_id to pick one (GET /api/v1/accounts lists them).` }))),
          ] }),
          next_step: 'Show this to the person. If they approve, send the same request with "mode": "commit", this preview_token, "user_approved": true and an Idempotency-Key header.',
        })
      }
      if (!idemKey) throw new ApiError(400, 'idempotency_key_required', 'Send an Idempotency-Key header when committing a create, so a retry can’t create it twice.')
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
      const plan = planCreate(body, rows, { newId, today: localToday(env.STUDIO_TIMEZONE, new Date(nowMs)), now: nowIso, exclude: body.exclude || [] })
      if (!plan.kept.length) throw new ApiError(400, 'nothing_to_do', 'Every idea was excluded.')
      const ops = plan.kept.map((p) => ({ op: 'insert', card: p.card, dup_key: dupKey(p.card), allow_duplicate: p.allowDuplicate, fields: Object.keys(Array.isArray(body.ideas) ? body.ideas[Number(p.change_id)] : body).filter((key) => !['mode', 'preview_token', 'user_approved', 'exclude', 'allow_duplicate'].includes(key)) }))
      const hash = await sha256(`${operation}|${JSON.stringify(body.exclude || [])}`)
      const result = await db.write('create_idea', ops, { key: idemKey, hash })
      const created = result.result.map((item, index) => ({ id: item.id, ref: item.ref, title: plan.kept[index].card.title, phase: plan.kept[index].card.phase, created_at: item.created_at, version: item.version }))
      return reply(result.replayed ? 200 : 201, { mode: 'commit', created, ...(result.replayed && { replayed: true }), ...(body.exclude?.length && { excluded: body.exclude }) })
    }

    // Creating a series
    if (method === 'POST' && path === '/api/v1/series') {
      const operation = operationOf('POST', 'series', body)
      const plan = planSeries(body, rows, { newId, now: nowIso })
      if (mode === 'preview') {
        if (plan.existing) return reply(200, { mode: 'preview', existing: plan.existing, message: 'A series with this name already exists; use its id. Nothing to create.' })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, now: nowMs })
        return reply(200, { mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, proposed: { name: plan.card.title }, next_step: 'Commit with the same body plus "mode": "commit", this preview_token, "user_approved": true and an Idempotency-Key header.' })
      }
      if (plan.existing) return reply(200, { mode: 'commit', series: plan.existing, existing: true })
      if (!idemKey) throw new ApiError(400, 'idempotency_key_required', 'Send an Idempotency-Key header when committing.')
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
      const result = await db.write('create_series', [{ op: 'series', card: plan.card, fields: ['name'] }], { key: idemKey, hash: await sha256(operation) })
      const item = result.result[0]
      return reply(item.existing || result.replayed ? 200 : 201, { mode: 'commit', series: { id: item.id, name: plan.card.title }, ...(item.existing && { existing: true }), ...(result.replayed && { replayed: true }) })
    }

    // Reranking the backlog: the whole new order is shown before anything is saved. The preview is tied to the backlog
    // as it was, so a commit after someone reordered (on the website or here) is refused instead of guessing.
    if (rerankPath) {
      const operation = operationOf('POST', 'backlog/rank', body)
      const signature = backlogSignature(rows)
      const plan = planRerank(body, rows)
      const movedOut = plan.moves.map((m) => ({ id: m.row.card.id, ref: m.row.ref, title: m.row.card.title, from: m.from, to: m.to }))
      const orderOut = plan.order.map((item) => ({ position: item.position, id: item.row.card.id, ref: item.row.ref, title: item.row.card.title, previous_position: item.previous, moved: item.moved }))
      if (mode === 'preview') {
        if (!plan.result.changed.length) return reply(200, { mode: 'preview', moves: movedOut, order: orderOut, message: 'Nothing would change: those ideas are already in those positions.' })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, version: signature, now: nowMs })
        return reply(200, {
          mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, moves: movedOut, renumbered: plan.result.changed.length, order: orderOut,
          next_step: 'Show the new order to the person. If they approve, send the same request with "mode": "commit", this preview_token and "user_approved": true.',
        })
      }
      try {
        await verifyCommit(secret, body, { credentialId: who.credential_id, operation, version: signature, now: nowMs })
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'version_conflict') throw error
        // The token is genuine and for this request, but the backlog has changed. If the moves are already in place
        // (a retry of a commit that went through), say so; otherwise someone reordered since the preview.
        if (!plan.result.changed.length) return reply(200, { mode: 'commit', moves: movedOut, order: orderOut, renumbered: 0, unchanged: true, replayed: true })
        throw new ApiError(409, 'version_conflict', 'The backlog was reordered after the preview. Preview the moves again.')
      }
      if (!plan.result.changed.length) return reply(200, { mode: 'commit', moves: movedOut, order: orderOut, renumbered: 0, unchanged: true })
      const versions = new Map(rows.map((row) => [row.card.id, row.version]))
      const ops = plan.result.changed.map((card) => ({ op: 'update', card: { ...card, updated: nowIso }, expected_version: versions.get(card.id), fields: ['rank'] }))
      const result = await db.write('rank_backlog', ops, idemKey ? { key: idemKey, hash: await sha256(operation) } : null)
      return reply(200, { mode: 'commit', moves: movedOut, renumbered: plan.result.changed.length, order: orderOut, ...(result.replayed && { replayed: true }) })
    }

    // Recording a batch of snapshots across ideas: all or nothing, one approval. Each snapshot's id comes from the
    // Idempotency-Key and its position, so a retry finds what the first attempt recorded.
    if (batch) {
      const operation = operationOf('POST', 'analytics/snapshots', body)
      const opts = { now: nowMs, timeZone }
      if (mode === 'preview') {
        const plan = planAnalyticsBatch(body, rows, { ...opts, snapshotIdFor: (index) => `preview_${index}` })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, changeIds: plan.entries.map((e) => e.change_id), now: nowMs })
        return reply(200, {
          mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt,
          snapshots: plan.entries.map((e) => ({ change_id: e.change_id, id: e.row.card.id, ref: e.row.ref, title: e.row.card.title, platform: e.platform, proposed: { ...snapshotOut(e.card, e.platform, e.snapshot), id: null, created_at: null, updated_at: null }, existing_snapshots: snapshotCount(e.row.card, e.platform) })),
          ideas: plan.updates.length,
          next_step: 'Show this to the person. If they approve, send the same request with "mode": "commit", this preview_token, "user_approved": true and an Idempotency-Key header. To leave entries out, add their change_id values to "exclude".',
        })
      }
      if (!idemKey) throw new ApiError(400, 'idempotency_key_required', 'Send an Idempotency-Key header when committing a batch, so a retry can’t record it twice.')
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
      const base = (await sha256(`${who.credential_id}|${idemKey}`)).slice(0, 18)
      const snapshotIdFor = (index) => `snap_${base}${index.toString(36).padStart(4, '0')}`
      // Already recorded by an earlier attempt with this key: return what's there.
      const wanted = body.snapshots.map((_, index) => String(index)).filter((id) => !(body.exclude || []).includes(id))
      const already = wanted.map((changeId) => {
        for (const row of rows) { const found = findSnapshot(row.card, snapshotIdFor(Number(changeId))); if (found) return { changeId, row, ...found } }
        return null
      })
      if (already.length && already.every(Boolean)) {
        return reply(200, { mode: 'commit', recorded: already.map((a) => ({ change_id: a.changeId, id: a.row.card.id, ref: a.row.ref, version: a.row.version, snapshot: snapshotOut(a.row.card, a.platform, a.snapshot) })), replayed: true, ...(body.exclude?.length && { excluded: body.exclude }) })
      }
      const plan = planAnalyticsBatch(body, rows, { ...opts, snapshotIdFor, exclude: body.exclude || [] })
      const ops = plan.updates.map((u) => ({ op: 'update', card: u.card, expected_version: u.row.version, fields: u.platforms.map((p) => `analytics.${p}`) }))
      const result = await db.write('record_analytics_batch', ops, { key: idemKey, hash: await sha256(`${operation}|${JSON.stringify(body.exclude || [])}`) })
      const versions = new Map(result.result.map((item) => [item.id, item.version]))
      return reply(result.replayed ? 200 : 201, {
        mode: 'commit',
        recorded: plan.entries.map((e) => ({ change_id: e.change_id, id: e.row.card.id, ref: e.row.ref, version: versions.get(e.row.card.id) ?? null, snapshot: snapshotOut(e.card, e.platform, e.snapshot) })),
        ...(result.replayed && { replayed: true }), ...(body.exclude?.length && { excluded: body.exclude }),
      })
    }

    // Recording analytics: a new snapshot, or a correction to one. Never touches the idea's other fields, and doesn't
    // need the idea's version: the snapshot is checked against the idea as it is when it's committed.
    if (analytics) {
      const row = findIdea(rows, decodeURIComponent(analytics[1]))
      if (!row) throw new ApiError(404, 'not_found', 'No idea with that id or reference.')
      const opts = { now: nowMs, timeZone }
      if (method === 'POST') {
        const operation = operationOf('POST', `content-ideas/${row.card.id}/analytics`, body)
        if (mode === 'preview') {
          const plan = planAnalyticsCreate(body, row, rows, { ...opts, snapshotId: 'preview' })
          const preview = await signPreview(secret, { credentialId: who.credential_id, operation, now: nowMs })
          return reply(200, {
            mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, id: row.card.id, ref: row.ref, platform: plan.platform,
            proposed: { ...snapshotOut(plan.card, plan.platform, plan.snapshot), id: null, created_at: null, updated_at: null },
            existing_snapshots: snapshotCount(row.card, plan.platform),
            next_step: 'Show this to the person. If they approve, send the same request with "mode": "commit", this preview_token, "user_approved": true and an Idempotency-Key header.',
          })
        }
        if (!idemKey) throw new ApiError(400, 'idempotency_key_required', 'Send an Idempotency-Key header when committing a snapshot, so a retry can’t record it twice.')
        await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
        // The snapshot's id comes from the Idempotency-Key, so a retry finds the snapshot it already made.
        const snapshotId = `snap_${(await sha256(`${who.credential_id}|${idemKey}`)).slice(0, 22)}`
        const done = findSnapshot(row.card, snapshotId)
        if (done) return reply(200, { mode: 'commit', id: row.card.id, ref: row.ref, version: row.version, snapshot: snapshotOut(row.card, done.platform, done.snapshot), replayed: true })
        const plan = planAnalyticsCreate(body, row, rows, { ...opts, snapshotId })
        const result = await db.write('record_analytics', [{ op: 'update', card: plan.card, expected_version: row.version, fields: [`analytics.${plan.platform}`] }], { key: idemKey, hash: await sha256(operation) })
        const item = result.result[0]
        return reply(result.replayed ? 200 : 201, { mode: 'commit', id: item.id, ref: item.ref, version: item.version, snapshot: snapshotOut(plan.card, plan.platform, plan.snapshot), ...(result.replayed && { replayed: true }) })
      }
      const snapshotId = decodeURIComponent(analytics[2])
      const operation = operationOf('PATCH', `content-ideas/${row.card.id}/analytics/${snapshotId}`, body)
      if (mode === 'preview') {
        const plan = planAnalyticsUpdate(body, row, rows, snapshotId, opts)
        if (!plan.changes.length) return reply(200, { mode: 'preview', id: row.card.id, ref: row.ref, snapshot_id: snapshotId, changes: [], message: 'Nothing would change.' })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, now: nowMs })
        return reply(200, {
          mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, id: row.card.id, ref: row.ref, platform: plan.platform, snapshot_id: snapshotId,
          changes: plan.changes, proposed: snapshotOut(plan.card, plan.platform, plan.snapshot),
          next_step: 'Show the changes to the person. If they approve, send the same request with "mode": "commit", this preview_token and "user_approved": true.',
        })
      }
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
      const plan = planAnalyticsUpdate(body, row, rows, snapshotId, opts)
      if (!plan.changes.length) return reply(200, { mode: 'commit', id: row.card.id, ref: row.ref, version: row.version, snapshot: snapshotOut(row.card, plan.platform, plan.snapshot), changed_fields: [], unchanged: true })
      const result = await db.write('correct_analytics', [{ op: 'update', card: plan.card, expected_version: row.version, fields: [`analytics.${plan.platform}`] }], idemKey ? { key: idemKey, hash: await sha256(operation) } : null)
      const item = result.result[0]
      return reply(200, { mode: 'commit', id: item.id, ref: item.ref, version: item.version, snapshot: snapshotOut(plan.card, plan.platform, plan.snapshot), changed_fields: plan.changes.map((change) => change.field), ...(result.replayed && { replayed: true }) })
    }

    // Account snapshots: a new one, or a correction. Checked against the account as it is when committed.
    if (accountSnapshots) {
      const found = findAccount(rows, decodeURIComponent(accountSnapshots[1]))
      if (!found) throw new ApiError(404, 'not_found', 'No account with that id.')
      const opts = { now: nowMs, timeZone }
      if (method === 'POST') {
        const operation = operationOf('POST', `accounts/${found.card.id}/snapshots`, body)
        if (mode === 'preview') {
          const plan = planAccountSnapshotCreate(body, found, { ...opts, snapshotId: 'preview' })
          const preview = await signPreview(secret, { credentialId: who.credential_id, operation, now: nowMs })
          return reply(200, {
            mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, account_id: found.card.id,
            proposed: { ...accountSnapshotOut(plan.card, plan.snapshot), id: null, created_at: null, updated_at: null },
            existing_snapshots: (found.card.snapshots || []).length,
            next_step: 'Show this to the person. If they approve, send the same request with "mode": "commit", this preview_token, "user_approved": true and an Idempotency-Key header.',
          })
        }
        if (!idemKey) throw new ApiError(400, 'idempotency_key_required', 'Send an Idempotency-Key header when committing a snapshot, so a retry can’t record it twice.')
        await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
        // The snapshot's id comes from the Idempotency-Key, so a retry finds the snapshot it already made.
        const snapshotId = `asnap_${(await sha256(`${who.credential_id}|${idemKey}`)).slice(0, 22)}`
        const done = (found.card.snapshots || []).find((item) => item.id === snapshotId)
        if (done) return reply(200, { mode: 'commit', account_id: found.card.id, version: found.version, snapshot: accountSnapshotOut(found.card, done), replayed: true })
        const plan = planAccountSnapshotCreate(body, found, { ...opts, snapshotId })
        const result = await db.write('record_account_snapshot', [{ op: 'update', card: plan.card, expected_version: found.version, fields: ['snapshots'] }], { key: idemKey, hash: await sha256(operation) })
        return reply(result.replayed ? 200 : 201, { mode: 'commit', account_id: found.card.id, version: result.result[0].version, snapshot: accountSnapshotOut(plan.card, plan.snapshot), ...(result.replayed && { replayed: true }) })
      }
      const snapshotId = decodeURIComponent(accountSnapshots[2])
      const operation = operationOf('PATCH', `accounts/${found.card.id}/snapshots/${snapshotId}`, body)
      if (mode === 'preview') {
        const plan = planAccountSnapshotUpdate(body, found, snapshotId, opts)
        if (!plan.changes.length) return reply(200, { mode: 'preview', account_id: found.card.id, snapshot_id: snapshotId, changes: [], message: 'Nothing would change.' })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, now: nowMs })
        return reply(200, {
          mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, account_id: found.card.id, snapshot_id: snapshotId,
          changes: plan.changes, proposed: accountSnapshotOut(plan.card, plan.snapshot),
          next_step: 'Show the changes to the person. If they approve, send the same request with "mode": "commit", this preview_token and "user_approved": true.',
        })
      }
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
      const plan = planAccountSnapshotUpdate(body, found, snapshotId, opts)
      if (!plan.changes.length) return reply(200, { mode: 'commit', account_id: found.card.id, version: found.version, snapshot: accountSnapshotOut(found.card, plan.snapshot), changed_fields: [], unchanged: true })
      const result = await db.write('correct_account_snapshot', [{ op: 'update', card: plan.card, expected_version: found.version, fields: ['snapshots'] }], idemKey ? { key: idemKey, hash: await sha256(operation) } : null)
      return reply(200, { mode: 'commit', account_id: found.card.id, version: result.result[0].version, snapshot: accountSnapshotOut(plan.card, plan.snapshot), changed_fields: plan.changes.map((change) => change.field), ...(result.replayed && { replayed: true }) })
    }

    // Adding an account (optionally linking the platform's existing publications in the same approval)
    if (method === 'POST' && path === '/api/v1/accounts') {
      const operation = operationOf('POST', 'accounts', body)
      if (mode === 'preview') {
        const plan = planAccountCreate(body, rows, { newId, now: nowIso })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, changeIds: plan.changeIds, now: nowMs })
        const unlinked = plan.first && !plan.links.length ? linkCandidates(rows, plan.card.platform) : 0
        return reply(200, {
          mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt,
          account: { platform: plan.card.platform, handle: plan.card.handle, display_name: plan.card.displayName || null, profile_url: plan.card.profileUrl || null },
          first_for_platform: plan.first,
          links: plan.links.map((item) => ({ change_id: item.change_id, idea_id: item.idea.id, ref: rows.find((r) => r.card.id === item.idea.id)?.ref || null, title: item.idea.title, platform: item.platform })),
          ...(unlinked && { warnings: [{ code: 'existing_publications', message: `${unlinked} existing publication(s) on this platform aren't linked to an account. To link them to this account too, preview again with "link_existing_publications": true and show the person the list.` }] }),
          next_step: 'Show this to the person (the account, and every publication it would be linked to). If they approve, send the same request with "mode": "commit", this preview_token, "user_approved": true and an Idempotency-Key header; leave out a link with "exclude": ["change_id"].',
        })
      }
      if (!idemKey) throw new ApiError(400, 'idempotency_key_required', 'Send an Idempotency-Key header when committing, so a retry can’t add the account twice.')
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, now: nowMs })
      const hash = await sha256(`${operation}|${JSON.stringify(body.exclude || [])}`)
      const plan = planAccountCreate(body, rows, { newId, now: nowIso, exclude: body.exclude || [], checkTaken: false })
      const versions = new Map(rows.map((r) => [r.card.id, r.version]))
      const ideaOps = linkPublications(plan.kept.map((item) => ({ card: item.idea, platform: item.platform })), plan.card.id)
        .map((card) => ({ op: 'update', card: { ...card, updated: nowIso }, expected_version: versions.get(card.id), fields: plan.kept.filter((item) => item.idea.id === card.id).map((item) => `publications.${item.platform}.account`) }))
      const result = await db.write('create_account', [{ op: 'account', card: plan.card, fields: Object.keys(body).filter((key) => !['mode', 'preview_token', 'user_approved', 'exclude'].includes(key)) }, ...ideaOps], { key: idemKey, hash })
      return reply(result.replayed ? 200 : 201, accountCommitReply(result.result, result.replayed, plan))
    }

    // Editing or archiving an account
    if (method === 'PATCH' && accountPath) {
      const found = findAccount(rows, decodeURIComponent(accountPath[1]))
      if (!found) throw new ApiError(404, 'not_found', 'No account with that id.')
      const operation = operationOf('PATCH', `accounts/${found.card.id}`, body)
      const stale = Number.isInteger(body.expected_version) && body.expected_version !== found.version
      const conflict = () => new ApiError(409, 'version_conflict', `The account is now at version ${found.version} (you sent ${body.expected_version}). Get it again before changing it.`)
      const hash = await sha256(`${operation}|${JSON.stringify(body.exclude || [])}`)
      const commitReply = (item, replayed) => reply(200, { mode: 'commit', id: item.id, changed_fields: item.fields || [], updated_at: item.updated_at, version: item.version, ...(replayed && { replayed: true }) })
      if (mode === 'preview') {
        if (stale) throw conflict()
        const plan = planAccountUpdate(body, found, rows, { now: nowIso })
        if (!plan.changes.length) return reply(200, { mode: 'preview', id: found.card.id, version: found.version, changes: [], message: 'Nothing would change.' })
        const preview = await signPreview(secret, { credentialId: who.credential_id, operation, version: found.version, changeIds: plan.changeIds, now: nowMs })
        return reply(200, {
          mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, id: found.card.id, version: found.version, changes: plan.changes,
          next_step: 'Show the changes to the person. If they approve, send the same request with "mode": "commit", this preview_token and "user_approved": true.',
        })
      }
      await verifyCommit(secret, body, { credentialId: who.credential_id, operation, version: body.expected_version, now: nowMs })
      if (stale) {
        if (!idemKey) throw conflict()
        const replay = await db.write('update_account', [{ op: 'update', card: found.card, expected_version: body.expected_version, fields: [] }], { key: idemKey, hash })
        return commitReply(replay.result[0], true)
      }
      const plan = planAccountUpdate(body, found, rows, { now: nowIso, exclude: body.exclude || [] })
      if (!plan.changes.length) throw new ApiError(400, 'nothing_to_do', 'Nothing would change.')
      const result = await db.write('update_account', [{ op: 'update', card: plan.card, expected_version: body.expected_version, fields: plan.changes.map((change) => change.field) }], idemKey ? { key: idemKey, hash } : null)
      return commitReply(result.result[0], result.replayed)
    }

    // Updating an idea
    const row = findIdea(rows, decodeURIComponent(one[1]))
    if (!row) throw new ApiError(404, 'not_found', 'No idea with that id or reference.')
    const operation = operationOf('PATCH', `content-ideas/${row.card.id}`, body)
    const stale = Number.isInteger(body.expected_version) && body.expected_version !== row.version
    const conflict = () => new ApiError(409, 'version_conflict', `The idea is now at version ${row.version} (you sent ${body.expected_version}). Get it again before changing it.`)
    if (mode === 'preview') {
      if (stale) throw conflict()
      const plan = planUpdate(body, row, rows, { newId, now: nowIso, today: localToday(env.STUDIO_TIMEZONE, new Date(nowMs)) })
      if (!plan.changes.length) return reply(200, { mode: 'preview', id: row.card.id, ref: row.ref, version: row.version, changes: [], ...(plan.skipped.length && { skipped: plan.skipped }), message: 'Nothing would change.' })
      const preview = await signPreview(secret, { credentialId: who.credential_id, operation, version: row.version, changeIds: plan.changeIds, now: nowMs })
      return reply(200, {
        mode: 'preview', preview_token: preview.token, expires_at: preview.expiresAt, id: row.card.id, ref: row.ref, version: row.version,
        changes: plan.changes, ...(plan.skipped.length && { skipped: plan.skipped }),
        ...(accountsNeeded(plan.card, accountsOfRows(rows)).length && { warnings: accountsNeeded(plan.card, accountsOfRows(rows)).map((platform) => ({ code: 'account_needed', platform, message: `${platform} isn't linked to an account and there are several that fit. Send publications[].account_id to pick one.` })) }),
        next_step: 'Show the changes to the person (especially any replaces_creative_content). If they approve, send the same request with "mode": "commit", this preview_token and "user_approved": true; leave out any change with "exclude": ["change_id"].',
      })
    }
    // The preview was signed for the version the request names; whether that's still current is checked below and,
    // atomically, by the database.
    await verifyCommit(secret, body, { credentialId: who.credential_id, operation, version: body.expected_version, now: nowMs })
    const hash = await sha256(`${operation}|${JSON.stringify(body.exclude || [])}`)
    const commitReply = (item, replayed) => reply(200, { mode: 'commit', id: item.id, ref: item.ref, changed_fields: item.fields || [], updated_at: item.updated_at, version: item.version, ...(replayed && { replayed: true }) })
    if (stale) {
      // A retry of an update that already went through returns its first result; anything else is a real conflict.
      if (!idemKey) throw conflict()
      const replay = await db.write('update_idea', [{ op: 'update', card: row.card, expected_version: body.expected_version, fields: [] }], { key: idemKey, hash })
      return commitReply(replay.result[0], true)
    }
    const plan = planUpdate(body, row, rows, { newId, now: nowIso, today: localToday(env.STUDIO_TIMEZONE, new Date(nowMs)), exclude: body.exclude || [] })
    if (!plan.changes.length) throw new ApiError(400, 'nothing_to_do', 'Nothing would change.')
    const fields = [...new Set(plan.changes.map((change) => change.field))]
    const result = await db.write('update_idea', [{ op: 'update', card: plan.card, expected_version: body.expected_version, fields }], idemKey ? { key: idemKey, hash } : null)
    return commitReply(result.result[0], result.replayed)
  } catch (error) {
    if (error instanceof ApiError) return problem(error.status, error.code, error.message, error.details)
    return problem(500, 'server_error', 'Something went wrong on the server.')
  }
}

// The accounts an idea's publications are linked to, for a create preview: [{ platform, account_id, account_handle }].
function linkedAccountsOf(card, rows) {
  const accounts = accountsOfRows(rows)
  return card.platforms.filter((platform) => card.publications?.[platform]?.account).map((platform) => {
    const account = accounts.find((one) => one.id === card.publications[platform].account)
    return { platform, account_id: account.id, account_handle: account.handle }
  })
}

// How many publications on a platform aren't linked to an account yet.
function linkCandidates(rows, platform) {
  return ideasOf(rows).flatMap((row) => row.card.platforms.filter((id) => accountPlatformFor(id) === platform && !row.card.publications?.[id]?.account)).length
}

// What committing a new account returns. result: the database's list (the account first, then each linked idea).
function accountCommitReply(result, replayed, plan = null) {
  const [account, ...ideas] = result
  return {
    mode: 'commit',
    account: { id: account.id, version: account.version, created_at: account.created_at, ...(plan && { platform: plan.card.platform, handle: plan.card.handle, label: accountLabel(plan.card) }) },
    linked_ideas: ideas.map((item) => ({ id: item.id, ref: item.ref, version: item.version, fields: item.fields || [] })),
    ...(replayed && { replayed: true }),
    ...(plan?.kept && plan.links.length > plan.kept.length && { excluded: plan.links.filter((item) => !plan.kept.includes(item)).map((item) => item.change_id) }),
  }
}
