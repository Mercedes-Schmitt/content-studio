import { useMemo, useState } from 'react'
import { PRIORITIES, RANK, formatDate, newId, now } from '../planner/bits.jsx'
import { usePlanner } from '../planner/usePlanner.js'

// SEO to-dos: the fixes from your SEO reports plus any you add by hand. They are cards with the category "seo", so
// they only ever show here, never in the Content Planner.
const EFFORT_RANK = { Easy: 0, Medium: 1, Hard: 2 }
// Plain dates (2026-12-01) and full timestamps both come out as "Dec 1, 2026" in your own time zone.
const shortDate = (value) => {
  if (!value) return '–'
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value, true)
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '–' : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
const completedAt = (card) => card.doneAt || card.updated

const bySeo = (a, b) => RANK[a.priority] - RANK[b.priority] || (EFFORT_RANK[a.effort] ?? 1) - (EFFORT_RANK[b.effort] ?? 1) || (a.created || '').localeCompare(b.created || '')

export function SeoPage() {
  const { cards, status, seoAsOf, upsert } = usePlanner()
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState('medium')

  const todos = useMemo(() => (cards || []).filter((card) => card.kind === 'seo'), [cards])
  const open = useMemo(() => todos.filter((card) => !card.done).sort(bySeo), [todos])
  const done = useMemo(() => todos.filter((card) => card.done).sort((a, b) => (completedAt(b) || '').localeCompare(completedAt(a) || '')).slice(0, 12), [todos])
  const groups = PRIORITIES.map((p) => ({ ...p, items: open.filter((item) => item.priority === p.id) })).filter((group) => group.items.length)

  const add = (event) => {
    event.preventDefault()
    const text = title.trim()
    if (!text) return
    upsert({ id: newId(), kind: 'seo', title: text.slice(0, 200), notes: '', priority, done: false, doneBy: '', created: now() })
    setTitle('')
  }

  return (
    <section className="seo-page">
      <p className="kicker">Search</p>
      <h1>SEO</h1>
      <p className="lede">The fixes from your SEO reports, plus anything you add yourself. {seoAsOf ? `Latest report: ${formatDate(seoAsOf, true)}.` : 'New reports from the Content Studio › SEO folder show up here on their own.'}</p>

      <a className="tool-banner" href="https://search.google.com/search-console" target="_blank" rel="noopener noreferrer">
        <span className="tool-banner-text">
          <strong>Google Search Console<span aria-hidden="true" className="tool-arrow"> ↗</span><span className="sr-only"> (opens in a new tab)</span></strong>
          <span>Which searches show your pages, how many people click through, and whether Google has indexed each page. Also where you submit your sitemap.</span>
        </span>
      </a>

      <form className="seo-add" onSubmit={add}>
        <label htmlFor="seo-title">Add an SEO to-do</label>
        <div className="seo-add-row">
          <input id="seo-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} placeholder="e.g. Add alt text to the Nikko photos" />
          <select value={priority} onChange={(event) => setPriority(event.target.value)} aria-label="Priority">
            {PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <button type="submit" className="button primary" disabled={!title.trim()}>Add</button>
        </div>
        <span className="save-status" role="status">{status}</span>
      </form>

      {cards === null ? <p className="muted">Loading…</p> : (
        <div className="pickup">
          {groups.length === 0 && <p className="column-empty">Nothing open. Nice.</p>}
          {groups.map((group) => (
            <section key={group.id} className="pickup-group">
              <h2 className="column-title">{group.label} priority <span className="count">{group.items.length}</span></h2>
              <ol className="pickup-list">
                {group.items.map((item) => (
                  <li key={item.id} className="pickup-item seo">
                    <input type="checkbox" className="done-box" checked={false} onChange={() => upsert({ ...item, done: true, doneBy: 'me', doneAt: now() })} aria-label={`Mark "${item.title}" done`} />
                    <div className="pickup-main">
                      <strong>{item.url ? <a href={item.url} target="_blank" rel="noreferrer">{item.title}<span className="sr-only"> (opens in a new tab)</span></a> : item.title}</strong>
                      <span className="card-meta">
                        {item.site && <span className="tag">{item.site}</span>}
                        {item.effort && <span className="due">{item.effort} fix</span>}
                        {item.where && <span className="due">Fix in: {item.where}</span>}
                      </span>
                      {item.notes && <p className="seo-notes muted">{item.notes}</p>}
                    </div>
                    <select className="priority-select" value={item.priority} onChange={(event) => upsert({ ...item, priority: event.target.value })} aria-label={`Priority for "${item.title}"`}>
                      {PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          {done.length > 0 && (
            <details className="pickup-done">
              <summary>Recently done ({done.length})</summary>
              <div className="done-table-wrap">
                <table className="done-table">
                  <caption className="sr-only">Recently completed SEO tasks</caption>
                  <thead>
                    <tr><th scope="col">Task</th><th scope="col">Created</th><th scope="col">Completed</th></tr>
                  </thead>
                  <tbody>
                    {done.map((item) => (
                      <tr key={item.id}>
                        <td>
                          {item.title}
                          <span className="done-how muted">
                            {item.doneBy === 'report' ? 'Fixed, per the SEO report' : 'Ticked off by you'}
                            {item.doneBy === 'me' && <> · <button type="button" className="link-button" onClick={() => upsert({ ...item, done: false, doneBy: '', doneAt: '' })}>Undo<span className="sr-only"> {item.title}</span></button></>}
                          </span>
                        </td>
                        <td className="done-date">{shortDate(item.created)}</td>
                        <td className="done-date">{shortDate(completedAt(item))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
