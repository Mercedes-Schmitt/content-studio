import { useLayoutEffect, useMemo, useState } from 'react'
import { bottomRank, moveIdea, rankBelow, rankNumbers, rankOrder, seriesNamesOf, withoutSeries } from '../../shared/ideaBank.mjs'
import { PHASES, PRIORITIES, PlatformIcon, RANK, blankIdea, duplicateOf, formatDate, labelOf, newId, now, phaseIndex } from '../planner/bits.jsx'
import { IdeaBank } from '../planner/IdeaBank.jsx'
import { CalendarView } from '../planner/CalendarView.jsx'
import { BoardView } from '../planner/BoardView.jsx'
import { IdeaPage } from '../planner/IdeaPage.jsx'
import { MoreMenu } from '../planner/controls.jsx'
import { usePlanner } from '../planner/usePlanner.js'

const VIEWS = [
  { id: 'table', label: 'Idea bank' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'board', label: 'Board' },
  { id: 'pickup', label: 'Where to pick up' },
]
const VIEW_KEY = 'studio-planner-view'
const savedView = () => { try { const v = localStorage.getItem(VIEW_KEY); return VIEWS.some((x) => x.id === v) ? v : 'table' } catch { return 'table' } }

// Content ideas only: SEO to-dos have their own page. One list of every idea not yet scheduled. Highest priority
// first; within a priority, anything with a post date (soonest first), then the ideas closest to done.
const nearness = (card) => PHASES.length - 1 - phaseIndex(card.phase)
const byPickUp = (a, b) => RANK[a.priority] - RANK[b.priority] || (a.postDate || '9999').localeCompare(b.postDate || '9999') || nearness(a) - nearness(b) || (a.created || '').localeCompare(b.created || '')
const isOpen = (card) => card.phase !== 'scheduled'

// Where the list was scrolled to when an idea was opened, so Back lands in the same place.
let listScroll = null
const openIdea = (id) => { listScroll = window.scrollY; window.location.hash = `#planner/idea/${id}` }
const backToList = () => { if (listScroll !== null) window.history.back(); else window.location.hash = '#planner' }

// route: '' for the planner, 'new' for a new idea, 'idea/<id>' for one idea's page.
export function PlannerPage({ route = '' }) {
  const { cards, status, generation, save, upsert, remove } = usePlanner()
  const [pasting, setPasting] = useState(false)
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [view, setViewState] = useState(savedView)
  const [fresh, setFresh] = useState(null) // the blank idea behind #planner/new
  const setView = (id) => { setViewState(id); try { localStorage.setItem(VIEW_KEY, id) } catch { /* fine without */ } }
  const ideaId = route.startsWith('idea/') ? route.slice(5) : ''

  useLayoutEffect(() => { if (route === 'new') setFresh(blankIdea()) }, [route])
  // Back on the list: return to where it was scrolled.
  useLayoutEffect(() => {
    if (route || cards === null || listScroll === null) return
    window.scrollTo(0, listScroll)
    listScroll = null
  }, [route, cards])

  // Saves the idea as it is, adds its copy, and opens the copy so a platform can be picked.
  // The copy goes just below the original in the backlog.
  const duplicate = (card) => {
    const ideas = (cards || []).filter((item) => item.kind === 'content')
    const copy = { ...duplicateOf(card), rank: rankBelow(ideas, card), created: now() }
    upsert(card, copy)
    openIdea(copy.id)
  }
  // Re-ranking saves only the ideas whose rank changed (normally just the one moved).
  const ideasNow = () => (cards || []).filter((item) => item.kind === 'content')
  const moveTo = (visibleIds, id, toIndex) => { const changed = moveIdea(ideasNow(), visibleIds, id, toIndex); if (changed.length) upsert(...changed) }
  const moveEdge = (id, edge) => { const order = rankOrder(ideasNow()).map((card) => card.id); moveTo(order, id, edge === 'top' ? 0 : order.length) }

  function addPasted(text) {
    const titles = text.split('\n').map((line) => line.replace(/^\s*([-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean)
    const created = now()
    const start = bottomRank(ideasNow())
    save([...cards, ...titles.map((title, i) => ({ ...blankIdea({ title: title.slice(0, 200), rank: start + i * 1000 }), created, updated: created }))])
    setPasting(false)
  }

  // Series are shared by every idea and save straight away.
  const seriesActions = {
    onCreate: (title) => { const id = newId(); upsert({ id, kind: 'series', title }); return id },
    onRename: (id, title) => { const series = cards.find((card) => card.id === id); if (series) upsert({ ...series, title }) },
    onDelete: (id) => save(withoutSeries(cards, id, now())),
  }

  const allContent = useMemo(() => (cards || []).filter((card) => card.kind === 'content'), [cards])
  const content = useMemo(() => allContent.filter((card) => priorityFilter === 'all' || card.priority === priorityFilter), [allContent, priorityFilter])
  const pickUp = useMemo(() => content.filter(isOpen).sort(byPickUp), [content])

  if (route === 'new' || ideaId) {
    if (cards === null || (route === 'new' && !fresh)) return <section className="planner"><p className="muted">Loading…</p></section>
    const card = route === 'new' ? fresh : allContent.find((item) => item.id === ideaId)
    if (!card) {
      return (
        <section className="planner">
          <button type="button" className="back-button" onClick={() => { window.location.hash = '#planner' }}><span aria-hidden="true">←</span> Back to the planner</button>
          <p className="column-empty">This idea isn’t in your planner anymore.</p>
        </section>
      )
    }
    return (
      <section className="planner">
        <IdeaPage
          key={`${card.id}:${generation}`}
          card={card}
          isNew={route === 'new'}
          cards={cards}
          seriesNames={seriesNamesOf(cards)}
          seriesActions={seriesActions}
          rank={rankNumbers(allContent).get(card.id)}
          onSave={(next) => {
            const isFirstSave = !allContent.some((item) => item.id === next.id)
            upsert(isFirstSave && !Number.isFinite(next.rank) ? { ...next, rank: bottomRank(allContent) } : next) // new ideas join the bottom
            if (route === 'new') window.location.replace(`#planner/idea/${next.id}`)
          }}
          onDuplicate={duplicate}
          onDelete={(next) => { remove(next); backToList() }}
          onBack={backToList}
        />
        <p className="save-status idea-save-status" role="status">{status}</p>
      </section>
    )
  }

  return (
    <section className="planner">
      <header className="planner-head">
        <h1>Content Planner</h1>
        <span className="save-status" role="status">{status}</span>
        <div className="planner-head-actions">
          <a className="button primary" href="#planner/new" onClick={() => { listScroll = window.scrollY }}>+ New idea</a>
          <MoreMenu label="More ways to add ideas" items={[{ label: 'Paste a list of ideas', onSelect: () => setPasting(true) }]} />
        </div>
      </header>

      <div className="planner-bar">
        <div className="view-switch" role="group" aria-label="Planner view">
          {VIEWS.map((item) => <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => setView(item.id)}>{item.label}</button>)}
        </div>
        {view !== 'table' && (
          <label className="filter">Priority
            <select value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)}>
              <option value="all">All</option>
              {PRIORITIES.map((priority) => <option key={priority.id} value={priority.id}>{priority.label}</option>)}
            </select>
          </label>
        )}
      </div>

      {cards === null ? <p className="muted">Loading…</p> : (
        <div className="planner-view">
          {view === 'table' && <IdeaBank cards={cards} ideas={allContent} priority={priorityFilter} setPriority={setPriorityFilter} onAdd={upsert} onOpen={(card) => openIdea(card.id)} onDuplicate={duplicate} onMove={moveTo} onMoveEdge={moveEdge} />}
          {view === 'calendar' && <CalendarView ideas={content} onChange={upsert} onOpen={(card) => openIdea(card.id)} />}
          {view === 'board' && <BoardView ideas={content} onChange={upsert} onOpen={(card) => openIdea(card.id)} />}
          {view === 'pickup' && <PickUpList items={pickUp} onOpen={(card) => openIdea(card.id)} onChange={upsert} />}
        </div>
      )}

      {pasting && <PasteIdeas onAdd={addPasted} onClose={() => setPasting(false)} />}
    </section>
  )
}

