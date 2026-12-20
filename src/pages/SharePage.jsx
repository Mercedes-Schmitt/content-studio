import { useEffect, useState } from 'react'

// Three Reddit threads a week to answer from your own experience. The studio can't search Reddit itself (Reddit only
// allows that through its official API), so each pick opens Reddit's own "newest this week" search in one subreddit.
const dayLabel = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const weekLabel = (start) => new Date(`${start}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })

async function send(method, body) {
  const response = await fetch('/api/share', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(json.error || 'Could not save that.')
  return json
}

function Pick({ pick, onSaved }) {
  const [thread, setThread] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const save = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { onSaved(await send('POST', { pick: pick.id, slug: pick.slug, thread: thread.trim() || undefined })); setThread('') }
    catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const undo = async () => {
    setBusy(true)
    try { onSaved(await send('DELETE', { pick: pick.id })) } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  return (
    <li className={`share-pick${pick.done ? ' done' : ''}`}>
      <div className="share-head">
        <span className="tag">r/{pick.sub}</span>
        {pick.done && <span className="tag tag-live">Done</span>}
      </div>
      <h2>{pick.title}</h2>
      <div className="share-links">
        <a className="button primary" href={pick.search} target="_blank" rel="noopener noreferrer">Find a thread in r/{pick.sub}<span className="sr-only"> (opens Reddit)</span></a>
        <a href={pick.rules} target="_blank" rel="noopener noreferrer">Subreddit rules<span className="sr-only"> (opens Reddit)</span></a>
      </div>
      {pick.points.length > 0 && (
        <details className="share-points" open={!pick.done}>
          <summary>Talking points from your story</summary>
          <dl>
            {pick.points.map((point) => (
              <div key={point.q}>
                <dt>{point.q}</dt>
                <dd>{point.a}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {pick.done ? (
        <p className="share-done">Answered {dayLabel(pick.done)}. <button type="button" className="link-button" onClick={undo} disabled={busy}>Undo</button></p>
      ) : (
        <form className="share-form" onSubmit={save}>
          <label htmlFor={`thread-${pick.id}`}>Thread you answered <span className="muted">(optional, so it’s never suggested twice)</span></label>
          <div className="share-row">
            <input id={`thread-${pick.id}`} type="url" inputMode="url" placeholder="https://www.reddit.com/r/…/comments/…" value={thread} onChange={(event) => setThread(event.target.value)} />
            <button type="submit" className="button" disabled={busy}>Mark done</button>
          </div>
          {error && <p className="share-error" role="alert">{error}</p>}
        </form>
      )}
    </li>
  )
}

export function SharePage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/share')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error())))
      .then(setData)
      .catch(() => setError('Could not load this week’s threads.'))
  }, [])

  const done = data ? data.picks.filter((pick) => pick.done).length : 0

  return (
    <section className="share">
      <p className="kicker">Reddit</p>
      <h1>Share</h1>
      <p className="lede">Three questions a week you can answer from your own trips. Answer in your own words, with no links. Your blog is on your profile.</p>

      {error && <p className="share-error" role="alert">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}

      {data && (
        <>
          <p className="share-week">Week of {weekLabel(data.week)} · {done} of {data.picks.length} done</p>
          <ul className="share-tips">
            <li>Sort is already “new, past week”. Look for a question with few replies.</li>
            <li>Answer the question first, then add what you learned.</li>
            <li>Skip any thread that’s a poor fit. A new set arrives every Monday.</li>
          </ul>
          {data.picks.length === 0 && <p className="muted">No published stories with Reddit topics yet.</p>}
          <ol className="share-picks">
            {data.picks.map((pick) => <Pick key={pick.id} pick={pick} onSaved={setData} />)}
          </ol>

          {data.answered.length > 0 && (
            <section className="share-history" aria-label="Threads you answered">
              <h2>Threads you answered</h2>
              <ul>
                {data.answered.map((entry) => (
                  <li key={entry.key}>
                    <time dateTime={entry.at}>{dayLabel(entry.at)}</time>
                    <a href={entry.thread} target="_blank" rel="noopener noreferrer">r/{entry.key.split('/')[0]}<span className="sr-only"> thread (opens Reddit)</span></a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  )
}
