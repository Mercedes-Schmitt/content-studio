import { Fragment, useState } from 'react'
import { PHASES, PLATFORMS, PlatformIcon, PriorityBadge, RANK, TypeTags, formatDate } from './bits.jsx'

const LANES = [...PLATFORMS.map((platform) => ({ id: platform.id, label: platform.label })), { id: '', label: 'No platform yet' }]
const byPriority = (a, b) => RANK[a.priority] - RANK[b.priority] || (a.postDate || '9999').localeCompare(b.postDate || '9999')

// Kanban: a column for each phase, a swimlane for each platform. Dragging a card to another cell changes its phase,
// its platform, or both.
export function BoardView({ ideas, onChange, onOpen }) {
  const [dragging, setDragging] = useState(null)
  const [over, setOver] = useState('')
  const lanes = LANES.filter((lane) => lane.id || ideas.some((card) => !card.platform)) // hide "No platform yet" when empty

  const drop = (phase, platform) => (event) => {
    event.preventDefault()
    const card = ideas.find((item) => item.id === (dragging || event.dataTransfer.getData('text/plain')))
    if (card && (card.phase !== phase || card.platform !== platform)) onChange({ ...card, phase, platform })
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
            const cards = ideas.filter((card) => card.platform === lane.id && card.phase === phase.id).sort(byPriority)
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
                  <article key={card.id} className="kanban-card" draggable onDragStart={(event) => { event.dataTransfer.setData('text/plain', card.id); setDragging(card.id) }} onDragEnd={() => { setDragging(null); setOver('') }}>
                    <button type="button" className="card-open" onClick={() => onOpen(card)}>
                      <PriorityBadge priority={card.priority} />
                      <strong>{card.title}</strong>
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
