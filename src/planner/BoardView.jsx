import { Fragment, useState } from 'react'
import { movedPlatforms } from '../../shared/ideaBank.mjs'
import { applyPhase, syncPhase } from '../../shared/publishing.mjs'
import { analyticsConflicts } from '../../shared/analytics.mjs'
import { PHASES, PLATFORMS, PlatformIcon, PlatformIcons, PriorityBadge, RANK, TypeTags, formatDate, today } from './bits.jsx'

const LANES = [...PLATFORMS.map((platform) => ({ id: platform.id, label: platform.label })), { id: '', label: 'No platform yet' }]
const byPriority = (a, b) => RANK[a.priority] - RANK[b.priority] || (a.postDate || '9999').localeCompare(b.postDate || '9999')

// Kanban: a column for each phase, a swimlane for each platform. An idea for several platforms shows in each of their
// lanes (the column counts still count it once). Dragging a card to another cell changes its phase, swaps that
// platform for the lane it's dropped in, or both.
export function BoardView({ ideas, onChange, onRefuse = () => {}, onOpen }) {
  const [dragging, setDragging] = useState(null) // { id, lane }
  const [over, setOver] = useState('')
  const lanes = LANES.filter((lane) => lane.id || ideas.some((card) => !card.platforms.length)) // hide "No platform yet" when empty
  const inLane = (card, lane) => (lane ? card.platforms.includes(lane) : !card.platforms.length)

  const drop = (phase, lane) => (event) => {
    event.preventDefault()
    const [id, from = ''] = dragging ? [dragging.id, dragging.lane] : event.dataTransfer.getData('text/plain').split('|')
    const card = ideas.find((item) => item.id === id)
    if (card) {
      const platforms = movedPlatforms(card.platforms, from, lane)
      // A new platform starts not posted; dropping in the Posted column marks every platform posted (publishing.mjs).
      // A move that would leave its analytics invalid (out of Posted, or off a platform with analytics) is refused.
      if (card.phase !== phase || platforms !== card.platforms) {
        const next = applyPhase(syncPhase({ ...card, platforms }), phase, today())
        const conflict = analyticsConflicts(next)[0]
        if (conflict) onRefuse(`“${card.title}” wasn’t moved: ${conflict.message}`)
        else onChange(next)
      }
    }
    setDragging(null); setOver('')
  }

  return (
    <div className="swim-board" style={{ '--phases': PHASES.length }}>
      <div className="swim-corner" />
      {PHASES.map((phase) => <h2 key={phase.id} className="column-title swim-col">{phase.label} <span className="count">{ideas.filter((card) => card.phase === phase.id).length}</span></h2>)}
      {lanes.map((lane) => (
        <Fragment key={lane.id || 'none'}>
          <h3 className="swim-lane">{lane.id && <PlatformIcon id={lane.id} size={18} />}<span>{lane.label}</span></h3>
          {PHASES.map((phase) => {
            const key = `${lane.id}|${phase.id}`
            const cards = ideas.filter((card) => inLane(card, lane.id) && card.phase === phase.id).sort(byPriority)
            return (
              <div
                key={key}
                className={`swim-cell${over === key ? ' over' : ''}`}
                aria-label={`${lane.label}, ${phase.label}`}
                onDragOver={(event) => { if (dragging) { event.preventDefault(); setOver(key) } }}
                onDragLeave={() => setOver((current) => (current === key ? '' : current))}
                onDrop={drop(phase.id, lane.id)}
              >
                {cards.map((card) => (
                  <article key={card.id} className="kanban-card" draggable onDragStart={(event) => { event.dataTransfer.setData('text/plain', `${card.id}|${lane.id}`); setDragging({ id: card.id, lane: lane.id }) }} onDragEnd={() => { setDragging(null); setOver('') }}>
                    <button type="button" className="card-open" onClick={() => onOpen(card)}>
                      <PriorityBadge priority={card.priority} />
                      <strong>{card.title}</strong>
                      {card.platforms.length > 1 && <PlatformIcons ids={card.platforms} size={14} card={card} />}
                      <TypeTags types={card.types} />
                      {card.postDate && <span className="due">Posts {formatDate(card.postDate)}</span>}
                    </button>
                  </article>
                ))}
              </div>
            )
          })}
        </Fragment>
      ))}
    </div>
  )
}
