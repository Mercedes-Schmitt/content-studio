import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePlanner } from '../planner/usePlanner.js'
import { choiceLabel, findChoice, ideaFor, linkChoices, relink } from '../../shared/articles.mjs'

// Blog Articles: every story in the site repo on GitHub. Drafts at the top, with what still blocks each one, a link
// to read it on the hidden preview site, and Publish now or a set publish time; published stories below. Each
// article can be linked to the planner idea it came from (stored on the idea as `article`), so analytics can be tied
// together later. Publishing changes the story on GitHub; the site then rebuilds and deploys by itself.
const SITE = 'https://actuallyonmymind.com'

export function formatWhen(at) {
  if (!at) return ''
  const [date, time] = at.split('T')
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  const hour = hh % 12 || 12
  return `${day}, ${hour}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`
}

export function formatDay(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return ''
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** The Status column for one draft: { tone, label, detail }. */
export function draftStatus(draft, now) {
  if (draft.publishAt && draft.publishAt <= now) {
    return { tone: 'problem', label: 'Scheduled time passed', detail: draft.ready ? `Set for ${formatWhen(draft.publishAt)}. It goes out on the next check (every 15 minutes).` : `Set for ${formatWhen(draft.publishAt)}, but not ready: ${draft.problems.join(', ')}.` }
  }
  if (draft.publishAt) return { tone: 'scheduled', label: 'Scheduled', detail: formatWhen(draft.publishAt) }
  if (!draft.ready) return { tone: 'blocked', label: 'Not ready', detail: draft.problems.join(', ') }
  return { tone: 'ready', label: 'Ready', detail: draft.needsVerification ? 'Facts still to confirm when you publish' : '' }
}

export function ArticlesPage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(null)
  const [dialog, setDialog] = useState(null) // { kind: 'publish' | 'schedule', draft }
  const [linking, setLinking] = useState(null) // the story whose Link idea dialog is open
  const planner = usePlanner()
  const ideas = (planner.cards || []).filter((card) => card.kind === 'content')

  const load = () => fetch('/api/drafts')
    .then(async (response) => { const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || 'Could not load the articles.'); return body })
    .then((body) => { setData(body); setError('') })
    .catch((problem) => setError(problem.message))
  useEffect(() => { load() }, [])

  const done = (body, message) => {
    setData((current) => ({ ...current, now: body.now, drafts: body.drafts, published: body.published }))
    setNotice(message)
    setDialog(null)
  }
  const link = (story, ideaId) => {
    const changed = relink(ideas, story.slug, ideaId, { published: !story.draft })
    if (changed.length) planner.upsert(...changed)
  }

  const setup = data?.setup
  const ideaCell = (story) => <IdeaCell story={story} ideas={ideas} loading={!planner.cards} onOpen={() => setLinking(story)} />
  return (
    <section className="drafts">
      <p className="kicker">Blog</p>
      <h1>Articles</h1>
      <p className="lede">Your blog stories. Publish a draft now or pick a time; the site rebuilds by itself and the story is usually live a few minutes later. Link each article to the idea it came from.</p>

      {notice && (
        <p className="drafts-notice" role="status">
          {notice.text}{notice.slug && <> <a href={`${SITE}/stories/${notice.slug}/`} target="_blank" rel="noopener">Open the story</a></>}
        </p>
      )}
      {error && <p className="drafts-error" role="alert">{error}</p>}
      {planner.status && planner.status !== 'Saved' && planner.status !== 'Saving…' && <p className="drafts-error" role="alert">{planner.status}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {setup && !setup.read && <p className="muted" role="status">The studio can’t read the site repo yet: it needs a GitHub token (see the Blog Articles steps in README.md).</p>}
      {setup?.read && !setup.publish && <p className="drafts-setup" role="status">You can see your articles, but publishing isn’t switched on yet: the studio needs its GitHub publish token (see README.md).</p>}

      {data && setup?.read && (
        <>
          <h2 className="drafts-heading">Drafts <span className="drafts-count">{data.drafts.length}</span></h2>
          {!data.previewUrl && data.drafts.length > 0 && <p className="drafts-setup" role="status">Draft previews aren’t set up yet, so Read draft is off for now.</p>}
          {data.drafts.length === 0 ? <p className="muted">No drafts: everything is published.</p> : (
            <table className="drafts-table">
              <thead><tr><th scope="col">Story</th><th scope="col">Status</th><th scope="col">Idea</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.drafts.map((draft) => {
                  const status = draftStatus(draft, data.now)
                  const canAct = setup.publish && draft.ready
                  return (
                    <tr key={draft.slug}>
                      <td data-label="Story">
                        <span className="drafts-title">{draft.title || draft.slug}</span>
                        <span className="drafts-slug">{draft.slug}</span>
                      </td>
                      <td data-label="Status">
                        <span className={`drafts-status ${status.tone}`}>{status.label}</span>
                        {status.detail && <span className="drafts-detail">{status.detail}</span>}
                      </td>
                      <td data-label="Idea">{ideaCell(draft)}</td>
                      <td className="drafts-actions">
                        {data.previewUrl
                          ? <a className="button small" href={`${data.previewUrl}/stories/${draft.slug}/`} target="_blank" rel="noopener">Read draft</a>
                          : <button type="button" className="button small" disabled>Read draft</button>}
                        <button type="button" className="button small primary" disabled={!canAct} onClick={() => setDialog({ kind: 'publish', draft })}>Publish now</button>
                        <button type="button" className="button small" disabled={!canAct} onClick={() => setDialog({ kind: 'schedule', draft })}>{draft.publishAt ? 'Change time' : 'Schedule'}</button>
                        {draft.publishAt && <CancelButton draft={draft} disabled={!setup.publish} onDone={done} onError={setError} />}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}

          <h2 className="drafts-heading">Published <span className="drafts-count">{data.published.length}</span></h2>
          {data.published.length === 0 ? <p className="muted">Nothing published yet.</p> : (
            <table className="drafts-table published">
              <thead><tr><th scope="col">Story</th><th scope="col">Published</th><th scope="col">Idea</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.published.map((story) => (
                  <tr key={story.slug}>
                    <td data-label="Story">
                      <span className="drafts-title">{story.title || story.slug}</span>
                      <span className="drafts-slug">{story.slug}</span>
                    </td>
                    <td data-label="Published"><span className="drafts-date">{formatDay(story.date)}</span></td>
                    <td data-label="Idea">{ideaCell(story)}</td>
                    <td className="drafts-actions">
                      <a className="button small" href={`${SITE}/stories/${story.slug}/`} target="_blank" rel="noopener">Open</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {linking && createPortal(
        <LinkDialog story={linking} choices={linkChoices(ideas)} onClose={() => setLinking(null)} onSave={(ideaId) => { link(linking, ideaId); setLinking(null) }} />,
        document.body,
      )}
      {dialog && createPortal(
        <ActionDialog dialog={dialog} now={data.now} timezone={data.timezone} onClose={() => setDialog(null)} onDone={done} />,
        document.body,
      )}
    </section>
  )
}

// Which idea an article came from: its reference, opening the idea in a new tab, or a Link idea button.
function IdeaCell({ story, ideas, loading, onOpen }) {
  const current = ideaFor(ideas, story.slug)
  if (current) {
    return <a className="drafts-idea-ref" href={`#planner/idea/${current.id}`} target="_blank" rel="noopener" aria-label={`${current.ref || 'Idea'}: ${current.title} (opens in a new tab)`}>{current.ref || 'Open idea'}</a>
  }
  return <button type="button" className="button small" disabled={loading} onClick={onOpen}>{loading ? 'Loading…' : 'Link idea'}</button>
}

// Picks the idea an article came from: only article ideas not linked yet, searchable. Clicking outside does nothing;
// it closes only with Save or the X (or Escape, the keyboard's X), so nothing is lost or saved by accident.
function LinkDialog({ story, choices, onClose, onSave }) {
  const [typed, setTyped] = useState('')
  const [problem, setProblem] = useState('')
  const chosen = findChoice(choices, typed)
  const title = story.title || story.slug

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = (event) => {
    event.preventDefault()
    if (!chosen) { setProblem(choices.length ? 'Pick an idea from the list.' : 'There’s no idea to link yet.'); return }
    onSave(chosen.id)
  }

  return (
    <div className="dialog-backdrop">
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="link-idea-title" onSubmit={submit}>
        <div className="dialog-head">
          <h2 id="link-idea-title">Link an idea</h2>
          <button type="button" className="close" aria-label="Close without saving" onClick={onClose}>×</button>
        </div>
        <p>Which idea did “{title}” come from?</p>
        {choices.length === 0 ? (
          <p className="muted" role="status">Every article idea is already linked. Give an idea the Written article type or the Blog platform in the Content Planner, then link it here.</p>
        ) : (
          <label>Idea
            <input type="text" list="link-idea-options" value={typed} placeholder="Type to search by name or IDEA number" autoFocus autoComplete="off"
              onChange={(event) => { setTyped(event.target.value); setProblem('') }} />
            <datalist id="link-idea-options">
              {choices.map((idea) => <option key={idea.id} value={choiceLabel(idea)} />)}
            </datalist>
          </label>
        )}
        {problem && <p className="drafts-error" role="alert">{problem}</p>}
        <div className="dialog-actions">
          <button type="submit" className="button primary" disabled={choices.length === 0}>Save</button>
        </div>
      </form>
    </div>
  )
}

async function send(path, method, body) {
  const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Something went wrong.')
  return result
}

function CancelButton({ draft, disabled, onDone, onError }) {
  const [busy, setBusy] = useState(false)
  const cancel = async () => {
    setBusy(true)
    try {
      const body = await send('/api/drafts/schedule', 'DELETE', { slug: draft.slug })
      onDone(body, { text: `“${body.done.title}” is no longer scheduled. It stays a draft.` })
    } catch (problem) { onError(problem.message) } finally { setBusy(false) }
  }
  return <button type="button" className="button small" disabled={disabled || busy} onClick={cancel}>Cancel schedule</button>
}

function ActionDialog({ dialog, now, timezone, onClose, onDone }) {
  const { kind, draft } = dialog
  const [at, setAt] = useState(draft.publishAt || '')
  const [facts, setFacts] = useState(false)
  const [problem, setProblem] = useState('')
  const busy = useRef(false)
  const [sending, setSending] = useState(false)
  const needsFacts = draft.needsVerification
  const title = draft.title || draft.slug

  const submit = async (event) => {
    event.preventDefault()
    if (busy.current) return
    if (needsFacts && !facts) { setProblem('Tick the box to confirm the facts are checked.'); return }
    busy.current = true
    setSending(true)
    try {
      if (kind === 'publish') {
        const body = await send('/api/drafts/publish', 'POST', { slug: draft.slug, factsChecked: facts })
        onDone(body, { text: `“${body.done.title}” is published. The site is rebuilding; it’s usually live within a few minutes.`, slug: draft.slug })
      } else {
        const body = await send('/api/drafts/schedule', 'POST', { slug: draft.slug, at, factsChecked: facts })
        onDone(body, { text: `“${body.done.title}” will be published on ${formatWhen(body.done.publishAt)}.` })
      }
    } catch (failure) {
      setProblem(failure.message)
      busy.current = false
      setSending(false)
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="draft-dialog-title" onMouseDown={(event) => event.stopPropagation()} onSubmit={submit}>
        <div className="dialog-head"><h2 id="draft-dialog-title">{kind === 'publish' ? 'Publish now?' : 'Schedule publishing'}</h2></div>
        <p>{kind === 'publish'
          ? <>“{title}” goes live on actuallyonmymind.com, dated today. The site rebuilds by itself, which takes a few minutes.</>
          : <>“{title}” stays a draft until then, and goes live within 15 minutes of the time you pick. Times are {timezone.replace('_', ' ')} time.</>}
        </p>
        {kind === 'schedule' && (
          <label>Publish on
            <input type="datetime-local" value={at} min={now} required onChange={(event) => { setAt(event.target.value); setProblem('') }} />
          </label>
        )}
        {needsFacts && (
          <label className="drafts-check">
            <input type="checkbox" checked={facts} onChange={(event) => { setFacts(event.target.checked); setProblem('') }} />
            <span>I’ve checked the facts in this story</span>
          </label>
        )}
        {problem && <p className="drafts-error" role="alert">{problem}</p>}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>Not now</button>
          <button type="submit" className="button primary" disabled={sending}>{sending ? 'Saving…' : kind === 'publish' ? 'Publish now' : 'Schedule'}</button>
        </div>
      </form>
    </div>
  )
}
