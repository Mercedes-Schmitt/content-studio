import { useState } from 'react'
import { PlatformIcon, TypeTags, labelOf, PHASES, today } from './bits.jsx'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const iso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

// Six rows of seven days covering the month (with the edges of the months either side).
function monthGrid(year, month) {
  const first = new Date(year, month, 1)
  const start = new Date(year, month, 1 - first.getDay())
  return Array.from({ length: 42 }, (_, i) => { const day = new Date(start); day.setDate(start.getDate() + i); return day })
}

// The month, with unscheduled ideas on the left. Drag an idea onto a day to give it that post date, drag it to another
// day to move it, or back to the list to unschedule it.
export function CalendarView({ ideas, onChange, onOpen }) {
  const now = new Date()
  const [month, setMonth] = useState({ year: now.getFullYear(), month: now.getMonth() })
  const [dragging, setDragging] = useState(null)
  const [over, setOver] = useState('')
  const days = monthGrid(month.year, month.month)
  const todayIso = today()
  const unscheduled = ideas.filter((card) => !card.postDate).sort((a, b) => (b.ideaDate || '').localeCompare(a.ideaDate || ''))
  const byDay = {}
  for (const card of ideas) if (card.postDate) (byDay[card.postDate] ||= []).push(card)

  const shift = (by) => setMonth(({ year, month: m }) => { const d = new Date(year, m + by, 1); return { year: d.getFullYear(), month: d.getMonth() } })
  const dragProps = (card) => ({
    draggable: true,
    onDragStart: (event) => { event.dataTransfer.setData('text/plain', card.id); event.dataTransfer.effectAllowed = 'move'; setDragging(card.id) },
    onDragEnd: () => { setDragging(null); setOver('') },
  })
  const dropProps = (key, postDate) => ({
    onDragOver: (event) => { if (dragging) { event.preventDefault(); setOver(key) } },
    onDragLeave: () => setOver((current) => (current === key ? '' : current)),
    onDrop: (event) => {
      event.preventDefault()
      const card = ideas.find((item) => item.id === (dragging || event.dataTransfer.getData('text/plain')))
      if (card && card.postDate !== postDate) onChange({ ...card, postDate })
      setDragging(null); setOver('')
    },
  })

  return (
    <div className="calendar-layout">
      <aside className={`unscheduled${over === 'bank' ? ' over' : ''}`} {...dropProps('bank', '')} aria-label="Unscheduled ideas">
        <h2 className="column-title">Unscheduled ideas <span className="count">{unscheduled.length}</span></h2>
        <p className="hint">Drag an idea onto a day. Drag one back here to unschedule it.</p>
        {unscheduled.length === 0 && <p className="column-empty">Every idea has a date.</p>}
        <ul>
          {unscheduled.map((card) => (
            <li key={card.id} className="bank-item" {...dragProps(card)}>
              <button type="button" className="link-button" onClick={() => onOpen(card)}>
                {card.platform && <PlatformIcon id={card.platform} />}<strong>{card.title}</strong>
              </button>
              <span className="card-meta"><span className="phase-label">{labelOf(PHASES, card.phase)}</span><TypeTags types={card.types} /></span>
            </li>
          ))}
        </ul>
      </aside>

      <div className="calendar">
        <div className="calendar-head">
          <h2>{new Date(month.year, month.month, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</h2>
          <div className="calendar-nav">
            <button type="button" className="button small" onClick={() => shift(-1)} aria-label="Previous month">←</button>
            <button type="button" className="button small" onClick={() => setMonth({ year: now.getFullYear(), month: now.getMonth() })}>Today</button>
            <button type="button" className="button small" onClick={() => shift(1)} aria-label="Next month">→</button>
          </div>
        </div>
        <div className="calendar-grid" role="grid">
          {WEEKDAYS.map((day) => <div key={day} className="weekday" role="columnheader">{day}</div>)}
          {days.map((day) => {
            const key = iso(day)
            const items = byDay[key] || []
            const outside = day.getMonth() !== month.month
            return (
              <div key={key} role="gridcell" className={`day${outside ? ' outside' : ''}${key === todayIso ? ' today' : ''}${over === key ? ' over' : ''}`} {...dropProps(key, key)} aria-label={day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}>
                <span className="day-number">{day.getDate()}</span>
                {items.map((card) => (
                  <button key={card.id} type="button" className={`cal-item phase-${card.phase}`} onClick={() => onOpen(card)} {...dragProps(card)} title={`${card.title} (${labelOf(PHASES, card.phase)})`}>
                    {card.platform && <PlatformIcon id={card.platform} size={13} />}<span>{card.title}</span>
                  </button>
                ))}
              </div>
            )
          })}
        </div>
        <p className="hint">On a phone, open an idea and set its post date there.</p>
      </div>
    </div>
  )
}
