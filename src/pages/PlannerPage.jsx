import { withAutoAccounts } from '../../shared/accounts.mjs'
import { useLayoutEffect, useMemo, useState } from 'react'
import { bottomRank, moveIdea, rankBelow, rankNumbers, rankOrder, seriesNamesOf, withoutSeries } from '../../shared/ideaBank.mjs'
import { PRIORITIES, blankIdea, duplicateOf, newId, now } from '../planner/bits.jsx'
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
]
const VIEW_KEY = 'studio-planner-view'
const savedView = () => { try { const v = localStorage.getItem(VIEW_KEY); return VIEWS.some((x) => x.id === v) ? v : 'table' } catch { return 'table' } }


// Where the list was scrolled to when an idea was opened, so Back lands in the same place.
let listScroll = null
const openIdea = (id) => { listScroll = window.scrollY; window.location.hash = `#planner/idea/${id}` }
// Back returns to wherever the idea was opened from (the list, or the dashboard); opened straight from a link, it
// goes to the planner.
const backToList = () => { if (listScroll !== null || (window.history.state?.studioIdx ?? 0) > 0) window.history.back(); else window.location.hash = '#planner' }

// "#planner/ideas?phase=concept&series=abc": the Idea Bank with those filters on (the dashboard links here).
const FILTER_KEYS = ['phase', 'series', 'pillar', 'platform']
function filtersFromRoute(route) {
  if (!route.startsWith('ideas')) return null
  const params = new URLSearchParams(route.split('?')[1] || '')
  const filters = Object.fromEntries(FILTER_KEYS.filter((key) => params.get(key)).map((key) => [key, params.get(key)]))
  return Object.keys(filters).length ? filters : null
}

// route: '' for the planner, 'new' for a new idea, 'idea/<id>' for one idea's page.
export function PlannerPage({ route = '' }) {
  const { cards, status, setStatus, generation, save, upsert, patch, remove } = usePlanner()
  const [pasting, setPasting] = useState(false)
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [view, setViewState] = useState(savedView)
  const [fresh, setFresh] = useState(null) // the blank idea behind #planner/new
  const setView = (id) => { setViewState(id); try { localStorage.setItem(VIEW_KEY, id) } catch { /* fine without */ } }
  const ideaId = route.startsWith('idea/') ? route.slice(5) : ''
  const routeFilters = filtersFromRoute(route)
  const shownView = route.startsWith('ideas') ? 'table' : route === 'calendar' ? 'calendar' : view // #planner/calendar opens the Calendar

  useLayoutEffect(() => { if (route === 'new') setFresh(blankIdea()) }, [route])
  // Back on the list: return to where it was scrolled.
  useLayoutEffect(() => {
    if ((route && !route.startsWith('ideas') && route !== 'calendar') || cards === null || listScroll === null) return
    window.scrollTo(0, listScroll)
    listScroll = null
  }, [route, cards])

  // Saves the idea as it is, adds its copy, and opens the copy.
  // The copy goes just below the original in the backlog.
  const duplicate = (card) => {
    const ideas = (cards || []).filter((item) => item.kind === 'content')
    const copy = withAutoAccounts({ ...duplicateOf(card), rank: rankBelow(ideas, card), created: now() }, null, cards)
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
          // Analytics save on their own, onto the idea as it's stored (not the page's unsaved changes).
          onSaveAnalytics={(analytics) => patch(card.id, { analytics })}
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
          {VIEWS.map((item) => <button key={item.id} type="button" aria-pressed={shownView === item.id} onClick={() => { setView(item.id); if (route) window.location.hash = '#planner' }}>{item.label}</button>)}
        </div>
        {shownView !== 'table' && (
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
          {shownView === 'table' && <IdeaBank key={route} initialFilters={routeFilters} cards={cards} ideas={allContent} priority={priorityFilter} setPriority={setPriorityFilter} onOpen={(card) => openIdea(card.id)} onDuplicate={duplicate} onMove={moveTo} onMoveEdge={moveEdge} />}
          {shownView === 'calendar' && <CalendarView ideas={content} onChange={upsert} onOpen={(card) => openIdea(card.id)} />}
          {shownView === 'board' && <BoardView ideas={content} onChange={upsert} onRefuse={setStatus} onOpen={(card) => openIdea(card.id)} />}
        </div>
      )}

      {pasting && <PasteIdeas onAdd={addPasted} onClose={() => setPasting(false)} />}
    </section>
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
