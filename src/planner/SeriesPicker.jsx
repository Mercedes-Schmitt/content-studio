import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ideasInSeries, seriesNameProblem, seriesOf } from '../../shared/ideaBank.mjs'
import { useDismiss } from './controls.jsx'

/**
 * The Series field: a dropdown you can search, with "+ Create new series" and "Manage series" at the bottom.
 * Series are shared by every idea, so creating, renaming or deleting one saves straight away (onCreate, onRename,
 * onDelete), separately from the idea's own Save.
 */
export function SeriesPicker({ cards, value, onSelect, onCreate, onRename, onDelete }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [problem, setProblem] = useState('')
  const [managing, setManaging] = useState(false)
  const close = () => { setOpen(false); setQuery(''); setProblem('') }
  const ref = useDismiss(open, close)
  const searchRef = useRef(null)
  const all = seriesOf(cards)
  const current = all.find((series) => series.id === value)
  const shown = all.filter((series) => series.title.toLowerCase().includes(query.trim().toLowerCase()))
  const exact = all.some((series) => series.title.trim().toLowerCase() === query.trim().toLowerCase())

  useEffect(() => { if (open) searchRef.current?.focus() }, [open])

  const choose = (id) => { onSelect(id); close() }
  function create() {
    if (!query.trim()) { setProblem('Type the new series’ name above, then tap Create.'); searchRef.current?.focus(); return }
    const why = seriesNameProblem(cards, query)
    if (why) { setProblem(why); return }
    choose(onCreate(query.trim()))
  }

  return (
    <div className="series-picker" ref={ref}>
      <span className="field-label" id="series-label">Series</span>
      <button type="button" className="select-like" aria-haspopup="listbox" aria-expanded={open} aria-labelledby="series-label series-value" onClick={() => (open ? close() : setOpen(true))}>
        <span id="series-value" className={current ? '' : 'muted'}>{current ? current.title : 'No series'}</span>
        <span aria-hidden="true" className="chevron">▾</span>
      </button>
      {open && (
        <div className="series-pop">
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setProblem('') }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              if (shown.length === 1 && query.trim()) choose(shown[0].id)
              else if (query.trim() && !exact) create()
            }}
            placeholder="Search or name a new series"
            maxLength={80}
            aria-label="Search series"
          />
          <ul role="listbox" aria-label="Series">
            {!query.trim() && (
              <li><button type="button" role="option" aria-selected={!value} className={!value ? 'chosen' : ''} onClick={() => choose('')}>No series</button></li>
            )}
            {shown.map((series) => (
              <li key={series.id}>
                <button type="button" role="option" aria-selected={series.id === value} className={series.id === value ? 'chosen' : ''} onClick={() => choose(series.id)}>{series.title}</button>
              </li>
            ))}
            {query.trim() && !shown.length && <li className="series-none muted">No series called that yet.</li>}
          </ul>
          {problem && <p className="field-error" role="alert">{problem}</p>}
          <div className="series-actions">
            {!exact && <button type="button" className="link-button strong" onClick={create}>+ Create new series{query.trim() ? ` “${query.trim()}”` : ''}</button>}
            {all.length > 0 && <button type="button" className="link-button" onClick={() => { close(); setManaging(true) }}>Manage series</button>}
          </div>
        </div>
      )}
      {managing && createPortal(<ManageSeries cards={cards} onRename={onRename} onDelete={onDelete} onClose={() => setManaging(false)} />, document.body)}
    </div>
  )
}

function ManageSeries({ cards, onRename, onDelete, onClose }) {
  const all = seriesOf(cards)
  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="manage-series-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-head">
          <h2 id="manage-series-title">Manage series</h2>
          <button type="button" className="close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <p className="muted">Renaming a series renames it on every idea. Deleting one keeps its ideas: they just have no series.</p>
        {all.length === 0 ? <p className="muted">No series yet.</p> : (
          <ul className="series-manage">
            {all.map((series) => <SeriesRow key={series.id} cards={cards} series={series} onRename={onRename} onDelete={onDelete} />)}
          </ul>
        )}
        <div className="dialog-actions"><button type="button" className="button primary" onClick={onClose}>Done</button></div>
      </div>
    </div>
  )
}

function SeriesRow({ cards, series, onRename, onDelete }) {
  const [mode, setMode] = useState('view') // view | rename | delete
  const [name, setName] = useState(series.title)
  const [problem, setProblem] = useState('')
  const count = ideasInSeries(cards, series.id)
  const ideas = `${count} idea${count === 1 ? '' : 's'}`

  function save() {
    const why = seriesNameProblem(cards, name, series.id)
    if (why) { setProblem(why); return }
    if (name.trim() !== series.title) onRename(series.id, name.trim())
    setMode('view')
  }

  if (mode === 'rename') {
    return (
      <li>
        <div className="series-rename">
          <input
            value={name}
            onChange={(event) => { setName(event.target.value); setProblem('') }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); save() } }}
            maxLength={80}
            aria-label={`New name for ${series.title}`}
            autoFocus
          />
          <button type="button" className="button small primary" onClick={save}>Save</button>
          <button type="button" className="button small" onClick={() => { setMode('view'); setName(series.title); setProblem('') }}>Cancel</button>
        </div>
        {problem && <p className="field-error" role="alert">{problem}</p>}
      </li>
    )
  }
  if (mode === 'delete') {
    return (
      <li className="series-confirm" role="alert">
        <p>
          Delete “{series.title}”?{' '}
          {count ? `${ideas} ${count === 1 ? 'is' : 'are'} in this series. ${count === 1 ? 'It stays' : 'They stay'} in your idea bank with no series.` : 'No ideas use it.'}
        </p>
        <span className="series-row-actions">
          <button type="button" className="button small danger" onClick={() => onDelete(series.id)}>Delete series</button>
          <button type="button" className="button small" onClick={() => setMode('view')} autoFocus>Keep it</button>
        </span>
      </li>
    )
  }
  return (
    <li>
      <span className="series-name"><strong>{series.title}</strong><span className="muted">{ideas}</span></span>
      <span className="series-row-actions">
        <button type="button" className="button small" onClick={() => setMode('rename')}>Rename</button>
        <button type="button" className="button small" onClick={() => setMode('delete')}>Delete</button>
      </span>
    </li>
  )
}
