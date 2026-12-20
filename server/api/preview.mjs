// Preview and commit. Every write is sent twice: first with "mode": "preview", which changes nothing and returns what
// would happen plus a preview_token; then, after the person has approved it, the same request with
// "mode": "commit", the preview_token and "user_approved": true. The token is signed (HMAC-SHA256) with a server
// secret and records who asked, a fingerprint of the exact request, the idea's version at the time, which changes
// it contained, and when it expires. Nothing is stored: a token that doesn't match is simply refused.
import { ApiError } from './fields.mjs'

export const PREVIEW_MINUTES = 15
const CONTROL = ['mode', 'preview_token', 'user_approved', 'exclude']
const encoder = new TextEncoder()

/** JSON with keys sorted, so the same request always gives the same text. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value ?? null)
}

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))

export async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(await crypto.subtle.sign('HMAC', key, encoder.encode(text)))
}
// Compares without leaking where two strings first differ.
function same(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** The request itself, without the preview/commit controls: this is what must be the same at preview and commit. */
export const operationOf = (method, target, body) => canonical({ method, target, body: Object.fromEntries(Object.entries(body || {}).filter(([key]) => !CONTROL.includes(key))) })

/** Which mode a write is in. Anything other than an explicit commit is a preview, so nothing is changed by accident. */
export function modeOf(body) {
  if (body?.mode === undefined || body.mode === 'preview') return 'preview'
  if (body.mode === 'commit') return 'commit'
  throw new ApiError(400, 'invalid_request', 'mode must be "preview" or "commit".', [{ field: 'mode', code: 'invalid_value', message: 'Use "preview" first, then "commit".' }])
}

export async function signPreview(secret, { credentialId, operation, version = null, changeIds = [], now = Date.now() }) {
  const exp = Math.floor(now / 1000) + PREVIEW_MINUTES * 60
  const payload = b64url(encoder.encode(JSON.stringify({ c: credentialId, h: await sha256(operation), v: version, x: changeIds, e: exp })))
  return { token: `${payload}.${await hmac(secret, payload)}`, expiresAt: new Date(exp * 1000).toISOString() }
}

/**
 * Checks a commit against its preview. Throws ApiError (400 or 409) if the person's approval is missing, the token
 * is damaged, expired, from another credential or for a different request, the idea has changed since, or the
 * commit excludes something that wasn't in the preview. Returns the change ids that were previewed.
 */
export async function verifyCommit(secret, body, { credentialId, operation, version = null, now = Date.now() }) {
  if (body.user_approved !== true) {
    throw new ApiError(400, 'approval_required', 'Show the preview to the person and send "user_approved": true only after they approve it.', [{ field: 'user_approved', code: 'required', message: 'Must be true, and only after the person approved the preview.' }])
  }
  const token = typeof body.preview_token === 'string' ? body.preview_token : ''
  const [payload, signature] = token.split('.')
  if (!payload || !signature || !same(signature, await hmac(secret, payload))) throw new ApiError(400, 'invalid_preview', 'The preview_token is missing or not valid. Preview the change again.')
  let claims
  try { claims = JSON.parse(new TextDecoder().decode(fromB64url(payload))) } catch { throw new ApiError(400, 'invalid_preview', 'The preview_token is not valid. Preview the change again.') }
  if (claims.e * 1000 < now) throw new ApiError(400, 'preview_expired', `Previews last ${PREVIEW_MINUTES} minutes. Preview the change again.`)
  if (claims.c !== credentialId) throw new ApiError(400, 'invalid_preview', 'This preview was made with a different credential.')
  if (claims.h !== await sha256(operation)) throw new ApiError(400, 'preview_mismatch', 'The request is different from the one that was previewed. Preview it again.')
  if (claims.v !== version) throw new ApiError(409, 'version_conflict', 'The idea changed after the preview. Get it again and preview the change again.')
  const exclude = body.exclude ?? []
  if (!Array.isArray(exclude) || exclude.some((id) => typeof id !== 'string' || !claims.x.includes(id))) {
    throw new ApiError(400, 'invalid_request', 'exclude can only list change_id values from the preview.', [{ field: 'exclude', code: 'invalid_value', message: `Allowed: ${claims.x.join(', ') || 'none'}.` }])
  }
  return claims.x
}
