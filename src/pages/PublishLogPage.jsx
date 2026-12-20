import { useEffect, useMemo, useState } from 'react'

// Every time a website is published (npm run deploy:blog / deploy:pro in ~/actuallyonmymind-site), an entry is added
// to the publish log. "Merged" entries are the history from before the log existed: when a change was merged,
// not necessarily the day it went live.
const SITES = ['actuallyonmymind.com', 'mercedesschmitt.com']

const dayLabel = (iso) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
const timeLabel = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
const monthLabel = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })

export function PublishLogPage() {
  const [entries, setEntries] = useState(null)
  const [error, setError] = useState('')
  const [site, setSite] = useState('all')
  const [setup, setSetup] = useState(true)

  useEffect(() => {
    fetch('/api/publish-log')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error())))
      .then((body) => { setEntries(body.entries); setSetup(body.setup !== false) })
      .catch(() => setError('Could not load the publish log.'))
  }, [])

  const months = useMemo(() => {
    const shown = (entries || []).filter((entry) => site === 'all' || entry.site === site)
    const groups = []
    for (const entry of shown) {
      const month = monthLabel(entry.at)
      if (groups.at(-1)?.month !== month) groups.push({ month, entries: [] })
      groups.at(-1).entries.push(entry)
    }
    return groups
  }, [entries, site])

  return (
    <section className="publog">
      <p className="kicker">History</p>
      <h1>Publish log</h1>
      <p className="lede">Everything that went live on your websites, newest first. Each deploy adds an entry on its own.</p>

      <div className="publog-filter" role="group" aria-label="Show">
        {['all', ...SITES].map((value) => (
          <button key={value} type="button" aria-pressed={site === value} onClick={() => setSite(value)}>
            {value === 'all' ? 'Both sites' : value}
          </button>
        ))}
      </div>

      {error && <p className="publog-error" role="alert">{error}</p>}
      {!entries && !error && <p className="muted">Loading…</p>}
      {entries && !setup && <p className="muted" role="status">The publish log isn’t set up in the database yet. Run supabase/studio-hosting.sql in the Supabase SQL editor (the steps are in studio/README.md), then deploy a site and it will appear here.</p>}
      {entries && setup && months.length === 0 && <p className="muted">Nothing published yet.</p>}

      {months.map(({ month, entries: list }) => (
        <section key={month} className="publog-month" aria-label={month}>
          <h2>{month}</h2>
          <ol>
            {list.map((entry) => (
              <li key={entry.id} className={`publog-entry ${entry.kind}`}>
                <div className="publog-when">
                  <time dateTime={entry.at}>{dayLabel(entry.at)}</time>
                  {entry.kind === 'deploy' && <span className="muted"> · {timeLabel(entry.at)}</span>}
                </div>
                <div className="publog-what">
                  <p className="publog-tags">
                    <span className="tag">{entry.site}</span>
                    <span className={`tag ${entry.kind === 'deploy' ? 'tag-live' : ''}`}>{entry.kind === 'deploy' ? 'Published' : 'Merged'}</span>
                  </p>
                  {entry.summary && <p className="publog-summary">{entry.summary}</p>}
                  {entry.changes.length > 0 ? (
                    <ul className="publog-changes">
                      {entry.changes.map((change, i) => (
                        <li key={`${change.sha}-${i}`}>
                          {change.text}
                          {change.alsoOther && (
                            <span className="publog-shared">
                              {' '}Also changed {entry.site === SITES[0] ? SITES[1] : SITES[0]}. Here: {change.files.join(', ')}{change.fileCount > change.files.length ? ` and ${change.fileCount - change.files.length} more` : ''}.
                            </span>
                          )}
                          {entry.repo && change.pr && (
                            <> <a href={`https://github.com/${entry.repo}/pull/${change.pr}`} target="_blank" rel="noopener noreferrer">#{change.pr}<span className="sr-only"> (opens GitHub)</span></a></>
                          )}
                          {entry.repo && !change.pr && change.sha && (
                            <> <a href={`https://github.com/${entry.repo}/commit/${change.sha}`} target="_blank" rel="noopener noreferrer">{change.sha.slice(0, 7)}<span className="sr-only"> (opens GitHub)</span></a></>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">Redeployed with no new changes.</p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  )
}