function PickUpList({ items, onOpen, onChange }) {
  const groups = PRIORITIES.map((priority) => ({ ...priority, items: items.filter((item) => item.priority === priority.id) })).filter((group) => group.items.length)
  return (
    <div className="pickup">
      <p className="pickup-note muted">Every idea that isn't scheduled yet. Scheduled ideas drop off this list. SEO to-dos live on the SEO page.</p>
      {groups.length === 0 && <p className="column-empty">Nothing open. Add an idea to get going.</p>}
      {groups.map((group) => (
        <section key={group.id} className="pickup-group">
          <h2 className="column-title">{group.label} priority <span className="count">{group.items.length}</span></h2>
          <ol className="pickup-list">
            {group.items.map((item) => (
              <li key={item.id} className="pickup-item content">
                <div className="pickup-main">
                  <button type="button" className="link-button" onClick={() => onOpen(item)}>{item.platform && <PlatformIcon id={item.platform} />} <strong>{item.title}</strong></button>
                  <span className="card-meta">
                    <span className="source content">{labelOf(PHASES, item.phase)}</span>
                    {item.postDate && <span className="due">Posts {formatDate(item.postDate)}</span>}
                  </span>
                </div>
                <select className="priority-select" value={item.priority} onChange={(event) => onChange({ ...item, priority: event.target.value })} aria-label={`Priority for "${item.title}"`}>
                  {PRIORITIES.map((priority) => <option key={priority.id} value={priority.id}>{priority.label}</option>)}
                </select>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

function PasteIdeas({ onAdd, onClose }) {
  const [text, setText] = useState('')
  const count = text.split('\n').filter((line) => line.replace(/^\s*([-*•]|\d+[.)])\s*/, '').trim()).length
  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <form className="dialog" onSubmit={(event) => { event.preventDefault(); if (count) onAdd(text) }} onMouseDown={(event) => event.stopPropagation()} aria-label="Paste a list of ideas">
        <div className="dialog-head">
          <h2>Paste a list of ideas</h2>
          <button type="button" className="close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <p className="muted">Copy the ideas from your phone's notes and paste them here. Each line becomes its own idea in the bank. Bullets and numbers are tidied away.</p>
        <label>Ideas<textarea value={text} onChange={(event) => setText(event.target.value)} rows={8} placeholder={'- Penang street food\n- Drone over Langkawi\n- What I packed for 3 weeks'} autoFocus /></label>
        <div className="dialog-actions">
          <button type="submit" className="button primary" disabled={!count}>{count ? `Add ${count} idea${count === 1 ? '' : 's'}` : 'Add ideas'}</button>
        </div>
      </form>
    </div>
  )
}
