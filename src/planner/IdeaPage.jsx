import { accountLabel, accountPlatformFor, accountPlatformLabel, accountsForPublication, accountsOf, withAutoAccounts } from '../../shared/accounts.mjs'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EFFORTS, FOOTAGE, LIMITS, PILLARS, writingLabel } from '../../shared/plannerFields.mjs'
import { DISTRIBUTION_PLATFORM, IDEA_PUBLICATION_STATUSES, PUBLICATION_STATUSES, REEL_DISTRIBUTIONS, applyPhase, confirmDate, ideaPublicationStatus, isUrl, publicationOf, publicationsOf, setPublication, syncPhase } from '../../shared/publishing.mjs'
import { EXTRA_DEFAULTS, destinationsOf, finishedIdea, hasUnsavedChanges, shotProgress } from '../../shared/ideaBank.mjs'
import { setLeaveGuard } from '../leaveGuard.js'
import { PHASES, PLATFORMS, PRIORITIES, TYPES, PlatformIcon, formatDate, labelOf, today } from './bits.jsx'
import { CopyButton, MoreMenu, ShotList } from './controls.jsx'
import { SeriesPicker } from './SeriesPicker.jsx'
import { Performance, performanceSummary } from './Performance.jsx'
import { analyticsConflicts } from '../../shared/analytics.mjs'
import { articleAfterUrl, articleUrl, urlChoices } from '../../shared/articles.mjs'
import { usePublishedArticles } from './publishedArticles.js'

const LEAVE_WARNING = 'You have changes that aren’t saved. Leave without saving?'
const SECTIONS_KEY = 'studio-idea-sections'
const DEFAULT_OPEN = { concept: true, creative: false, production: false, publishing: true, performance: true }
const savedSections = () => { try { return { ...DEFAULT_OPEN, ...JSON.parse(localStorage.getItem(SECTIONS_KEY) || '{}') } } catch { return DEFAULT_OPEN } }

const draftOf = (card) => ({ ...EXTRA_DEFAULTS, ...card, hooks: card.hooks?.length ? card.hooks : [''], shots: card.shots || [], types: card.types || [], platforms: card.platforms || [], publications: card.publications || {}, analytics: card.analytics || {} })

/**
 * One idea on its own page, for a new idea and for viewing or changing an existing one. Sections fold away; the title,
 * phase, Back and Save stay at the top. Leaving with unsaved changes asks first.
 */
