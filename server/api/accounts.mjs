// Social media accounts through the API: listing, reading, adding, editing and archiving (shared/accounts.mjs has
// the rules, the same ones the website uses). Plain functions over the loaded rows; nothing here talks to the database.
import {
  ACCOUNT_PLATFORM_IDS, DISPLAY_NAME_MAX, PROFILE_URL_MAX, accountProblem, accountsOn, cleanHandle, handleKey, isProfileUrl,
  publicationsOfAccount, unlinkedPublications,
} from '../../shared/accounts.mjs'
import { ApiError, fieldError } from './fields.mjs'
import { PLATFORMS } from '../../shared/plannerFields.mjs'

const PLATFORM_ORDER = PLATFORMS.map((platform) => platform.id)

const CONTROL = ['mode', 'preview_token', 'user_approved', 'exclude']
export const ACCOUNT_STATUSES = ['active', 'archived']

export const accountRowsOf = (rows) => rows.filter((row) => row.card.kind === 'account')
const cardsOf = (rows) => rows.map((row) => row.card)
const refOf = (rows, id) => rows.find((row) => row.card.id === id)?.ref || null

/** Finds an account by id. */
export const findAccount = (rows, id) => accountRowsOf(rows).find((row) => row.card.id === String(id || '').trim()) || null

/** An account as the API returns it. */
export function accountOut(row, rows, { withPublications = false } = {}) {
  const account = row.card
  const linked = publicationsOfAccount(cardsOf(rows), account.id)
  return {
    id: account.id,
    platform: account.platform,
    handle: account.handle,
    display_name: account.displayName || null,
    profile_url: account.profileUrl || null,
    status: account.archived ? 'archived' : 'active',
    archived_at: account.archived ? account.archivedAt || null : null,
    linked_publications: linked.length,
    snapshot_count: (account.snapshots || []).length,
    last_captured_at: account.snapshots?.length ? account.snapshots[account.snapshots.length - 1].capturedAt : null,
    version: row.version,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    ...(withPublications && {
      publications: linked.map(({ card, platform, record }) => ({
        idea_id: card.id, ref: refOf(rows, card.id), title: card.title, platform, status: record.status,
        published_date: record.status === 'posted' ? record.date || null : null,
      })),
    }),
  }
}

/** The list's query: platform and status filters (comma-separated). */
export function parseAccountQuery(params) {
  const details = []
  for (const key of params.keys()) if (!['platform', 'status'].includes(key)) details.push(fieldError(key, 'unknown_parameter', 'Supported: platform, status.'))
  const list = (key, allowed) => {
    const raw = params.get(key)
    if (raw === null) return null
    const values = raw.split(',').map((value) => value.trim()).filter(Boolean)
    if (!values.length || values.some((value) => !allowed.includes(value))) details.push(fieldError(key, 'invalid_value', `Use one or more of: ${allowed.join(', ')}.`))
    return values
  }
  const query = { platforms: list('platform', ACCOUNT_PLATFORM_IDS), statuses: list('status', ACCOUNT_STATUSES) }
  if (details.length) throw new ApiError(400, 'invalid_request', 'Some parameters aren’t valid.', details)
  return query
}

/** Accounts by platform (Instagram, TikTok, YouTube), active first, then by handle. */
export function listAccounts(rows, { platforms = null, statuses = null } = {}) {
  const cards = cardsOf(rows)
  return ACCOUNT_PLATFORM_IDS.filter((platform) => !platforms || platforms.includes(platform))
    .flatMap((platform) => accountsOn(cards, platform))
    .filter((account) => !statuses || statuses.includes(account.archived ? 'archived' : 'active'))
    .map((account) => accountOut(rows.find((row) => row.card.id === account.id), rows))
}

function checkKeys(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send the account as a JSON object.')
  return Object.keys(body).filter((key) => !allowed.includes(key) && !CONTROL.includes(key)).map((key) => fieldError(key, 'unknown_field', `Supported: ${allowed.join(', ')}.`))
}

function readOptional(body, errors) {
  const out = {}
  if ('display_name' in body) {
    if (body.display_name === null) out.displayName = ''
    else if (typeof body.display_name !== 'string') errors.push(fieldError('display_name', 'invalid_type', 'display_name must be text, or null.'))
    else if (body.display_name.trim().length > DISPLAY_NAME_MAX) errors.push(fieldError('display_name', 'too_long', `At most ${DISPLAY_NAME_MAX} characters.`))
    else out.displayName = body.display_name.trim()
  }
  if ('profile_url' in body) {
    const url = typeof body.profile_url === 'string' ? body.profile_url.trim() : body.profile_url
    if (url === null || url === '') out.profileUrl = ''
    else if (!isProfileUrl(url)) errors.push(fieldError('profile_url', 'invalid_url', `profile_url must be a web address starting with https:// (at most ${PROFILE_URL_MAX} characters), or null.`))
    else out.profileUrl = url
  }
  return out
}

/**
 * A new account. With link_existing_publications: true (only for the first account on its platform), the
 * publications on that platform that aren't linked to an account yet are linked to it in the same approval; the
 * preview lists each one. Returns { card, links: [{ change_id, idea card, platform }] }.
 */
