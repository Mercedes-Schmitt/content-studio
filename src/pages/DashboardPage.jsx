import { useEffect, useMemo, useRef, useState } from 'react'
import { dashboard } from '../../shared/dashboard.mjs'
import { localToday } from '../../shared/dates.mjs'
import { FOOTAGE, PHASES, PILLARS, labelOf } from '../../shared/plannerFields.mjs'
import { PlatformIcons, PriorityBadge, formatDate, today as browserToday } from '../planner/bits.jsx'
import { usePlanner } from '../planner/usePlanner.js'

// The home page: what to work on next, whether posting goals are met, and how the ideas are spread. Every number
// comes from shared/dashboard.mjs; goals and periods are set in shared/dashboardSettings.mjs.
// Ideas open their own page (#planner/idea/<id>); counts open the Idea Bank with a filter (#planner/ideas?...).

const ideaHref = (card) => `#planner/idea/${card.id}`
const bankHref = (filters) => `#planner/ideas?${new URLSearchParams(filters)}`
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
// Next-step tag colours (the film, edit and scheduled ones are the Idea Bank's).
const STEP_CLASS = { film: 'next-film', 'complete-filming': 'next-film', edit: 'next-edit', scheduled: 'next-scheduled', develop: 'next-develop', 'check-footage': 'next-check', caption: 'next-caption', finalize: 'next-finalize', 'post-rest': 'next-post-rest' }
const REFRESH_AFTER_MS = 15000

function Ref({ card }) {
  return card.ref ? <span className="idea-ref">{card.ref}</span> : null
}

