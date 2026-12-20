import { useEffect, useRef, useState } from 'react'
import { PILLARS } from '../../shared/plannerFields.mjs'
import { BLANK_FILTERS, NONE, QUICK_FILTERS, SORTS, activeFilterCount, bankView, bottomRank, nextAction, rankNumbers, seriesOf } from '../../shared/ideaBank.mjs'
import { PHASES, PLATFORMS, PRIORITIES, PlatformIcon, TYPES, blankIdea, formatDate, labelOf } from './bits.jsx'
import { MoreMenu } from './controls.jsx'

const PREFS_KEY = 'studio-idea-bank-v2' // v2: the backlog (rank) became the default order
const savedPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') } catch { return {} } }
const SHORT_PLATFORM = { tiktok: 'TikTok', 'ig-reel': 'IG Reel', 'ig-post': 'IG Post', 'yt-short': 'YT Short', 'yt-long': 'YouTube' }

/**
 * The idea bank: quick add, search, a filter menu, quick filters, and the backlog: one row per idea in your ranked
 * order, each with its rank # (1 = top). Drag a row by its handle (or use the arrow keys on it) to re-rank; tapping a
 * row opens the idea. priority/setPriority are shared with the planner's other views, so a priority filter follows.
 * onMove(visibleIds, id, toIndex) and onMoveEdge(id, 'top' | 'bottom') re-rank an idea.
 */