// checkTaken: false when committing, so a retry of a create that went through reaches the database, which returns the
// first result for its Idempotency-Key (and refuses a real duplicate on its own).
export function planAccountCreate(body, rows, { newId, now, exclude = [], checkTaken = true }) {
  const errors = checkKeys(body, ['platform', 'handle', 'display_name', 'profile_url', 'link_existing_publications'])
  const cards = cardsOf(rows)
  if (!('platform' in body)) errors.push(fieldError('platform', 'required', `platform is required: ${ACCOUNT_PLATFORM_IDS.join(', ')}.`))
  else if (!ACCOUNT_PLATFORM_IDS.includes(body.platform)) errors.push(fieldError('platform', 'invalid_value', `platform must be one of: ${ACCOUNT_PLATFORM_IDS.join(', ')}.`))
  if (!('handle' in body) || typeof body.handle !== 'string') errors.push(fieldError('handle', 'required', 'handle is required (with or without the @).'))
  else if (ACCOUNT_PLATFORM_IDS.includes(body.platform)) {
    const problem = accountProblem(cards, { platform: body.platform, handle: body.handle })
    const taken = accountsOn(cards, body.platform).some((account) => handleKey(account.handle) === handleKey(cleanHandle(body.handle)))
    if (problem && taken && checkTaken) throw new ApiError(409, 'duplicate_account', problem, [fieldError('handle', 'duplicate_account', problem)])
    if (problem && !taken) errors.push(fieldError('handle', 'invalid_value', problem))
  }
  const optional = readOptional(body, errors)
  const link = body.link_existing_publications
  if (link !== undefined && typeof link !== 'boolean') errors.push(fieldError('link_existing_publications', 'invalid_type', 'Must be true or false.'))
  const first = ACCOUNT_PLATFORM_IDS.includes(body.platform) && accountsOn(cards, body.platform).length === 0
  if (link === true && ACCOUNT_PLATFORM_IDS.includes(body.platform) && !first && checkTaken) {
    errors.push(fieldError('link_existing_publications', 'not_first_account', 'Only the first account on a platform can take over its existing publications. Link others one at a time with PATCH /api/v1/content-ideas/{id} (publications[].account_id).'))
  }
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The account isn’t valid.', errors)
  const handle = cleanHandle(body.handle)
  const card = { id: newId(), kind: 'account', title: handle, platform: body.platform, handle, displayName: optional.displayName || '', profileUrl: optional.profileUrl || '', archived: false, archivedAt: '', notes: '', priority: 'medium', created: now, updated: now }
  const links = link === true
    ? unlinkedPublications(cards, body.platform).map(({ card: idea, platform }) => ({ change_id: `link.${refOf(rows, idea.id) || idea.id}.${platform}`, ref: refOf(rows, idea.id) || '', idea, platform }))
      // By reference (IDEA-001 first), then platform order, so the preview always lists them the same way.
      .sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }) || PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))
    : []
  return { card, first, links, kept: links.filter((item) => !exclude.includes(item.change_id)), changeIds: links.map((item) => item.change_id) }
}

/** An edit: handle, display_name, profile_url, archived. The platform can't change. Returns { card, changes }. */
export function planAccountUpdate(body, row, rows, { now, exclude = [] }) {
  const errors = checkKeys(body, ['expected_version', 'handle', 'display_name', 'profile_url', 'archived', 'platform'])
  if (!Number.isInteger(body.expected_version)) errors.push(fieldError('expected_version', 'required', 'Send the version you last read (GET the account to see it).'))
  if ('platform' in body && body.platform !== row.card.platform) errors.push(fieldError('platform', 'not_changeable', 'An account’s platform can’t be changed. Add a new account instead.'))
  const before = row.card
  const card = { ...before }
  if ('handle' in body) {
    if (typeof body.handle !== 'string') errors.push(fieldError('handle', 'invalid_type', 'handle must be text.'))
    else {
      const problem = accountProblem(cardsOf(rows), { platform: before.platform, handle: body.handle, id: before.id })
      if (problem) {
        const taken = accountsOn(cardsOf(rows), before.platform).some((account) => account.id !== before.id && handleKey(account.handle) === handleKey(cleanHandle(body.handle)))
        if (taken) throw new ApiError(409, 'duplicate_account', problem, [fieldError('handle', 'duplicate_account', problem)])
        errors.push(fieldError('handle', 'invalid_value', problem))
      } else { card.handle = cleanHandle(body.handle); card.title = card.handle }
    }
  }
  Object.assign(card, readOptional(body, errors))
  if ('archived' in body) {
    if (typeof body.archived !== 'boolean') errors.push(fieldError('archived', 'invalid_type', 'archived must be true or false.'))
    else if (body.archived !== before.archived) { card.archived = body.archived; card.archivedAt = body.archived ? now : '' }
  }
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The change isn’t valid.', errors)
  const changes = []
  const fields = [['handle', 'handle'], ['display_name', 'displayName'], ['profile_url', 'profileUrl'], ['archived', 'archived']]
  for (const [name, key] of fields) {
    if (exclude.includes(name) || card[key] === before[key]) { card[key] = before[key]; if (key === 'handle') card.title = before.title; if (key === 'archived') card.archivedAt = before.archivedAt; continue }
    changes.push({ change_id: name, field: name, action: 'replace', current: before[key] === '' ? null : before[key], proposed: card[key] === '' ? null : card[key],
      ...(name === 'handle' && { reason: 'linked publications stay linked: they use the account id, not the handle' }) })
  }
  card.updated = now
  return { card, changes, changeIds: changes.map((change) => change.change_id) }
}
