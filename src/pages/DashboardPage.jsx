import { useEffect, useMemo, useState } from 'react'
import { daysAgo, summarize } from '../../shared/dashboard.mjs'
import { formatDate, today } from '../planner/bits.jsx'
import { usePlanner } from '../planner/usePlanner.js'

const LEVELS = [
  { id: 'high', label: 'High priority' },
  { id: 'medium', label: 'Medium priority' },
  { id: 'low', label: 'Low priority' },
]
const SITES = ['actuallyonmymind.com', 'mercedesschmitt.com']

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// A small helper so the pages we link to can be fetched without one failure breaking the whole dashboard.
function useQuiet(url, pick) {
  const [value, setValue] = useState(null)
  useEffect(() => {
    let alive = true
    fetch(url).then((response) => (response.ok ? response.json() : Promise.reject(new Error()))).then((body) => alive && setValue(pick(body))).catch(() => alive && setValue(false))
    return () => { alive = false }
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps
  return value
}

function Tiles({ counts, href, kind }) {
  return (
    <ul className="stat-tiles">
      {LEVELS.map((level) => (
        <li key={level.id}>
          <a className={`stat-tile ${level.id}`} href={href}>
            <span className="stat-num">{counts ? counts[level.id] : '–'}</span>
            <span className="stat-label">{level.label}<span className="sr-only"> {kind} tasks left</span></span>
          </a>
        </li>
      ))}
    </ul>
  )
}

export function DashboardPage({ name }) {
  const { cards } = usePlanner()
  const share = useQuiet('/api/share', (body) => ({ done: body.picks.filter((pick) => pick.done).length, total: body.picks.length }))
  const log = useQuiet('/api/publish-log', (body) => body.entries.filter((entry) => entry.kind === 'deploy'))

  const stats = useMemo(() => (cards ? summarize(cards, { today: today() }) : null), [cards])
  const content = stats?.content
  const seo = stats?.seo

  const lastPublished = (site) => (log ? log.find((entry) => entry.site === site) : null)

  return (
    <section className="dashboard">
      <p className="kicker">actuallyonmymind.com</p>
      <h1>Hi {name || '…'}<span className="wave" aria-hidden="true">,</span></h1>
      <p className="lede">Here’s where things stand. Each tile opens the page behind it.</p>

      <section className="dash-section" aria-labelledby="dash-content">
        <div className="dash-head">
          <h2 id="dash-content">Content</h2>
          <a href="#planner">Open Content Planner →</a>
        </div>
        <Tiles counts={content?.open} href="#planner" kind="content" />
        {content && (
          <>
            <p className="dash-facts">
              {content.open.total === 0 ? 'Nothing open. Add an idea to get going.' : `${plural(content.open.total, 'idea')} not scheduled yet`}
              {content.pipeline.script + content.pipeline.production > 0 && <> · {content.pipeline.script} writing a script, {content.pipeline.production} in production</>}
              {content.pastDate > 0 && <> · <strong>{plural(content.pastDate, 'idea')} past {content.pastDate === 1 ? 'its' : 'their'} post date</strong></>}
              {content.noDate > 0 && <> · {content.noDate} still without a date</>}
            </p>
            {content.upcoming.length > 0 && (
              <div className="dash-list">
                <h3>Next posts</h3>
                <ol>
                  {content.upcoming.map((card) => (
                    <li key={card.id}><time dateTime={card.postDate}>{formatDate(card.postDate)}</time><span>{card.title}</span></li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </section>

      <section className="dash-section" aria-labelledby="dash-seo">
        <div className="dash-head">
          <h2 id="dash-seo">SEO</h2>
          <a href="#seo">Open SEO →</a>
        </div>
        <Tiles counts={seo?.open} href="#seo" kind="SEO" />
        {seo && (
          <p className="dash-facts">
            {seo.open.total === 0 ? 'Nothing open. Nice.' : `${plural(seo.open.total, 'to-do')} left`}
            {seo.easy > 0 && <> · {plural(seo.easy, 'quick fix', 'quick fixes')}</>}
            {' '}· {seo.doneThisWeek} finished in the last 7 days
          </p>
        )}
      </section>

      <section className="dash-section" aria-labelledby="dash-week">
        <div className="dash-head"><h2 id="dash-week">Keeping up</h2></div>
        <ul className="dash-cards">
          <li>
            <a className="dash-card" href="#share">
              <span className="dash-card-title">Reddit answers this week</span>
              <span className="dash-card-value">{share ? `${share.done} of ${share.total}` : '–'}</span>
              <span className="dash-card-note muted">Open Share for this week’s threads</span>
            </a>
          </li>
          <li>
            <a className="dash-card" href="#publish-log">
              <span className="dash-card-title">Last published</span>
              <span className="dash-card-sites">
                {SITES.map((site) => {
                  const entry = lastPublished(site)
                  return (
                    <span key={site}><span className="muted">{site}</span> {entry ? <>{formatDate(entry.at.slice(0, 10), true)} <span className="muted">({daysAgo(entry.at)})</span></> : '–'}</span>
                  )
                })}
              </span>
            </a>
          </li>
        </ul>
      </section>
    </section>
  )
}
