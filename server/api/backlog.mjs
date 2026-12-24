// Backlog ranking through the API: move one or more ideas to positions in the active backlog (ideas not yet posted on
// all their platforms), with a preview of the whole new order before anything is saved. Ranks are the same numbers the
// website shows (rankNumbers in shared/ideaBank.mjs).
import { inBacklog, rankOrder, rerank } from '../../shared/ideaBank.mjs'
import { ApiError, fieldError } from './fields.mjs'
import { findIdea } from './ideas.mjs'

export const MOVES_MAX = 50
const CONTROL = ['mode', 'preview_token', 'user_approved']

/** A fingerprint of the backlog's order, so a commit can tell the backlog changed since its preview. */
export const backlogSignature = (rows) => rankOrder(rows.filter((row) => row.card.kind === 'content').map((row) => row.card).filter(inBacklog)).map((card) => card.id).join(',')

/**
 * body: { moves: [{ idea, position }] }. idea: id or reference (IDEA-012); position: 1 = top of the backlog.
 * Returns { moves: [{ row, from, to }], result (from rerank), order: [{ position, row, previous, moved }] }.
 */
export function planRerank(body, rows) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_request', 'Send { "moves": [{ "idea": "IDEA-012", "position": 1 }] }.')
  const errors = []
  for (const key of Object.keys(body)) if (key !== 'moves' && !CONTROL.includes(key)) errors.push(fieldError(key, 'unknown_field', 'Unknown field. Send "moves".'))
  if (!Array.isArray(body.moves) || !body.moves.length) errors.push(fieldError('moves', 'required', 'moves must be a list of 1 or more { idea, position }.'))
  else if (body.moves.length > MOVES_MAX) errors.push(fieldError('moves', 'too_many', `Send at most ${MOVES_MAX} moves at a time.`))
  if (errors.length) throw new ApiError(400, 'validation_failed', 'The request isn’t valid.', errors)

  const backlog = rankOrder(rows.filter((row) => row.card.kind === 'content').map((row) => row.card).filter(inBacklog))
  const positionOf = new Map(backlog.map((card, index) => [card.id, index + 1]))
  const rowOf = new Map(rows.map((row) => [row.card.id, row]))
  const seenIdeas = new Map()
  const seenPositions = new Map()
  const moves = []
  let posted = 0
  body.moves.forEach((move, index) => {
    const at = (field) => `moves[${index}].${field}`
    if (!move || typeof move !== 'object' || Array.isArray(move)) { errors.push(fieldError(`moves[${index}]`, 'invalid_type', 'Each move is { "idea": ..., "position": ... }.')); return }
    for (const key of Object.keys(move)) if (!['idea', 'position'].includes(key)) errors.push(fieldError(at(key), 'unknown_field', 'Each move has only "idea" and "position".'))
    const row = findIdea(rows, move.idea)
    if (!row) errors.push(fieldError(at('idea'), move.idea === undefined ? 'required' : 'not_found', 'Send the idea’s id or reference (e.g. IDEA-012).'))
    else if (!positionOf.has(row.card.id)) { posted += 1; errors.push(fieldError(at('idea'), 'not_in_backlog', `${row.ref || 'This idea'} is posted on all its platforms, so it isn’t in the backlog ranking.`)) }
    else if (seenIdeas.has(row.card.id)) errors.push(fieldError(at('idea'), 'duplicate', `${row.ref || 'This idea'} is already moved in moves[${seenIdeas.get(row.card.id)}]. Move each idea once.`))
    if (!Number.isInteger(move.position) || move.position < 1 || move.position > backlog.length) {
      errors.push(fieldError(at('position'), 'invalid_value', `position must be a whole number from 1 (top) to ${backlog.length} (the backlog has ${backlog.length} ideas).`))
    } else if (seenPositions.has(move.position)) {
      errors.push(fieldError(at('position'), 'duplicate', `Position ${move.position} is already taken by moves[${seenPositions.get(move.position)}]. Give each idea its own position.`))
    }
    if (row && positionOf.has(row.card.id) && !seenIdeas.has(row.card.id)) seenIdeas.set(row.card.id, index)
    if (Number.isInteger(move.position) && !seenPositions.has(move.position)) seenPositions.set(move.position, index)
    if (row && positionOf.has(row.card.id)) moves.push({ row, from: positionOf.get(row.card.id), to: move.position })
  })
  if (errors.length) {
    const status = posted > 0 && posted === errors.length ? 409 : 400
    throw new ApiError(status, status === 409 ? 'not_in_backlog' : 'validation_failed', 'Nothing was moved: the moves aren’t valid (listed by move).', errors)
  }

  const result = rerank(backlog, moves.map((move) => ({ id: move.row.card.id, to: move.to })))
  const moved = new Set(moves.map((move) => move.row.card.id))
  const order = result.after.map((id, index) => ({ position: index + 1, row: rowOf.get(id), previous: positionOf.get(id), moved: moved.has(id) }))
  return { moves, result, order }
}