export function IdeaPage({ card, isNew, cards, rank, onSave, onSaveAnalytics, onDuplicate, onDelete, onBack, seriesNames, seriesActions }) {
  const [draft, setDraft] = useState(() => draftOf(card))
  const [saved, setSaved] = useState(() => draftOf(card)) // what's stored, to tell whether anything changed
  const [stored, setStored] = useState(!isNew)
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [open, setOpenState] = useState(savedSections)
  const dirty = hasUnsavedChanges(draft, saved)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const titleRef = useRef(null)

  // Ask before leaving with unsaved changes: in the studio (menu, Back, browser back) and when closing the tab.
  useEffect(() => setLeaveGuard(() => !dirtyRef.current || window.confirm(LEAVE_WARNING)), [])
  useEffect(() => {
    if (!dirty) return undefined
    const warn = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => { window.scrollTo(0, 0); if (isNew) titleRef.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const setOpen = (id, value) => setOpenState((current) => {
    if (current[id] === value) return current
    const next = { ...current, [id]: value }
    try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(next)) } catch { /* fine without */ }
    return next
  })
  const change = (fields) => { setDraft((current) => ({ ...current, ...fields })); setNote(''); setProblem('') }
  const set = (field) => (event) => change({ [field]: event.target.value })
  // Kept in the same order as the list, so the same choices always save the same way.
  // A new platform starts not posted, so a posted idea becomes partially posted (the Posted phase follows).
  // A change that would leave recorded analytics invalid (unposting, a later published date, removing the platform)
  // is refused with the reason, until those analytics are deleted under Performance (shared/analytics.mjs).
  const allowedWithAnalytics = (next) => {
    const conflict = analyticsConflicts(next)[0]
    if (conflict) { setProblem(conflict.message); setOpen('performance', true) }
    return !conflict
  }
  const togglePlatform = (id) => {
    const platforms = PLATFORMS.map((p) => p.id).filter((p) => (p === id ? !draft.platforms.includes(id) : draft.platforms.includes(p)))
    // A platform just added gets your account on its own when there's exactly one that fits (shared/accounts.mjs).
    const next = syncPhase(withAutoAccounts({ ...draft, platforms }, draft, cards))
    if (allowedWithAnalytics(next)) change({ platforms, publications: next.publications, phase: next.phase })
  }
  // Publication details per platform, and the phase, follow the rules in shared/publishing.mjs.
  const changePublication = (platform, fields) => { const next = setPublication(draft, platform, fields, today()); if (allowedWithAnalytics(next)) change({ publications: next.publications, phase: next.phase }) }
  const changePhase = (phase) => { const next = applyPhase(draft, phase, today()); if (allowedWithAnalytics(next)) change({ publications: next.publications, phase: next.phase }) }
  // Analytics save straight away, on their own: the idea's other unsaved changes stay unsaved.
  const saveAnalytics = (analytics, message) => {
    onSaveAnalytics(analytics)
    setSaved((current) => ({ ...current, analytics }))
    setDraft((current) => ({ ...current, analytics }))
    setProblem('')
    setNote(message)
  }
  const toggleType = (type) => change({ types: draft.types.includes(type) ? draft.types.filter((t) => t !== type) : [...draft.types, type] })
  // Editing the preferred hook keeps it preferred; removing it clears the choice.
  const setHook = (index, value) => setDraft((current) => {
    const before = current.hooks[index]
    const preferredHook = current.preferredHook && current.preferredHook === before.trim() ? value.trim() : current.preferredHook
    return { ...current, hooks: current.hooks.map((hook, i) => (i === index ? value : hook)), preferredHook }
  })
  const removeHook = (index) => setDraft((current) => {
    const hooks = current.hooks.filter((_, i) => i !== index)
    return { ...current, hooks: hooks.length ? hooks : [''], preferredHook: current.preferredHook === current.hooks[index].trim() ? '' : current.preferredHook }
  })

  function save() {
    const finished = finishedIdea(draft)
    if (!finished.title) { setProblem('Give the idea a title first.'); setOpen('concept', true); setTimeout(() => titleRef.current?.focus()); return null }
    const badLink = publicationsOf(finished).find((item) => item.url && !isUrl(item.url))
    if (badLink) { setProblem(`The ${labelOf(PLATFORMS, badLink.platform)} link needs to be a full web address starting with https://`); setOpen('publishing', true); return null }
    if (!allowedWithAnalytics(finished)) return null
    onSave(finished)
    dirtyRef.current = false
    setSaved(draftOf(finished))
    setDraft(draftOf(finished))
    setStored(true)
    setNote('Saved')
    return finished
  }

  // Cmd/Ctrl + S saves.
  useEffect(() => {
    const onKey = (event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function duplicate() {
    const finished = dirty || !stored ? save() : finishedIdea(draft)
    if (finished) onDuplicate(finished)
  }

  const hooks = draft.hooks.map((hook) => hook.trim()).filter(Boolean)
  // An idea only for the blog keeps its article draft and outline in caption and script, so they're labelled that way.
  const pubStatus = ideaPublicationStatus(draft)
  const captionLabel = writingLabel(draft.platforms, 'caption')
  const scriptLabel = writingLabel(draft.platforms, 'script')
  const blog = captionLabel !== 'Caption' // only for the blog: the caption box holds a whole article
  const shots = shotProgress(draft.shots)
  // Footage not required: no shot list to fill in (what's there is kept, just not shown).
  const showShots = draft.footage !== 'not-required'
  // The Blog link offers the published articles no other idea is linked to; picking one links the article here too.
  const published = usePublishedArticles(draft.platforms.includes('blog'))
  const blogChoices = urlChoices(published, cards || [], draft.id)
  const filled = (...values) => values.filter((value) => (Array.isArray(value) ? value.length : value)).length
  const title = draft.title.trim() || (isNew ? 'New idea' : 'Untitled idea')
  // Platforms whose publishing details differ from what's saved: analytics wait until they're saved.
  const pendingPlatforms = saved.platforms.filter((id) => !draft.platforms.includes(id) || JSON.stringify(publicationOf(draft, id)) !== JSON.stringify(publicationOf(saved, id)))

  return (
    <form
      className="idea-page"
      aria-label={isNew && !stored ? 'New idea' : 'Idea details'}
      onSubmit={(event) => { event.preventDefault(); save() }}
      // Enter in a one-line field doesn't save the whole idea by accident; Save (or Cmd/Ctrl + S) does.
      onKeyDown={(event) => { if (event.key === 'Enter' && event.target.tagName === 'INPUT' && event.target.type !== 'submit') event.preventDefault() }}
    >
      <div className="idea-topbar">
        <button type="button" className="back-button" onClick={onBack}><span aria-hidden="true">←</span> Back</button>
        <div className="idea-topbar-title">
          <h1 title={title}>{title}</h1>
          {rank && <span className="rank-pill" aria-label={`Rank ${rank}`}>#{rank}</span>}
          <span className={`phase-pill phase-${draft.phase}`}>{labelOf(PHASES, draft.phase)}</span>
          {card.ref && <CopyButton text={card.ref} what={`reference ${card.ref}`} label={card.ref} className="ref-copy" />}
        </div>
        <span className="idea-status" role="status">{problem ? '' : dirty ? 'Unsaved changes' : note}</span>
        <div className="idea-topbar-actions">
          {stored && (
            <MoreMenu
              label="More actions for this idea"
              items={[
                { label: 'Duplicate', onSelect: duplicate },
                { label: 'Delete idea', onSelect: () => setConfirmDelete(true), danger: true },
              ]}
            />
          )}
          <button type="submit" className="button primary">Save</button>
        </div>
      </div>
      {problem && <p className="field-error idea-problem" role="alert">{problem}</p>}

      <Section id="concept" title="Concept" open={open.concept} onToggle={setOpen} summary={[draft.destination, seriesNames[draft.seriesId], labelOf(PILLARS, draft.pillar), `${labelOf(PRIORITIES, draft.priority).toLowerCase()} priority`, draft.postDate && `target ${formatDate(draft.postDate, true)}`].filter(Boolean).join(' · ')}>
        <label>Idea title<input ref={titleRef} value={draft.title} onChange={set('title')} placeholder="e.g. Penang street food in one minute" maxLength={200} /></label>
        <label>Inspiration<textarea value={draft.inspiration} onChange={set('inspiration')} rows={2} placeholder="A link, a creator, a moment that sparked it…" maxLength={2000} /></label>
        <div className="field-row">
          <label>Destination
            <input value={draft.destination} onChange={set('destination')} list="destination-suggestions" placeholder="e.g. Kyoto" maxLength={100} autoComplete="off" />
            <datalist id="destination-suggestions">{destinationsOf(cards).map((place) => <option key={place} value={place} />)}</datalist>
          </label>
          <SeriesPicker cards={cards} value={draft.seriesId} onSelect={(id) => change({ seriesId: id })} {...seriesActions} />
        </div>
        <div className="field-row">
          <label>Content pillar
            <select value={draft.pillar} onChange={set('pillar')}><option value="">Not set</option>{PILLARS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
          </label>
          <label>Estimated effort
            <select value={draft.effort} onChange={set('effort')}><option value="">Not set</option>{EFFORTS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select>
          </label>
        </div>
        <div className="field-row">
          <label>Priority<select value={draft.priority} onChange={set('priority')}>{PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label>Target post date<input type="date" value={draft.postDate} onChange={set('postDate')} /></label>
        </div>
      </Section>

      <Section id="creative" title="Creative" open={open.creative} onToggle={setOpen} summary={[hooks.length && `${hooks.length} hook${hooks.length === 1 ? '' : 's'}`, draft.caption.trim() && captionLabel.toLowerCase(), draft.script.trim() && scriptLabel.toLowerCase(), draft.music.trim() && 'music'].filter(Boolean).join(' · ')}>
        <div className="hooks">
          <span className="field-label">Hooks</span>
          {draft.hooks.map((hook, index) => (
            <div key={index} className="hook-row">
              <textarea value={hook} onChange={(event) => setHook(index, event.target.value)} rows={2} placeholder={index === 0 ? (blog ? 'A headline or opening line that makes people read on' : 'The first line or first second that stops the scroll') : 'Another hook to test'} maxLength={500} aria-label={`Hook ${index + 1}`} />
              {(draft.hooks.length > 1 || hook) && <button type="button" className="icon-button" onClick={() => removeHook(index)} aria-label={`Remove hook ${index + 1}`}>×</button>}
            </div>
          ))}
          {draft.hooks.length < 10 && <button type="button" className="link-button add-hook" onClick={() => change({ hooks: [...draft.hooks, ''] })}>+ Add another hook</button>}
        </div>
        <label>Preferred hook
          <select value={hooks.includes(draft.preferredHook) ? draft.preferredHook : ''} onChange={set('preferredHook')} disabled={!hooks.length}>
            <option value="">{hooks.length ? 'Not chosen yet' : 'Write a hook first'}</option>
            {hooks.map((hook, index) => <option key={index} value={hook}>{hook.length > 90 ? `${hook.slice(0, 90)}…` : hook}</option>)}
          </select>
        </label>
        <div className="copy-field">
          <div className="field-head"><label htmlFor="idea-caption">{captionLabel}</label><CopyButton text={draft.caption} what={captionLabel.toLowerCase()} /></div>
          <textarea id="idea-caption" className={blog ? 'script' : undefined} value={draft.caption} onChange={set('caption')} rows={blog ? 12 : 4} placeholder={blog ? 'Write the article here.' : undefined} maxLength={LIMITS.caption} />
          <span className="char-count">{draft.caption.length} characters</span>
        </div>
        <div className="copy-field">
          <div className="field-head"><label htmlFor="idea-script">{scriptLabel}</label><CopyButton text={draft.script} what={scriptLabel.toLowerCase()} /></div>
          <textarea id="idea-script" className="script" value={draft.script} onChange={set('script')} rows={10} placeholder={blog ? 'The headings, and the points to cover under each.' : 'Write the full script or voice over here.'} maxLength={LIMITS.script} />
        </div>
        <label>Music<input value={draft.music} onChange={set('music')} placeholder="Song, artist, or trending sound link" maxLength={300} /></label>
      </Section>

      <Section id="production" title="Production" open={open.production} onToggle={setOpen} summary={[labelOf(FOOTAGE, draft.footage), showShots && shots.total && `${shots.done} of ${shots.total} shots filmed`].filter(Boolean).join(' · ')}>
        <fieldset className="pill-pick types">
          <legend>Content type and editing style</legend>
          {TYPES.map((type) => (
            <label key={type.id} className={`type-tag type-${type.id}${draft.types.includes(type.id) ? ' chosen' : ''}`}>
              <input type="checkbox" checked={draft.types.includes(type.id)} onChange={() => toggleType(type.id)} />
              <span aria-hidden="true" className="tick">{draft.types.includes(type.id) ? '✓' : '+'}</span>{type.label}
            </label>
          ))}
        </fieldset>
        <label>Footage status
          <select value={draft.footage} onChange={set('footage')}><option value="">Not set</option>{FOOTAGE.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
        </label>
        {showShots && <ShotList shots={draft.shots} onChange={(next) => change({ shots: next })} />}
        <label className="hours-field">Production time (hours, optional)
          <input type="number" inputMode="decimal" min="0" max="1000" step="0.25" value={draft.productionHours ?? ''} placeholder="e.g. 3.5"
            onChange={(event) => { const raw = event.target.value; const hours = raw === '' ? undefined : Number(raw); change({ productionHours: Number.isFinite(hours) && hours >= 0 && hours <= 1000 ? hours : undefined }) }} />
          <span className="field-hint">Filming, editing and writing together, to compare effort with results.</span>
        </label>
        <label>Notes<textarea value={draft.notes} onChange={set('notes')} rows={3} maxLength={5000} /></label>
      </Section>

      <Section id="publishing" title="Publishing" open={open.publishing} onToggle={setOpen} summary={[draft.platforms.map((id) => labelOf(PLATFORMS, id)).join(', '), draft.platforms.length > 0 && labelOf(IDEA_PUBLICATION_STATUSES, pubStatus).toLowerCase()].filter(Boolean).join(' · ')}>
        <fieldset className="pill-pick">
          <legend>Phase{draft.platforms.length > 0 && <span className="legend-note">Posted is set from the platforms below</span>}</legend>
          {PHASES.map((phase) => (
            <label key={phase.id} className={draft.phase === phase.id ? 'chosen' : ''}>
              <input type="radio" name="phase" value={phase.id} checked={draft.phase === phase.id} onChange={() => changePhase(phase.id)} />{phase.label}
            </label>
          ))}
        </fieldset>
        <fieldset className="pill-pick">
          <legend>Platforms (pick any, or none yet)</legend>
          {PLATFORMS.map((platform) => (
            <label key={platform.id} className={draft.platforms.includes(platform.id) ? 'chosen' : ''}>
              <input type="checkbox" name="platforms" value={platform.id} checked={draft.platforms.includes(platform.id)} onChange={() => togglePlatform(platform.id)} />
              <span className="icon-chip"><PlatformIcon id={platform.id} size={16} /></span>{platform.label}
              {draft.platforms.includes(platform.id) && <span className="tick" aria-hidden="true">✓</span>}
            </label>
          ))}
        </fieldset>
        {draft.platforms.length > 0 && (
          <fieldset className="pub-list">
            <legend>Where it’s published <span className={`pub-status pub-status-${pubStatus}`}>{labelOf(IDEA_PUBLICATION_STATUSES, pubStatus)}</span></legend>
            {publicationsOf(draft).map((item) => {
              const name = labelOf(PLATFORMS, item.platform)
              return (
                <div key={item.platform} className="pub-row">
                  <span className="pub-name"><PlatformIcon id={item.platform} size={16} />{name}</span>
                  <label>Status
                    <select value={item.status} onChange={(event) => changePublication(item.platform, { status: event.target.value })} aria-label={`${name} status`}>
                      {PUBLICATION_STATUSES.map((status) => <option key={status.id} value={status.id}>{status.label}</option>)}
                    </select>
                  </label>
                  {accountPlatformFor(item.platform) && <AccountChoice item={item} name={name} cards={cards || []} onChange={(account) => changePublication(item.platform, { account })} />}
                  {item.status === 'posted' && (
                    <label>Published on
                      <input type="date" value={item.date} max={today()} onChange={(event) => changePublication(item.platform, { date: event.target.value })} aria-label={`${name} published date`} />
                    </label>
                  )}
                  {item.status === 'posted' && item.date && (
                    <label>Time (optional)
                      <input type="time" value={item.time || ''} onChange={(event) => changePublication(item.platform, { time: event.target.value })} aria-label={`${name} published time`} />
                    </label>
                  )}
                  {item.platform === DISTRIBUTION_PLATFORM && (
                    <label className="pub-distribution">Reel distribution
                      <select value={item.distribution || ''} onChange={(event) => changePublication(item.platform, { distribution: event.target.value })} aria-label={`${name} distribution`}>
                        <option value="">Not set</option>
                        {REEL_DISTRIBUTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="pub-url">Link to the post (optional)
                    <input type="url" inputMode="url" value={item.url} placeholder="https://" maxLength={500} list={item.platform === 'blog' && blogChoices.length ? 'blog-article-urls' : undefined}
                      onChange={(event) => {
                        const url = event.target.value.trim()
                        setDraft((current) => {
                          const before = publicationOf(current, item.platform).url
                          const next = { ...current, publications: { ...current.publications, [item.platform]: { ...publicationOf(current, item.platform), url } } }
                          return item.platform === 'blog' ? { ...next, article: articleAfterUrl(current.article, before, url, blogChoices) } : next
                        })
                      }} aria-label={`${name} link`} />
                    {item.platform === 'blog' && blogChoices.length > 0 && (
                      <datalist id="blog-article-urls">
                        {blogChoices.map((story) => <option key={story.slug} value={articleUrl(story.slug)}>{story.title}</option>)}
                      </datalist>
                    )}
                  </label>
                  {item.status === 'posted' && item.date && !item.verified && (
                    <p className="pub-unverified">
                      This date was carried over from the target post date. Is it right?
                      <button type="button" className="link-button strong" onClick={() => change({ publications: confirmDate(draft, item.platform).publications })}>Yes, confirm</button>
                    </p>
                  )}
                  {item.status === 'posted' && !item.date && <p className="pub-unverified">No published date yet. Add it so reports count this post.</p>}
                </div>
              )
            })}
          </fieldset>
        )}
      </Section>

      <Section id="performance" title="Performance" open={open.performance} onToggle={setOpen} summary={performanceSummary(saved)}>
        <Performance stored={saved} isSaved={stored} pending={pendingPlatforms} onSaveAnalytics={saveAnalytics} />
      </Section>

      {/* Set when the idea is made; shown, not edited. */}
      {draft.ideaDate && <p className="idea-created">Idea created {formatDate(draft.ideaDate, true)}</p>}

      {confirmDelete && createPortal(
        <div className="dialog-backdrop" onMouseDown={() => setConfirmDelete(false)}>
          <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-idea-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="dialog-head"><h2 id="delete-idea-title">Delete this idea?</h2></div>
            <p>“{saved.title}” and everything in it (hooks, {captionLabel.toLowerCase()}, {scriptLabel.toLowerCase()}, shot list{performanceSummary(saved) ? ', analytics' : ''}) will be gone. This can’t be undone.</p>
            <div className="dialog-actions">
              <button type="button" className="button" onClick={() => setConfirmDelete(false)} autoFocus>Keep it</button>
              <button type="button" className="button danger" onClick={() => { dirtyRef.current = false; onDelete(card) }}>Delete idea</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </form>
  )
}

function Section({ id, title, open, onToggle, summary, children }) {
  return (
    <details className="idea-section" open={open} onToggle={(event) => onToggle(id, event.currentTarget.open)}>
      <summary>
        <h2>{title}</h2>
        {!open && summary && <span className="section-summary">{summary}</span>}
        <span className="section-chevron" aria-hidden="true">▾</span>
      </summary>
      <div className="section-body">{children}</div>
    </details>
  )
}

// Which account a publication goes out on. One account that fits: it's linked on its own and just shown. Several: pick
// one (until then it isn't linked). None yet: a link to add one; the idea saves fine without.
function AccountChoice({ item, name, cards, onChange }) {
  const network = accountPlatformLabel(accountPlatformFor(item.platform))
  const options = accountsForPublication(cards, item.platform)
  const current = accountsOf(cards).find((account) => account.id === item.account)
  const choices = current && current.archived ? [...options, current] : options
  if (!choices.length) return <p className="pub-account">No {network} account set up yet. <a href="#analytics/accounts">Add one in Account Analytics</a></p>
  if (choices.length === 1 && current) return <p className="pub-account">Account <strong>{accountLabel(current)}</strong></p>
  if (choices.length === 1) {
    return (
      <p className="pub-account">Not linked to an account yet.
        <button type="button" className="link-button strong" onClick={() => onChange(choices[0].id)}>Link to {accountLabel(choices[0])}</button>
      </p>
    )
  }
  return (
    <label className="pub-account-pick">Account
      <select value={current ? current.id : ''} onChange={(event) => onChange(event.target.value)} aria-label={`${name} account`} aria-invalid={!current} aria-describedby={current ? undefined : `${item.platform}-account-hint`}>
        <option value="" disabled>Choose an account</option>
        {choices.map((account) => <option key={account.id} value={account.id}>{accountLabel(account)}{account.archived ? ' (archived)' : ''}</option>)}
      </select>
      {!current && <span className="field-hint" id={`${item.platform}-account-hint`}>You have more than one {network} account: pick the one this goes out on.</span>}
    </label>
  )
}