export function IdeaBank({ cards, ideas, priority, setPriority, onAdd, onOpen, onDuplicate, onMove, onMoveEdge }) {
  const prefs = useRef(savedPrefs()).current
  const [query, setQuery] = useState('')
  const [quick, setQuick] = useState('all')
  const [sort, setSortState] = useState(SORTS[prefs.sort] ? prefs.sort : 'rank')
  const [menuFilters, setMenuFilters] = useState({ phase: '', platform: '', series: '', pillar: '' })
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [added, setAdded] = useState('')
  const quickRef = useRef(null)

  const setSort = (value) => { setSortState(value); try { localStorage.setItem(PREFS_KEY, JSON.stringify({ sort: value })) } catch { /* fine without */ } }
  const filters = { ...BLANK_FILTERS, ...menuFilters, priority: priority === 'all' ? '' : priority }
  const setFilter = (field) => (event) => (field === 'priority' ? setPriority(event.target.value || 'all') : setMenuFilters((current) => ({ ...current, [field]: event.target.value })))
  const clearFilters = () => { setMenuFilters({ phase: '', platform: '', series: '', pillar: '' }); setPriority('all') }
  const activeCount = activeFilterCount(filters)

  const allSeries = seriesOf(cards)
  const seriesNames = Object.fromEntries(allSeries.map((series) => [series.id, series.title]))
  const { rows, counts } = bankView(ideas, { query, filters, quick, sort, seriesNames })
  const numbers = rankNumbers(ideas)
  const canDrag = sort === 'rank'

  function add(event) {
    event.preventDefault()
    const title = newTitle.trim()
    if (!title) return
    onAdd(blankIdea({ title: title.slice(0, 200), rank: bottomRank(ideas) })) // new ideas join the bottom of the backlog
    setNewTitle('')
    setAdded(`Added “${title.slice(0, 60)}”`)
    quickRef.current?.focus() // ready for the next one
  }

  return (
    <div className="idea-bank">
      <form className="quick-add" onSubmit={add}>
        <input ref={quickRef} value={newTitle} onChange={(event) => { setNewTitle(event.target.value); setAdded('') }} placeholder="Quick add: type an idea, press Enter" maxLength={200} aria-label="Quick add an idea" enterKeyHint="done" />
        <button type="submit" className="button primary" disabled={!newTitle.trim()}>Add</button>
      </form>
      <p className="sr-only" role="status">{added}</p>

      <div className="bank-search">
        <label className="search-field">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m20 20-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search ideas or IDEA-012" aria-label="Search ideas" />
        </label>
        <button type="button" className={`filter-button${activeCount ? ' active' : ''}`} aria-expanded={filtersOpen} aria-controls="bank-filters" onClick={() => setFiltersOpen((value) => !value)} aria-label={`Sort and filter${activeCount ? `, ${activeCount} filter${activeCount === 1 ? '' : 's'} on` : ''}`}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M4 6h16M7 12h10M10 18h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          {activeCount > 0 && <span className="filter-badge" aria-hidden="true">{activeCount}</span>}
        </button>
      </div>

      {filtersOpen && (
        <div className="filter-panel" id="bank-filters">
          <label>Sort by<select value={sort} onChange={(event) => setSort(event.target.value)}>{Object.entries(SORTS).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
          <label>Priority<select value={filters.priority} onChange={setFilter('priority')}><option value="">Any</option>{PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label>Phase<select value={filters.phase} onChange={setFilter('phase')}><option value="">Any</option>{PHASES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label>Platform<select value={filters.platform} onChange={setFilter('platform')}><option value="">Any</option>{PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}<option value={NONE}>No platform yet</option></select></label>
          <label>Series<select value={filters.series} onChange={setFilter('series')}><option value="">Any</option>{allSeries.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}<option value={NONE}>No series</option></select></label>
          <label>Content pillar<select value={filters.pillar} onChange={setFilter('pillar')}><option value="">Any</option>{PILLARS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <div className="filter-panel-actions">
            {activeCount > 0 && <button type="button" className="link-button strong" onClick={clearFilters}>Clear filters</button>}
            <button type="button" className="button small" onClick={() => setFiltersOpen(false)}>Done</button>
          </div>
        </div>
      )}

      <div className="quick-filters" role="group" aria-label="Show">
        {QUICK_FILTERS.map((filter) => (
          <button key={filter.id} type="button" aria-pressed={quick === filter.id} onClick={() => setQuick(filter.id)}>
            {filter.label} <span className="chip-count">{counts[filter.id]}</span>
          </button>
        ))}
      </div>

      {ideas.length === 0 ? <p className="column-empty">Your idea bank is empty. Quick add an idea above, or paste a list from your notes (⋯ next to New idea).</p>
        : rows.length === 0 ? (
          <p className="column-empty">
            No ideas match{query ? ` “${query}”` : ''}{quick !== 'all' ? ` in ${labelOf(QUICK_FILTERS, quick)}` : ''}.{' '}
            {(activeCount > 0 || query || quick !== 'all') && <button type="button" className="link-button strong" onClick={() => { clearFilters(); setQuery(''); setQuick('all') }}>Show all ideas</button>}
          </p>
        ) : (
          <>
            {!canDrag && (
              <p className="sort-note">
                Sorted by {SORTS[sort].label.toLowerCase()}. Rank numbers still show your backlog order.{' '}
                <button type="button" className="link-button strong" onClick={() => setSort('rank')}>Sort by rank to reorder</button>
              </p>
            )}
            <Backlog rows={rows} numbers={numbers} canDrag={canDrag} onOpen={onOpen} onDuplicate={onDuplicate} onMove={onMove} onMoveEdge={onMoveEdge} />
          </>
        )}
    </div>
  )
}

/**
 * The ranked list. Dragging uses pointer events (mouse, pen and touch: plain HTML drag-and-drop doesn't work on
 * phones), from the handle only, so the page still scrolls normally everywhere else. While dragging, a line shows
 * where the row will land, and the page scrolls when the pointer nears the top or bottom edge.
 */
function Backlog({ rows, numbers, canDrag, onOpen, onDuplicate, onMove, onMoveEdge }) {
  const listRef = useRef(null)
  const [drag, setDrag] = useState(null) // { id, from, over, dy }
  const [said, setSaid] = useState('')
  const refocus = useRef('')
  const ids = rows.map((card) => card.id)

  // After a keyboard move, keep focus on the same row's handle.
  useEffect(() => {
    if (!refocus.current) return
    listRef.current?.querySelector(`[data-handle="${CSS.escape(refocus.current)}"]`)?.focus()
    refocus.current = ''
  })

  const move = (card, toIndex) => {
    if (toIndex < 0 || toIndex >= rows.length) return
    onMove(ids, card.id, toIndex)
    setSaid(`Moved “${card.title}” to position ${toIndex + 1} in this list.`)
  }

  function startDrag(event, card, index) {
    if (!canDrag || event.button > 0) return
    event.preventDefault()
    const handle = event.currentTarget
    handle.setPointerCapture?.(event.pointerId)
    const startY = event.clientY
    const startScroll = window.scrollY
    let pointerY = event.clientY
    let over = index
    let frame = 0

    const measure = () => {
      const items = [...listRef.current.children]
      over = items.reduce((count, item, i) => {
        if (i === index) return count
        const box = item.getBoundingClientRect()
        return count + (pointerY > box.top + box.height / 2 ? 1 : 0)
      }, 0)
      setDrag({ id: card.id, from: index, over, dy: pointerY - startY + (window.scrollY - startScroll) })
    }
    const edgeScroll = () => {
      const edge = 72
      const speed = pointerY < edge ? -(edge - pointerY) / 4 : pointerY > window.innerHeight - edge ? (pointerY - (window.innerHeight - edge)) / 4 : 0
      if (speed) { window.scrollBy(0, speed); measure() }
      frame = requestAnimationFrame(edgeScroll)
    }
    const onPointerMove = (moveEvent) => { pointerY = moveEvent.clientY; measure() }
    const finish = (commit) => {
      cancelAnimationFrame(frame)
      handle.removeEventListener('pointermove', onPointerMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onCancel)
      setDrag(null)
      if (commit && over !== index) move(card, over)
    }
    const onUp = () => finish(true)
    const onCancel = () => finish(false)
    handle.addEventListener('pointermove', onPointerMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onCancel)
    setDrag({ id: card.id, from: index, over: index, dy: 0 })
    frame = requestAnimationFrame(edgeScroll)
  }

  // Where the drop line goes: above the row the dragged one would land in front of, or below the last row.
  const others = drag ? ids.filter((id) => id !== drag.id) : []
  const lineAbove = drag && drag.over !== drag.from && drag.over < others.length ? others[drag.over] : ''
  const lineBelow = drag && drag.over !== drag.from && drag.over >= others.length ? others[others.length - 1] : ''

  return (
    <>
      <p className="sr-only" role="status">{said}</p>
      <ol className={`backlog${drag ? ' dragging' : ''}`} ref={listRef}>
        {rows.map((card, index) => (
          <IdeaRow
            key={card.id}
            card={card}
            rank={numbers.get(card.id)}
            canDrag={canDrag}
            dragging={drag?.id === card.id ? drag.dy : null}
            line={lineAbove === card.id ? 'above' : lineBelow === card.id ? 'below' : ''}
            onHandleDown={(event) => startDrag(event, card, index)}
            onHandleKey={(event) => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              refocus.current = card.id
              move(card, index + (event.key === 'ArrowUp' ? -1 : 1))
            }}
            onOpen={onOpen}
            menu={[
              { label: 'Move to top', onSelect: () => { onMoveEdge(card.id, 'top'); setSaid(`Moved “${card.title}” to rank 1.`) } },
              { label: 'Move to bottom', onSelect: () => { onMoveEdge(card.id, 'bottom'); setSaid(`Moved “${card.title}” to the bottom.`) } },
              { label: 'Duplicate', onSelect: () => onDuplicate(card) },
            ]}
          />
        ))}
      </ol>
    </>
  )
}

function IdeaRow({ card, rank, canDrag, dragging, line, onHandleDown, onHandleKey, onOpen, menu }) {
  const next = nextAction(card)
  const types = card.types || []
  const lifted = dragging !== null
  return (
    <li className={`idea-card${lifted ? ' lifted' : ''}${line ? ` drop-${line}` : ''}`} style={lifted ? { transform: `translateY(${dragging}px)` } : undefined}>
      {canDrag && (
        <button
          type="button"
          className="drag-handle"
          data-handle={card.id}
          onPointerDown={onHandleDown}
          onKeyDown={onHandleKey}
          aria-label={`Reorder “${card.title}”, rank ${rank}. Drag, or use the up and down arrow keys.`}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
        </button>
      )}
      <button type="button" className="idea-open" onClick={() => onOpen(card)}>
        <span className="idea-rank" aria-label={`Rank ${rank}`}>#{rank}</span>
        <span className="idea-main">
          <span className="idea-title">
            <strong>{card.title}</strong>
            {card.priority === 'high' && <span className="priority high">High</span>}
          </span>
          {(card.ref || card.caption || card.script) && (
            <span className="idea-sub">
              {card.ref && <span className="idea-ref">{card.ref}</span>}
              {card.caption && <span className="has-flag"><span aria-hidden="true">✓</span> Caption</span>}
              {card.script && <span className="has-flag"><span aria-hidden="true">✓</span> Script</span>}
            </span>
          )}
        </span>
        <span className="idea-meta">
          <span className={`next-step next-${next.id}`}>{next.label}</span>
          {card.platform && <span className="platform-label"><PlatformIcon id={card.platform} />{SHORT_PLATFORM[card.platform]}</span>}
          {types.slice(0, 2).map((type) => <span key={type} className={`type-tag type-${type}`}>{labelOf(TYPES, type)}</span>)}
          {types.length > 2 && <span className="type-more">+{types.length - 2}</span>}
          {card.destination && (
            <span className="idea-place">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="12" cy="10" r="2.5" fill="currentColor" /></svg>
              {card.destination}
            </span>
          )}
          {card.postDate && <span className="due">Posts {formatDate(card.postDate)}</span>}
        </span>
      </button>
      <MoreMenu label={`More actions for “${card.title}”`} className="idea-card-menu" items={menu} />
    </li>
  )
}