function Panel({ id, title, action, children }) {
  return (
    <section className="dash-panel" aria-labelledby={id}>
      <div className="dash-panel-head">
        <h2 id={id}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function SummaryCards({ summary }) {
  const { published, open, due, footage } = summary
  const breakdown = published.byPlatform.map((row) => `${row.count} ${row.label}`).join(' · ')
  return (
    <ul className="dash-metrics">
      <li className="dash-metric">
        <a href={bankHref({ phase: 'posted' })}>
          <span className="dash-metric-label">Published</span>
          <span className="dash-metric-value">{published.ideas}<span className="dash-metric-unit"> {published.ideas === 1 ? 'idea' : 'ideas'}</span></span>
          <span className="dash-metric-note">
            {published.ideas ? <>{plural(published.posts, 'platform post')}{published.partial > 0 && <>, {published.partial} partly posted</>}{breakdown && <><br />{breakdown}</>}</> : 'Nothing posted yet'}
          </span>
        </a>
      </li>
      <li className="dash-metric">
        <a href="#planner">
          <span className="dash-metric-label">Open ideas</span>
          <span className="dash-metric-value">{open.total}</span>
          <span className="dash-metric-note">{open.high} high priority</span>
        </a>
      </li>
      <li className="dash-metric">
        <a href="#planner/calendar">
          <span className="dash-metric-label">Due within {due.days} days</span>
          <span className="dash-metric-value">{due.total}</span>
          <span className="dash-metric-note">{due.scheduled} already scheduled</span>
        </a>
      </li>
      <li className="dash-metric">
        <div>
          <span className="dash-metric-label">Footage captured</span>
          <span className="dash-metric-value">{footage.filmed}</span>
          <span className="dash-metric-note">Filmed, not yet posted</span>
        </div>
      </li>
    </ul>
  )
}

function UpNext({ next, today }) {
  return (
    <Panel id="dash-next" title="What to work on next" action={<a href="#planner/calendar">Calendar →</a>}>
      {next.items.length === 0 ? (
        <p className="dash-empty">Nothing overdue or due in the next {next.days} days. Give an idea a target post date to see it here.</p>
      ) : (
        <ol className="dash-rows">
          {next.items.map(({ card, overdue, step }) => (
            <li key={card.id} className={overdue ? 'overdue' : ''}>
              <span className="dash-date">
                {overdue && <span className="dash-overdue">Overdue</span>}
                <time dateTime={card.postDate}>{card.postDate === today ? 'Today' : formatDate(card.postDate)}</time>
              </span>
              <span className="dash-row-main">
                <a className="dash-title" href={ideaHref(card)}>{card.title}</a>
                <span className="dash-row-meta">
                  <Ref card={card} />
                  <PlatformIcons ids={card.platforms || []} size={14} card={card} />
                  {card.phase !== 'scheduled' && <span className={`phase-pill phase-${card.phase}`}>{labelOf(PHASES, card.phase)}</span>}
                  <span className={`next-step ${STEP_CLASS[step.id] || ''}`} title={step.why}>{step.label}<span className="sr-only"> ({step.why})</span></span>
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {next.more > 0 && <p className="dash-more"><a href="#planner/calendar">{plural(next.more, 'more idea')} due: see the Calendar</a></p>}
      <p className="dash-hint">Next steps are suggestions from each idea’s script, footage and caption. Nothing is changed for you.</p>
    </Panel>
  )
}

function BacklogTop({ backlog }) {
  return (
    <Panel id="dash-backlog" title="Top of the backlog" action={<a href="#planner">Idea Bank →</a>}>
      {backlog.length === 0 ? <p className="dash-empty">No unpublished ideas. Add one from the Content Planner.</p> : (
        <ol className="dash-rows">
          {backlog.map(({ card, rank }) => (
            <li key={card.id}>
              <span className="dash-rank" aria-label={`Rank ${rank}`}>#{rank}</span>
              <span className="dash-row-main">
                <a className="dash-title" href={ideaHref(card)}>{card.title}</a>
                <span className="dash-row-meta">
                  <Ref card={card} />
                  <PriorityBadge priority={card.priority} />
                  <span className="dash-pillar"><span className={`pillar-dot pillar-${card.pillar || 'none'}`} aria-hidden="true" />{card.pillar ? labelOf(PILLARS, card.pillar) : 'No pillar'}</span>
                  <span className="dash-footage">{card.footage ? labelOf(FOOTAGE, card.footage) : 'Footage not set'}</span>
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  )
}

function SeriesHealth({ series }) {
  return (
    <Panel id="dash-series" title="Series">
      {series.length === 0 ? <p className="dash-empty">No series yet. Create one from an idea’s Concept section.</p> : (
        <ul className="dash-series">
          {series.map((item) => (
            <li key={item.id}>
              <a href={bankHref({ series: item.id })}>
                <span className="dash-series-name">{item.name}</span>
                <span className="dash-series-counts"><span><strong>{item.posted}</strong> posted</span>{item.partial > 0 && <span><strong>{item.partial}</strong> partly posted</span>}<span><strong>{item.open}</strong> in progress</span></span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function Rhythm({ rhythm }) {
  return (
    <Panel id="dash-rhythm" title="Posting rhythm" action={<span className="dash-panel-note">Last {rhythm[0]?.days ?? 7} days</span>}>
      {rhythm.length === 0 ? <p className="dash-empty">No posting goals set.</p> : (
        <ul className="dash-goals">
          {rhythm.map((goal) => {
            const scale = Math.max(goal.max + 1, goal.count)
            const at = (n) => `${(n / scale) * 100}%`
            const status = goal.over ? `Above the ${goal.min === goal.max ? 'goal' : 'range'}, which is fine` : goal.reached ? 'Goal reached' : `${goal.left} more to reach ${goal.min}`
            return (
              <li key={goal.id}>
                <div className="dash-goal-head">
                  <span className="dash-goal-label">{goal.label}</span>
                  <span className="dash-goal-count"><strong>{goal.count}</strong> of {goal.min === goal.max ? goal.min : `${goal.min}–${goal.max}`}</span>
                </div>
                <div className="dash-goal-track" aria-hidden="true">
                  <span className="dash-goal-range" style={{ left: at(goal.min), width: `max(3px, calc(${at(goal.max)} - ${at(goal.min)}))` }} />
                  <span className={`dash-goal-fill${goal.reached ? ' reached' : ''}`} style={{ width: at(goal.count) }} />
                </div>
                <span className={`dash-goal-status${goal.reached ? ' reached' : ''}`}>{goal.reached && <span aria-hidden="true">✓ </span>}{status}{goal.unverified > 0 && <span className="muted">{` · ${goal.unverified} date${goal.unverified === 1 ? '' : 's'} to confirm`}</span>}</span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="dash-hint">Counts posts by the date each platform was published. The shaded band is the goal range.</p>
    </Panel>
  )
}

function Pipeline({ pipeline, open }) {
  const total = pipeline.reduce((sum, phase) => sum + phase.count, 0)
  return (
    <Panel id="dash-pipeline" title="Production pipeline" action={<span className="dash-panel-note">{plural(open, 'open idea')}</span>}>
      {total > 0 && (
        <div className="dash-stack" aria-hidden="true">
          {pipeline.filter((phase) => phase.count).map((phase) => <span key={phase.id} className={`phase-swatch phase-${phase.id}`} style={{ flexGrow: phase.count }} />)}
        </div>
      )}
      <ul className="dash-phases">
        {pipeline.map((phase) => (
          <li key={phase.id}>
            <a href={bankHref({ phase: phase.id })}>
              <span className="dash-phase-count"><span className={`phase-swatch phase-${phase.id}`} aria-hidden="true" />{phase.count}</span>
              <span className="dash-phase-label">{phase.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

const BALANCE_VIEWS = [
  { id: 'recent', label: 'Last 30 days' },
  { id: 'all', label: 'All time' },
  { id: 'backlog', label: 'Backlog' },
]

function Balance({ balance }) {
  const [view, setView] = useState('recent')
  const [openPillar, setOpenPillar] = useState('')
  const data = balance[view]
  return (
    <Panel id="dash-balance" title="Content balance">
      <div className="view-switch dash-switch" role="group" aria-label="Which ideas to count">
        {BALANCE_VIEWS.map((item) => <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => { setView(item.id); setOpenPillar('') }}>{item.label}</button>)}
      </div>
      <p className="dash-panel-note dash-balance-total">
        {view === 'backlog' ? `${plural(data.total, 'idea')} not published yet` : plural(data.total, 'published idea')}{view === 'recent' && data.undated > 0 && ` · ${plural(data.undated, 'published idea')} without a published date not counted`}
      </p>
      <ul className="dash-bars">
        {data.rows.map((row) => (
          <li key={row.id}>
            <button type="button" className="dash-bar" aria-expanded={openPillar === row.id} disabled={!row.count} onClick={() => setOpenPillar((current) => (current === row.id ? '' : row.id))}>
              <span className="dash-bar-label">{row.label}</span>
              <span className="dash-bar-track" aria-hidden="true"><span className={`dash-bar-fill pillar-${row.id}`} style={{ width: `${row.percent}%` }} /></span>
              <span className="dash-bar-value">{row.count}<span className="muted"> · {row.percent}%</span></span>
            </button>
            {openPillar === row.id && (
              <ul className="dash-bar-ideas">
                {row.ideas.map((card) => <li key={card.id}><a href={ideaHref(card)}>{card.title}</a> <Ref card={card} /></li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {data.total === 0 && <p className="dash-empty">{view === 'backlog' ? 'No unpublished ideas.' : 'No posted ideas in this period yet.'}</p>}
    </Panel>
  )
}

export function DashboardPage({ name, timeZone }) {
  const { cards, reload, loadError } = usePlanner()
  const lastLoad = useRef(Date.now())
  // Come back to the tab (or the window) and the dashboard fetches the latest, so changes made elsewhere show up.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastLoad.current < REFRESH_AFTER_MS) return
      lastLoad.current = Date.now()
      reload()
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => { document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const today = timeZone ? localToday(timeZone) : browserToday()
  const data = useMemo(() => (cards ? dashboard(cards, { today }) : null), [cards, today])

  return (
    <section className="dash">
      <header className="dash-header">
        <h1>Hi {name || '…'}<span className="wave" aria-hidden="true">,</span></h1>
        <p className="muted">{new Date(`${today}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      </header>

      {loadError ? (
        <div className="dash-error" role="alert">
          <p>Couldn’t load your planner, so the dashboard has nothing to show.</p>
          <button type="button" className="button" onClick={() => reload()}>Try again</button>
        </div>
      ) : !data ? (
        <p className="muted" role="status">Loading your dashboard…</p>
      ) : (
        <>
          <SummaryCards summary={data.summary} />
          <div className="dash-columns">
            <div className="dash-column">
              <UpNext next={data.next} today={today} />
              <BacklogTop backlog={data.backlog} />
              <SeriesHealth series={data.series} />
            </div>
            <div className="dash-column">
              <Rhythm rhythm={data.rhythm} />
              <Pipeline pipeline={data.pipeline} open={data.summary.open.total} />
              <Balance balance={data.balance} />
            </div>
          </div>
        </>
      )}
    </section>
  )
}
