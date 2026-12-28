import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePlanner } from '../planner/usePlanner.js'
import { PlatformIcon, formatDate, newId, now, nowLocal, studioZone } from '../planner/bits.jsx'
import { PLATFORMS } from '../../shared/plannerFields.mjs'
import {
  ACCOUNT_PLATFORMS, HANDLE_MAX, accountLabel, accountPlatformLabel, accountProblem, accountsOn, activeAccountsOn,
  cleanHandle, isProfileUrl, linkPublications, publicationsOfAccount, unlinkedPublications,
} from '../../shared/accounts.mjs'
import { metricInputText } from '../../shared/analytics.mjs'
import {
  ACCOUNT_SOURCES, ACTIVITY_BUCKETS, columnsFor, PERIOD_PRESETS, PLATFORM_SECTIONS, QUARTER_HOURS, RANKED_MAX, UTC_OFFSETS, WEEKDAYS, bucketLabel, clockLabel, formatAccountMetric,
  inputBreakdownsFor, inputMetricsFor, offsetLabel, parseAccountMetricInput, quarterLabel, sectionOf, accountSnapshotProblems, accountSnapshotsOf, addAccountSnapshot, breakdownsFor,
  checkBreakdown, deleteAccountSnapshot, metricsFor, periodDays, periodLabel, periodStartFor, updateAccountSnapshot,
} from '../../shared/accountAnalytics.mjs'
import { CITIES, COUNTRIES } from '../../shared/places.mjs'

// Account Analytics (Analytics › Account Analytics, #analytics/accounts): the social media accounts you post from,
// one tab each. Here you add, edit and archive them, and link existing publications to them. Account-level snapshots
// and trends come in the next step; until then each tab shows the account and the content published on it.

const labelOf = (list, id) => list.find((item) => item.id === id)?.label || id
const iconOf = (platform) => ACCOUNT_PLATFORMS.find((item) => item.id === platform)?.icon

export function AccountIcon({ platform, size = 16 }) {
  return <PlatformIcon id={iconOf(platform)} size={size} />
}

export function AccountsPage({ route = '' }) {
  const { cards, status, upsert, remove } = usePlanner()
  const [editing, setEditing] = useState(null) // { account } or { account: null } for a new one
  const [managing, setManaging] = useState(false) // the Manage accounts window
  const [linking, setLinking] = useState(null) // the account whose existing publications to link
  const [showArchived, setShowArchived] = useState(false)
  const chosenId = route.split('/')[1] || ''

  if (!cards) return <section className="accounts-page"><Header /><p className="muted" role="status">{status || 'Loading…'}</p></section>

  const accounts = ACCOUNT_PLATFORMS.flatMap((platform) => accountsOn(cards, platform.id))
  const active = accounts.filter((account) => !account.archived)
  const archived = accounts.filter((account) => account.archived)
  const tabs = showArchived || archived.some((account) => account.id === chosenId) ? accounts : active
  const selected = tabs.find((account) => account.id === chosenId) || tabs[0] || null
  const go = (account) => { window.location.hash = `analytics/accounts/${account.id}` }

  const saveAccount = (account) => {
    const isNew = !accounts.some((item) => item.id === account.id)
    const firstOnPlatform = isNew && accountsOn(cards, account.platform).length === 0
    upsert(account)
    setEditing(null)
    if (isNew) { setManaging(false); go(account) }
    // The first account on a network: offer to link what's already published there (never done without asking).
    if (firstOnPlatform && unlinkedPublications(cards, account.platform).length) setLinking(account)
  }
  const setArchived = (account, value) => upsert({ ...account, archived: value, archivedAt: value ? now() : '' })
  // Deleting an account removes it and its snapshots; posts linked to it stay, unlinked (the save check drops the link).
  const deleteAccount = (account) => {
    const unlinked = publicationsOfAccount(cards, account.id).map(({ card, platform }) => ({ card, platform }))
    const ideas = new Map()
    for (const { card, platform } of unlinked) {
      const current = ideas.get(card.id) || card
      const { account: gone, ...record } = current.publications[platform] // eslint-disable-line no-unused-vars
      ideas.set(card.id, { ...current, publications: { ...current.publications, [platform]: record } })
    }
    if (ideas.size) upsert(...ideas.values())
    remove(account)
    if (selected?.id === account.id) window.location.hash = 'analytics/accounts'
  }

  return (
    <section className="accounts-page">
      <Header onManage={() => setManaging(true)} />
      {status && status !== 'Saved' && <p className="muted" role="status">{status}</p>}

      {!accounts.length ? (
        <div className="card accounts-empty">
          <strong>No accounts yet</strong>
          <p>Add the Instagram, TikTok and YouTube accounts you post from. Each gets its own tab here, and ideas can then be linked to the account they go out on.</p>
          <button type="button" className="button primary" onClick={() => setEditing({ account: null })}>Add account</button>
        </div>
      ) : (
        <>
          <div className="accounts-tabs-row">
            <div className="accounts-tabs" role="tablist" aria-label="Accounts">
              {tabs.map((account) => (
                <a key={account.id} role="tab" id={`account-tab-${account.id}`} href={`#analytics/accounts/${account.id}`} aria-selected={selected?.id === account.id} aria-controls="account-panel"
                  className={`account-tab${selected?.id === account.id ? ' active' : ''}${account.archived ? ' archived' : ''}`}>
                  <AccountIcon platform={account.platform} />
                  <span>{accountLabel(account)}</span>
                  <span className="sr-only"> on {accountPlatformLabel(account.platform)}</span>
                  {account.archived && <span className="account-archived-tag">Archived</span>}
                </a>
              ))}
            </div>
            {archived.length > 0 && (
              <button type="button" className="link-button" aria-pressed={showArchived} onClick={() => setShowArchived((value) => !value)}>
                {showArchived ? 'Hide archived' : `Show archived (${archived.length})`}
              </button>
            )}
          </div>
          {selected ? (
            <AccountPanel key={selected.id} account={selected} cards={cards} onLink={() => setLinking(selected)} onSaveAccount={(next) => upsert(next)} />
          ) : (
            <p className="muted">Every account is archived. <button type="button" className="link-button strong" onClick={() => setShowArchived(true)}>Show archived accounts</button></p>
          )}
        </>
      )}

      {managing && !editing && createPortal(
        <ManageDialog accounts={accounts} cards={cards} onClose={() => setManaging(false)} onAdd={() => setEditing({ account: null })} onEdit={(account) => setEditing({ account })}
          onArchive={setArchived} onDelete={deleteAccount} />,
        document.body,
      )}
      {editing && createPortal(<AccountDialog account={editing.account} cards={cards} onClose={() => setEditing(null)} onSave={saveAccount} />, document.body)}
      {linking && createPortal(
        <LinkDialog account={linking} items={unlinkedPublications(cards, linking.platform)} onClose={() => setLinking(null)}
          onLink={(items) => { upsert(...linkPublications(items, linking.id)); setLinking(null) }} />,
        document.body,
      )}
    </section>
  )
}

function Header({ onManage }) {
  return (
    <>
      <a className="back-link" href="#analytics">← Analytics</a>
      <div className="accounts-head">
        <div>
          <p className="kicker">Analytics</p>
          <h1>Account Analytics</h1>
        </div>
        {onManage && <button type="button" className="button primary" onClick={onManage}>Manage accounts</button>}
      </div>
      <p className="lede">How each of your accounts is doing as a whole, separately from how each post did.</p>
    </>
  )
}

function AccountPanel({ account, cards, onLink, onSaveAccount }) {
  const network = accountPlatformLabel(account.platform)
  // Published content: posted only, newest first.
  const linked = publicationsOfAccount(cards, account.id).filter(({ record }) => record.status === 'posted')
    .sort((a, b) => (b.record.date || '').localeCompare(a.record.date || '') || a.card.title.localeCompare(b.card.title))
  const unlinked = account.archived ? [] : unlinkedPublications(cards, account.platform)
  const onlyActive = activeAccountsOn(cards, account.platform).length === 1
  return (
    <div className="account-panel" role="tabpanel" id="account-panel" aria-labelledby={`account-tab-${account.id}`}>
      {account.archived && <p className="muted account-archived-note">@{account.handle} is archived: its history stays here, but it can’t be picked for new publications. Restore it under Manage accounts.</p>}

      {unlinked.length > 0 && (
        <div className="account-notice" role="note">
          {onlyActive ? (
            <>
              <p>{unlinked.length} {network} publication{unlinked.length === 1 ? ' isn’t' : 's aren’t'} linked to an account yet.</p>
              <button type="button" className="button small" onClick={onLink}>Review and link to {accountLabel(account)}</button>
            </>
          ) : (
            <>
              <p>{unlinked.length} {network} publication{unlinked.length === 1 ? ' isn’t' : 's aren’t'} linked to an account. You have more than one {network} account, so pick the right one on each idea’s page:</p>
              <ul className="account-unlinked">
                {unlinked.map(({ card, platform }) => <li key={`${card.id}-${platform}`}><a href={`#planner/idea/${card.id}`}>{card.title}</a> · {labelOf(PLATFORMS, platform)}</li>)}
              </ul>
            </>
          )}
        </div>
      )}

      <AccountSnapshots account={account} onSave={onSaveAccount} />

      <h2 className="account-section-title">Published content</h2>
      {linked.length ? (
        <table className="drafts-table account-content">
          <thead><tr><th scope="col">Published</th><th scope="col">Idea</th><th scope="col">Platform</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
          <tbody>
            {linked.map(({ card, platform, record }) => (
              <tr key={`${card.id}-${platform}`}>
                <td data-label="Published">{record.date ? formatDate(record.date, true) : 'No date yet'}</td>
                <td data-label="Idea">{card.ref ? `${card.ref} · ` : ''}{card.title}</td>
                <td data-label="Platform">{labelOf(PLATFORMS, platform)}</td>
                <td data-label="Open" className="account-open"><a className="button small" href={`#planner/idea/${card.id}`}>Open idea<span className="sr-only">: {card.title}</span></a></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">Nothing linked to {accountLabel(account)} is posted yet.</p>}
    </div>
  )
}

// Adds or edits an account. The platform can't change once added (its publications depend on it). Closes only with
// Save, the X or Escape, so nothing is lost by a stray click.
function AccountDialog({ account, cards, onClose, onSave }) {
  const [platform, setPlatform] = useState(account?.platform || '')
  const [handle, setHandle] = useState(account?.handle || '')
  const [displayName, setDisplayName] = useState(account?.displayName || '')
  const [profileUrl, setProfileUrl] = useState(account?.profileUrl || '')
  const [problem, setProblem] = useState('')

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = (event) => {
    event.preventDefault()
    const issue = accountProblem(cards, { platform, handle, id: account?.id })
    if (issue) { setProblem(issue); return }
    const url = profileUrl.trim()
    if (url && !isProfileUrl(url)) { setProblem('The profile link needs to be a full web address starting with https://'); return }
    const clean = cleanHandle(handle)
    onSave({ ...(account || { id: newId(), kind: 'account', archived: false, archivedAt: '', created: now() }), title: clean, platform, handle: clean, displayName: displayName.trim(), profileUrl: url })
  }

  const linkedCount = account ? publicationsOfAccount(cards, account.id).length : 0
  return (
    <div className="dialog-backdrop">
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="account-dialog-title" onSubmit={submit} noValidate>
        <div className="dialog-head">
          <h2 id="account-dialog-title">{account ? `Edit ${accountLabel(account)}` : 'Add an account'}</h2>
          <button type="button" className="close" aria-label="Close without saving" onClick={onClose}>×</button>
        </div>
        <label>Platform
          <select value={platform} onChange={(event) => { setPlatform(event.target.value); setProblem('') }} disabled={Boolean(account)} required>
            <option value="" disabled>Pick a platform</option>
            {ACCOUNT_PLATFORMS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        {account && <p className="field-hint">The platform can’t be changed. To use another platform, add a new account.</p>}
        <label>Handle
          <span className="handle-input"><span aria-hidden="true">@</span>
            <input type="text" value={handle} maxLength={HANDLE_MAX + 1} autoComplete="off" autoCapitalize="none" spellCheck={false} required autoFocus={!account}
              onChange={(event) => { setHandle(event.target.value); setProblem('') }} />
          </span>
        </label>
        {account && linkedCount > 0 && <p className="field-hint">Changing the handle keeps its {linkedCount} linked publication{linkedCount === 1 ? '' : 's'}.</p>}
        <label>Display name (optional)
          <input type="text" value={displayName} maxLength={80} onChange={(event) => setDisplayName(event.target.value)} />
        </label>
        <label>Profile link (optional)
          <input type="url" inputMode="url" value={profileUrl} placeholder="https://" maxLength={300} onChange={(event) => { setProfileUrl(event.target.value); setProblem('') }} />
        </label>
        {problem && <p className="drafts-error" role="alert">{problem}</p>}
        <div className="dialog-actions">
          <button type="submit" className="button primary">{account ? 'Save' : 'Add account'}</button>
        </div>
      </form>
    </div>
  )
}

// Linking existing publications to an account: shown when the first account on a network is added, or later from
// the account's tab. Every publication is listed, and nothing is linked until you confirm.
function LinkDialog({ account, items, onClose, onLink }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const network = accountPlatformLabel(account.platform)
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="link-account-title">
        <div className="dialog-head">
          <h2 id="link-account-title">Link existing {network} publications?</h2>
          <button type="button" className="close" aria-label="Close without linking" onClick={onClose}>×</button>
        </div>
        <p>These {items.length} publication{items.length === 1 ? '' : 's'} on {network} aren’t linked to an account. Link {items.length === 1 ? 'it' : 'them'} to {accountLabel(account)}? Dates and everything else stay as they are.</p>
        <ul className="account-unlinked">
          {items.map(({ card, platform }) => <li key={`${card.id}-${platform}`}>{card.ref ? `${card.ref} · ` : ''}{card.title} · {labelOf(PLATFORMS, platform)}</li>)}
        </ul>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>Not now</button>
          <button type="button" className="button primary" onClick={() => onLink(items)}>Link {items.length === 1 ? 'it' : `all ${items.length}`} to {accountLabel(account)}</button>
        </div>
      </div>
    </div>
  )
}


// ---- Account snapshots (AC-04) ----------------------------------------------------------------------------------

const sourceLabel = (id) => ACCOUNT_SOURCES.find((item) => item.id === id)?.label || id
const when = (capturedAt) => `${formatDate(capturedAt.slice(0, 10), true)}, ${capturedAt.slice(11)}`

// The account's numbers over time: the latest follower count, a way to record a snapshot, and every snapshot kept.
function AccountSnapshots({ account, onSave }) {
  const [editing, setEditing] = useState(null) // { snapshot } or { snapshot: null } for a new one
  const [confirming, setConfirming] = useState('') // id of a snapshot about to be deleted
  const [note, setNote] = useState('')
  const list = accountSnapshotsOf(account)
  const metrics = metricsFor(account.platform)
  const latestFollowers = list.find((item) => item.metrics.followers !== undefined)
  const save = (next, message) => { onSave(next); setEditing(null); setConfirming(''); setNote(message) }

  return (
    <section className="account-snapshots" aria-labelledby="account-snapshots-title">
      <div className="account-snapshots-head">
        <h2 id="account-snapshots-title" className="account-section-title">Account snapshots</h2>
        <button type="button" className="button primary" onClick={() => { setNote(''); setEditing({ snapshot: null }) }}>Add snapshot</button>
      </div>
      {list.length > 0 && (
        <div className="account-latest">
          {/* The follower total, where the platform gives one (YouTube's view doesn't). */}
          {(metrics[0].availability !== 'legacy' || latestFollowers) && (
            <div>
              <span className="account-latest-label">{metrics[0].label}</span>
              <strong>{latestFollowers ? formatAccountMetric(metrics[0], latestFollowers.metrics.followers) : '—'}</strong>
              {latestFollowers && <span className="muted">as of {when(latestFollowers.capturedAt)}</span>}
            </div>
          )}
          <div>
            <span className="account-latest-label">Last captured</span>
            <strong>{when(list[0].capturedAt)}</strong>
          </div>
        </div>
      )}
      {note && <p className="muted" role="status">{note}</p>}
      {!list.length ? (
        <p className="muted">No snapshots yet. Open the app’s account insights, then add what it shows with the date and time you read it and the period it covers.</p>
      ) : (
        <ol className="account-snapshot-list">
          {list.map((snapshot) => {
            const recorded = metrics.filter((metric) => snapshot.metrics[metric.key] !== undefined)
            return (
              <li key={snapshot.id} className="card account-snapshot">
                <div className="account-snapshot-head">
                  <strong>{when(snapshot.capturedAt)}</strong>
                  <span className="muted">{snapshot.periodStart ? periodLabel(snapshot.periodStart, snapshot.periodEnd) : 'No period (follower total only)'} · {sourceLabel(snapshot.source)}</span>
                </div>
                {(PLATFORM_SECTIONS[account.platform] ? [...PLATFORM_SECTIONS[account.platform], { id: '', label: 'Saved before this view' }] : [{ id: '', label: '' }]).map((section) => {
                  const shown = recorded.filter((metric) => sectionOf(metric, account.platform) === section.id)
                  const hasCards = breakdownsFor(account.platform).some((card) => sectionOf(card, account.platform) === section.id && snapshot.breakdowns?.[card.key])
                  if (!shown.length && !hasCards) return null
                  return (
                    <div key={section.id || 'all'} className="snapshot-view-section">
                      {section.label && <h4 className="snapshot-section-title">{section.label}</h4>}
                      {shown.length > 0 && (
                        <dl className="account-snapshot-metrics">
                          {shown.map((metric) => (
                            <div key={metric.key}><dt>{metric.label}</dt><dd>{formatAccountMetric(metric, snapshot.metrics[metric.key])}</dd></div>
                          ))}
                        </dl>
                      )}
                      <BreakdownCards account={account} breakdowns={snapshot.breakdowns || {}} section={section.id} />
                    </div>
                  )
                })}
                {snapshot.notes && <p className="account-snapshot-notes">{snapshot.notes}</p>}
                <div className="account-actions">
                  <button type="button" className="button small" onClick={() => { setNote(''); setEditing({ snapshot }) }}>Correct</button>
                  {confirming === snapshot.id ? (
                    <>
                      <span className="muted">Delete this snapshot?</span>
                      <button type="button" className="button small danger" onClick={() => save(deleteAccountSnapshot(account, snapshot.id), 'Snapshot deleted.')}>Yes, delete</button>
                      <button type="button" className="button small" onClick={() => setConfirming('')}>Keep it</button>
                    </>
                  ) : <button type="button" className="button small" onClick={() => setConfirming(snapshot.id)}>Delete</button>}
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {editing && createPortal(
        <SnapshotDialog account={account} snapshot={editing.snapshot} onClose={() => setEditing(null)}
          onSave={(snapshot, isNew) => save(isNew ? addAccountSnapshot(account, snapshot) : updateAccountSnapshot(account, snapshot), isNew ? 'Snapshot added.' : 'Snapshot corrected.')} />,
        document.body,
      )}
    </section>
  )
}

// Records or corrects one snapshot. The period defaults to the last 7 days up to the capture date (the apps' usual
// view); a correction keeps the snapshot's id, so nothing is duplicated.
function SnapshotDialog({ account, snapshot, onClose, onSave }) {
  const metrics = inputMetricsFor(account.platform, snapshot?.metrics)
  const initialDays = snapshot ? (snapshot.periodStart ? periodDays(snapshot.periodStart, snapshot.periodEnd) : 0) : 7
  const [capturedAt, setCapturedAt] = useState(snapshot?.capturedAt || nowLocal())
  const [period, setPeriod] = useState(snapshot ? (!snapshot.periodStart ? 'none' : PERIOD_PRESETS.includes(initialDays) && snapshot.periodEnd === snapshot.capturedAt.slice(0, 10) ? String(initialDays) : 'custom') : '7')
  const [start, setStart] = useState(snapshot?.periodStart || '')
  const [end, setEnd] = useState(snapshot?.periodEnd || '')
  const [source, setSource] = useState(snapshot?.source || 'manual')
  const [values, setValues] = useState(() => Object.fromEntries(metrics.map((metric) => [metric.key, metricInputText(metric, snapshot?.metrics[metric.key])])))
  const [notes, setNotes] = useState(snapshot?.notes || '')
  const [problems, setProblems] = useState([])
  const cards = inputBreakdownsFor(account.platform, snapshot?.breakdowns || {})
  const sections = PLATFORM_SECTIONS[account.platform] || null
  const [cardInputs, setCardInputs] = useState(() => Object.fromEntries(cards.map((card) => [card.key, cardInputOf(card, snapshot?.breakdowns?.[card.key])])))
  const setCard = (key, value) => { setCardInputs((current) => ({ ...current, [key]: value })); setProblems([]) }

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const metricFields = (list, legend) => (
    <fieldset className="snapshot-metrics">
      <legend>{legend}</legend>
      {list.map((metric) => (
        <label key={metric.key}>{metric.label}{metric.availability === 'maybe' && <span className="legend-note"> (if shown)</span>}
          <input type="text" inputMode={metric.unit === 'signed' ? 'text' : 'decimal'} autoComplete="off" value={values[metric.key]}
            placeholder={metric.unit === 'seconds' ? 'e.g. 12h 30m' : metric.unit === 'usd' ? 'e.g. 12.40' : metric.unit === 'signed' ? 'e.g. +25 or -3' : 'e.g. 12.4K'}
            onChange={(event) => { setValues((current) => ({ ...current, [metric.key]: event.target.value })); setProblems([]) }} />
        </label>
      ))}
    </fieldset>
  )

  // A preset period ends on the capture date.
  const captureDate = capturedAt.slice(0, 10)
  const periodStart = period === 'none' ? '' : period === 'custom' ? start : captureDate ? periodStartFor(captureDate, Number(period)) : ''
  const periodEnd = period === 'none' ? '' : period === 'custom' ? end : captureDate

  const submit = (event) => {
    event.preventDefault()
    const found = []
    const parsed = {}
    for (const metric of metrics) {
      const result = parseAccountMetricInput(metric, values[metric.key])
      if (result.error) found.push(result.error)
      else if (result.value !== null) parsed[metric.key] = result.value
    }
    const breakdowns = {}
    for (const card of cards) {
      const read = readCardInput(card, cardInputs[card.key])
      if (read.error) { found.push(read.error); continue }
      const result = checkBreakdown(card, read.value)
      if (result.error) found.push(result.error)
      else if (result.value !== null) breakdowns[card.key] = result.value
    }
    const next = { id: snapshot?.id || newId(), capturedAt, periodStart, periodEnd, source, metrics: parsed, breakdowns, notes: notes.trim(), createdAt: snapshot?.createdAt || now(), updatedAt: now() }
    if (!found.length) found.push(...accountSnapshotProblems(account, next, { now: nowLocal(), replacing: snapshot?.id }).map((item) => item.message))
    if (found.length) { setProblems(found); return }
    onSave(next, !snapshot)
  }

  return (
    <div className="dialog-backdrop">
      <form className="dialog snapshot-dialog" role="dialog" aria-modal="true" aria-labelledby="account-snapshot-title" onSubmit={submit} noValidate>
        <div className="dialog-head">
          <h2 id="account-snapshot-title">{snapshot ? 'Correct snapshot' : 'Add snapshot'} · {accountLabel(account)}</h2>
          <button type="button" className="close" aria-label="Close without saving" onClick={onClose}>×</button>
        </div>
        <div className="snapshot-grid">
          <label>Captured at
            <input type="datetime-local" value={capturedAt} max={nowLocal()} onChange={(event) => { setCapturedAt(event.target.value); setProblems([]) }} required />
          </label>
          <label>Source
            <select value={source} onChange={(event) => setSource(event.target.value)}>
              {ACCOUNT_SOURCES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label>Reporting period
            <select value={period} onChange={(event) => { setPeriod(event.target.value); setProblems([]); if (event.target.value === 'custom' && !start) { setStart(periodStart || ''); setEnd(periodEnd || '') } }}>
              {PERIOD_PRESETS.map((days) => <option key={days} value={String(days)}>Last {days} days</option>)}
              <option value="custom">Custom dates</option>
              <option value="none">None (follower total only)</option>
            </select>
          </label>
          {period === 'custom' ? (
            <>
              <label>First day<input type="date" value={start} max={captureDate} onChange={(event) => { setStart(event.target.value); setProblems([]) }} /></label>
              <label>Last day<input type="date" value={end} max={captureDate} onChange={(event) => { setEnd(event.target.value); setProblems([]) }} /></label>
            </>
          ) : period !== 'none' && periodStart && <p className="field-hint snapshot-period-hint">{periodLabel(periodStart, periodEnd)}</p>}
        </div>
        <p className="field-hint">{metrics.some((metric) => metric.pointInTime) ? 'The follower total is as of the capture time; every other number is for the reporting period.' : 'The numbers are for the reporting period.'} Leave a box blank if the app doesn’t show it: blank stays unknown, never zero.</p>
        {sections ? sections.map((section) => {
          const sectionMetrics = metrics.filter((metric) => sectionOf(metric, account.platform) === section.id)
          const sectionCards = cards.filter((card) => sectionOf(card, account.platform) === section.id)
          return (
            <div key={section.id} className="snapshot-section">
              <h3>{section.label}</h3>
              {sectionMetrics.length > 0 && metricFields(sectionMetrics, `${section.label} numbers`)}
              {sectionCards.map((card) => <CardInput key={card.key} card={card} value={cardInputs[card.key]} onChange={(value) => setCard(card.key, value)} />)}
            </div>
          )
        }) : (
          <>
            {metricFields(metrics, 'Numbers')}
            {cards.length > 0 && (
              <div className="snapshot-cards">
                <h3>Audience and content</h3>
                <p className="field-hint">What the app shows for this account. Percentages are of the whole; leave anything it doesn’t show blank.</p>
                {cards.map((card) => <CardInput key={card.key} card={card} value={cardInputs[card.key]} onChange={(value) => setCard(card.key, value)} />)}
              </div>
            )}
          </>
        )}
        {/* Numbers saved before the platform's view changed, still there to correct. */}
        {sections && metrics.some((metric) => !sectionOf(metric, account.platform)) && metricFields(metrics.filter((metric) => !sectionOf(metric, account.platform)), 'Other numbers already saved')}
        {sections && cards.filter((card) => !sectionOf(card, account.platform)).map((card) => <CardInput key={card.key} card={card} value={cardInputs[card.key]} onChange={(value) => setCard(card.key, value)} />)}
        <label>Notes (optional)
          <textarea rows={2} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
        {problems.length > 0 && <div className="drafts-error" role="alert">{problems.map((item) => <p key={item}>{item}</p>)}</div>}
        <div className="dialog-actions">
          <button type="submit" className="button primary">{snapshot ? 'Save correction' : 'Add snapshot'}</button>
        </div>
      </form>
    </div>
  )
}

// ---- Audience and content cards (different on each platform) ------------------------------------------------------

const RANKED_ROWS = 5
const percentText = (value) => (value === null || value === undefined ? '' : String(value))
/** What a card's form boxes start with (text, as typed). */
function cardInputOf(card, value) {
  if (card.kind === 'clock') {
    const peaks = (value?.peaks || []).map((peak) => ({ from: peak.from, to: peak.to }))
    return { utcOffset: value ? value.utcOffset || '' : studioOffset(), peaks: peaks.length ? peaks : [{ from: '', to: '' }], levels: Array.from({ length: 24 }, (_, i) => percentText(value?.levels?.[i])) }
  }
  if (card.kind === 'shares') return Object.fromEntries(card.options.map((option) => [option.id, percentText(value?.[option.id])]))
  if (card.kind === 'matrix') return Object.fromEntries(card.options.map((option) => [option.id, Object.fromEntries(columnsFor(card, option.id).map((column) => [column.id, value?.[option.id]?.[column.id] === undefined ? '' : String(value[option.id][column.id])]))]))
  if (card.kind === 'ranked') {
    const rows = (value || []).map((item) => ({ name: item.name, percent: percentText(item.percent) }))
    while (rows.length < RANKED_ROWS) rows.push({ name: '', percent: '' })
    return rows
  }
  const peaks = (value?.peaks || []).map((row) => ({ days: row.days, from: String(row.from), to: String(row.to) }))
  return {
    utcOffset: value ? value.utcOffset || '' : studioOffset(),
    peaks: peaks.length ? peaks : [{ days: [], from: '', to: '' }],
    levels: Object.fromEntries(WEEKDAYS.map((day) => [day.id, ACTIVITY_BUCKETS.map((_, i) => percentText(value?.levels?.[day.id]?.[i]))])),
  }
}
// The studio's time zone now, as an offset like "+08:00" (the usual default for "Based on your time zone (GMT+8)").
function studioOffset() {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: studioZone() || undefined, timeZoneName: 'longOffset' }).formatToParts(new Date()).find((part) => part.type === 'timeZoneName')?.value || ''
    const match = name.match(/GMT([+-]\d{2}:\d{2})/)
    const offset = name === 'GMT' ? '+00:00' : match?.[1] || ''
    return UTC_OFFSETS.includes(offset) ? offset : ''
  } catch { return '' }
}
// "45", "45%" or "45.5" as a number; '' stays empty.
function readPercent(text, label) {
  const clean = String(text ?? '').trim().replace(/%$/, '').trim()
  if (!clean) return { value: null }
  const value = Number(clean)
  return Number.isFinite(value) ? { value } : { error: `${label}: type a percentage like 45 or 45%.` }
}
// A histogram bar as the app shows it: "1240", "1,240" or "1.2K"; '' stays empty.
function readCount(text, label) {
  const clean = String(text ?? '').trim().replace(/[,\s]/g, '').toLowerCase()
  if (!clean) return { value: null }
  const match = clean.match(/^(\d+(?:\.\d+)?)([km])?$/)
  return match ? { value: Math.round(Number(match[1]) * ({ k: 1e3, m: 1e6 }[match[2]] || 1)) } : { error: `${label}: type a number like 1240 or 1.2K.` }
}
// Bar heights for a preview or chart: each value as a share of the largest one (0 when nothing is typed yet).
function barHeights(values) {
  const numbers = values.map((value) => readCount(value, '').value ?? null)
  const top = Math.max(0, ...numbers.filter((n) => n !== null))
  return numbers.map((n) => (top && n !== null ? (n / top) * 100 : 0))
}
/** A card's boxes as values checkBreakdown understands. */
function readCardInput(card, input) {
  if (card.kind === 'clock') {
    const levels = []
    for (const [hour, text] of input.levels.entries()) {
      const read = readCount(text, `${card.label} (${clockLabel(hour)} bar)`)
      if (read.error) return read
      levels.push(read.value)
    }
    const peaks = input.peaks.filter((peak) => peak.from || peak.to)
    const hasLevels = levels.some((bar) => bar !== null)
    return { value: peaks.length || hasLevels ? { utcOffset: input.utcOffset, peaks, ...(hasLevels && { levels }) } : null }
  }
  if (card.kind === 'shares') {
    const out = {}
    for (const option of card.options) {
      const read = readPercent(input[option.id], `${card.label} (${option.label})`)
      if (read.error) return read
      if (read.value !== null) out[option.id] = read.value
    }
    return { value: Object.keys(out).length ? out : null }
  }
  if (card.kind === 'matrix') {
    const out = {}
    for (const option of card.options) {
      for (const column of columnsFor(card, option.id)) {
        const text = String(input[option.id][column.id] ?? '').replace(/[,\s]/g, '').toLowerCase()
        if (!text) continue
        const match = text.match(/^(\d+(?:\.\d+)?)([km])?$/)
        if (!match) return { error: `${card.label}: ${option.label} ${column.label.toLowerCase()}: type a number like 1200 or 1.2K.` }
        out[option.id] = { ...(out[option.id] || {}), [column.id]: Math.round(Number(match[1]) * ({ k: 1e3, m: 1e6 }[match[2]] || 1)) }
      }
    }
    return { value: Object.keys(out).length ? out : null }
  }
  if (card.kind === 'ranked') {
    const out = []
    for (const row of input) {
      const read = readPercent(row.percent, card.label)
      if (read.error) return read
      if (row.name.trim() || read.value !== null) out.push({ name: row.name.trim(), percent: read.value })
    }
    return { value: out.length ? out : null }
  }
  const toHour = (text) => (text === '' ? null : Number(text))
  const levels = {}
  for (const day of WEEKDAYS) {
    const bars = []
    for (const text of input.levels[day.id]) {
      const read = readCount(text, `${card.label} (${day.label} histogram)`)
      if (read.error) return read
      bars.push(read.value)
    }
    if (bars.some((bar) => bar !== null)) levels[day.id] = bars
  }
  const peaks = input.peaks.filter((row) => row.days.length || row.from !== '' || row.to !== '').map((row) => ({ days: row.days, from: toHour(row.from), to: toHour(row.to) }))
  return { value: peaks.length || Object.keys(levels).length ? { utcOffset: input.utcOffset, peaks, levels } : null }
}

function CardInput({ card, value, onChange }) {
  const title = <legend>{card.label}{card.availability === 'maybe' && <span className="legend-note"> (if shown)</span>}</legend>
  if (card.kind === 'shares') {
    return (
      <fieldset className="card-input">
        {title}
        <div className="card-input-grid">
          {card.options.map((option) => (
            <label key={option.id}>{option.label} %
              <input type="text" inputMode="decimal" autoComplete="off" value={value[option.id]} onChange={(event) => onChange({ ...value, [option.id]: event.target.value })} />
            </label>
          ))}
        </div>
      </fieldset>
    )
  }
  if (card.kind === 'matrix') {
    const setCell = (row, column, text) => onChange({ ...value, [row]: { ...value[row], [column]: text } })
    return (
      <fieldset className="card-input">
        {title}
        <p className="field-hint">Counts for each content type, as the app shows them. Leave what it doesn’t show blank.</p>
        {card.options.map((option) => (
          <fieldset key={option.id} className="matrix-row">
            <legend>{option.label}</legend>
            <div className="card-input-grid">
              {columnsFor(card, option.id).map((column) => (
                <label key={column.id}>{column.label}
                  <input type="text" inputMode="decimal" autoComplete="off" value={value[option.id][column.id]} aria-label={`${option.label} ${column.label.toLowerCase()}`} onChange={(event) => setCell(option.id, column.id, event.target.value)} />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </fieldset>
    )
  }
  if (card.kind === 'ranked') {
    const setRow = (index, field, text) => onChange(value.map((row, i) => (i === index ? { ...row, [field]: text } : row)))
    return (
      <fieldset className="card-input">
        {title}
        <ol className="ranked-input">
          {value.map((row, index) => (
            <li key={index}>
              <input type="text" autoComplete="off" maxLength={60} value={row.name} list={card.places ? `places-${card.places}` : undefined}
                placeholder={index === 0 ? (card.places === 'countries' ? 'Type to pick a country' : card.places === 'cities' ? 'Type to pick a city' : 'Name, most first') : ''}
                aria-label={`${card.label} ${index + 1}: name`} onChange={(event) => setRow(index, 'name', event.target.value)} />
              <input type="text" inputMode="decimal" autoComplete="off" value={row.percent} placeholder="%" aria-label={`${card.label} ${index + 1}: percent`} onChange={(event) => setRow(index, 'percent', event.target.value)} />
            </li>
          ))}
        </ol>
        {card.places && <datalist id={`places-${card.places}`}>{(card.places === 'countries' ? COUNTRIES : CITIES).map((name) => <option key={name} value={name} />)}</datalist>}
        {card.places && <p className="field-hint">Pick from the list: only real {card.places === 'countries' ? 'countries' : 'cities (City, Country)'} can be saved.</p>}
        {value.length < RANKED_MAX && <button type="button" className="link-button strong" onClick={() => onChange([...value, { name: '', percent: '' }])}>Add a row</button>}
      </fieldset>
    )
  }
  if (card.kind === 'clock') return <ClockTimesInput title={title} value={value} onChange={onChange} />
  return <ActiveTimesInput card={card} title={title} value={value} onChange={onChange} />
}

// TikTok's most active times: one 24-hour chart for the whole last 7 days, in 15-minute steps. Recorded as the time
// zone, the peak times (to the quarter hour), and optionally a bar per hour (the numbers the app shows).
function ClockTimesInput({ title, value, onChange }) {
  const setPeak = (index, peak) => onChange({ ...value, peaks: value.peaks.map((item, i) => (i === index ? peak : item)) })
  const setBar = (hour, text) => onChange({ ...value, levels: value.levels.map((bar, i) => (i === hour ? text : bar)) })
  return (
    <fieldset className="card-input">
      {title}
      <label className="tz-field">Time zone the app lists
        <select value={value.utcOffset} onChange={(event) => onChange({ ...value, utcOffset: event.target.value })}>
          <option value="">Not recorded</option>
          {UTC_OFFSETS.map((offset) => <option key={offset} value={offset}>{offsetLabel(offset)}</option>)}
        </select>
      </label>
      <div className="times-section">
        <span className="times-section-title">Peak times</span>
        {value.peaks.map((peak, index) => (
          <div key={index} className="time-range clock-range">
            <label>From
              <select value={peak.from} aria-label={`Peak ${index + 1}: from`} onChange={(event) => setPeak(index, { ...peak, from: event.target.value })}>
                <option value="">Start</option>
                {QUARTER_HOURS.slice(0, 96).map((time) => <option key={time} value={time}>{quarterLabel(time)}</option>)}
              </select>
            </label>
            <label>To
              <select value={peak.to} aria-label={`Peak ${index + 1}: to`} onChange={(event) => setPeak(index, { ...peak, to: event.target.value })}>
                <option value="">End</option>
                {QUARTER_HOURS.slice(1).map((time) => <option key={time} value={time}>{quarterLabel(time)}{time === '24:00' ? ' (midnight)' : ''}</option>)}
              </select>
            </label>
            {value.peaks.length > 1 && <button type="button" className="link-button strong" onClick={() => onChange({ ...value, peaks: value.peaks.filter((_, i) => i !== index) })}>Remove<span className="sr-only"> peak {index + 1}</span></button>}
          </div>
        ))}
        {value.peaks.length < 14 && <button type="button" className="link-button strong" onClick={() => onChange({ ...value, peaks: [...value.peaks, { from: '', to: '' }] })}>Add a peak</button>}
      </div>
      <div className="times-section">
        <span className="times-section-title">Hourly chart (optional)</span>
        <p className="field-hint">Each hour’s number, as the app shows it (like 1240 or 1.2K). The bars scale to the biggest one.</p>
        <div className="histogram-input hourly">
          {value.levels.map((bar, hour, all) => {
            const height = barHeights(all)[hour]
            return (
              <label key={hour}>
                <span className="histogram-bar" aria-hidden="true"><span style={{ height: `${height}%` }} /></span>
                <input type="text" inputMode="decimal" autoComplete="off" value={bar} aria-label={`${clockLabel(hour)} bar`} onChange={(event) => setBar(hour, event.target.value)} />
                <span className="histogram-label">{bucketLabel(hour)}</span>
              </label>
            )
          })}
        </div>
      </div>
    </fieldset>
  )
}

// Follower active times, laid out like Instagram's: the time zone it's based on, the "most active" days and times,
// and (optional) each day's histogram of eight 3-hour bars.
function ActiveTimesInput({ card, title, value, onChange }) {
  const [day, setDay] = useState('sun')
  const setPeak = (index, row) => onChange({ ...value, peaks: value.peaks.map((item, i) => (i === index ? row : item)) })
  const toggleDay = (index, id) => { const row = value.peaks[index]; setPeak(index, { ...row, days: row.days.includes(id) ? row.days.filter((x) => x !== id) : [...row.days, id] }) }
  const bars = value.levels[day]
  const setBar = (i, text) => onChange({ ...value, levels: { ...value.levels, [day]: bars.map((bar, j) => (j === i ? text : bar)) } })
  return (
    <fieldset className="card-input">
      {title}
      <label className="tz-field">Time zone the app lists
        <select value={value.utcOffset} onChange={(event) => onChange({ ...value, utcOffset: event.target.value })}>
          <option value="">Not recorded</option>
          {UTC_OFFSETS.map((offset) => <option key={offset} value={offset}>{offsetLabel(offset)}</option>)}
        </select>
      </label>
      <div className="times-section">
        <span className="times-section-title">When followers are most active</span>
        {value.peaks.map((row, index) => (
          <div key={index} className="time-row">
            <div className="time-row-head">
              <span className="time-row-title">Row {index + 1}</span>
              {value.peaks.length > 1 && <button type="button" className="link-button strong" onClick={() => onChange({ ...value, peaks: value.peaks.filter((_, i) => i !== index) })}>Remove row<span className="sr-only"> {index + 1}</span></button>}
            </div>
            <div className="time-pills" role="group" aria-label={`Row ${index + 1}: days`}>
              {WEEKDAYS.map((weekday) => (
                <label key={weekday.id} className={row.days.includes(weekday.id) ? 'chosen' : ''}>
                  <input type="checkbox" checked={row.days.includes(weekday.id)} onChange={() => toggleDay(index, weekday.id)} />{weekday.label}
                </label>
              ))}
            </div>
            <div className="time-range">
              <label>From
                <select value={row.from} aria-label={`Row ${index + 1}: from`} onChange={(event) => setPeak(index, { ...row, from: event.target.value })}>
                  <option value="">Start</option>
                  {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={String(hour)}>{clockLabel(hour)}</option>)}
                </select>
              </label>
              <label>To
                <select value={row.to} aria-label={`Row ${index + 1}: to`} onChange={(event) => setPeak(index, { ...row, to: event.target.value })}>
                  <option value="">End</option>
                  {Array.from({ length: 24 }, (_, i) => i + 1).map((hour) => <option key={hour} value={String(hour)}>{clockLabel(hour)}{hour === 24 ? ' (midnight)' : ''}</option>)}
                </select>
              </label>
            </div>
          </div>
        ))}
        {value.peaks.length < 14 && <button type="button" className="link-button strong" onClick={() => onChange({ ...value, peaks: [...value.peaks, { days: [], from: '', to: '' }] })}>Add a row</button>}
      </div>
      <div className="times-section">
        <span className="times-section-title">Histogram (optional)</span>
        <p className="field-hint">Pick a day, then type each bar’s number as the app shows it (like 1240 or 1.2K). The bars scale to the biggest one.</p>
        <div className="time-pills day-tabs" role="group" aria-label="Histogram day">
          {WEEKDAYS.map((weekday) => {
            const filled = value.levels[weekday.id].some((bar) => bar !== '')
            return <button key={weekday.id} type="button" className={`${day === weekday.id ? 'chosen' : ''}${filled ? ' filled' : ''}`} aria-pressed={day === weekday.id} onClick={() => setDay(weekday.id)}>{weekday.label}{filled && <span className="sr-only"> (has bars)</span>}</button>
          })}
        </div>
        <div className="histogram-input">
          {ACTIVITY_BUCKETS.map((hour, i) => {
            const height = barHeights(bars)[i]
            return (
              <label key={hour}>
                <span className="histogram-bar" aria-hidden="true"><span style={{ height: `${height}%` }} /></span>
                <input type="text" inputMode="decimal" autoComplete="off" value={bars[i]} aria-label={`${WEEKDAYS.find((w) => w.id === day).label} ${bucketLabel(hour)} bar`} onChange={(event) => setBar(i, event.target.value)} />
                <span className="histogram-label">{bucketLabel(hour)}</span>
              </label>
            )
          })}
        </div>
      </div>
    </fieldset>
  )
}

// A snapshot's cards: bars for percentages, days and hours for activity.
// section: only the cards in that section of the platform's view (undefined = all).
function BreakdownCards({ account, breakdowns, section }) {
  const cards = breakdownsFor(account.platform).filter((card) => breakdowns[card.key] && (section === undefined || sectionOf(card, account.platform) === section))
  if (!cards.length) return null
  return (
    <div className="breakdown-cards">
      {cards.map((card) => {
        const value = breakdowns[card.key]
        if (card.kind === 'clock') {
          const top = value.levels ? Math.max(...value.levels.filter((bar) => bar !== null)) : null
          return (
            <div key={card.key} className={`breakdown-card${value.levels ? ' breakdown-matrix' : ''}`}>
              <h4>{card.label}{value.utcOffset ? <span className="muted"> · {offsetLabel(value.utcOffset)}</span> : ''}</h4>
              {value.peaks.length > 0 && (
                <ul className="time-list">
                  {value.peaks.map((peak) => <li key={peak.from}><strong>{quarterLabel(peak.from)} – {quarterLabel(peak.to)}</strong></li>)}
                </ul>
              )}
              {value.levels && (
                <div className="hour-chart" role="img" aria-label={`Activity by hour: ${value.levels.map((bar, hour) => (bar === null ? null : `${clockLabel(hour)} ${bar}`)).filter(Boolean).join(', ')}`}>
                  {value.levels.map((bar, hour) => (
                    <span key={hour} className="hour-col" title={`${clockLabel(hour)}: ${bar === null ? '—' : bar.toLocaleString('en-US')}`}>
                      <span className="hour-bar"><span className={bar !== null && bar === top ? 'peak' : ''} style={{ height: `${top && bar !== null ? (bar / top) * 100 : 0}%` }} /></span>
                      <span className="hour-label" aria-hidden="true">{hour % 3 === 0 ? bucketLabel(hour) : ' '}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        }
        if (card.kind === 'times') {
          const days = WEEKDAYS.filter((weekday) => value.levels?.[weekday.id])
          const weekTop = Math.max(0, ...days.flatMap((weekday) => value.levels[weekday.id].filter((bar) => bar !== null)))
          return (
            <div key={card.key} className={`breakdown-card${days.length ? ' breakdown-matrix' : ''}`}>
              <h4>{card.label}{value.utcOffset ? <span className="muted"> · {offsetLabel(value.utcOffset)}</span> : ''}</h4>
              {value.peaks.length > 0 && (
                <ul className="time-list">
                  {value.peaks.map((row) => (
                    <li key={`${row.days.join()}-${row.from}`}><strong>{row.days.map((id) => WEEKDAYS.find((weekday) => weekday.id === id).label).join(', ')}</strong> {clockLabel(row.from)} – {clockLabel(row.to)}</li>
                  ))}
                </ul>
              )}
              {days.length > 0 && (
                <div className="matrix-scroll">
                  <table className="heatmap">
                    <caption className="sr-only">Activity by day and time, as % of the busiest bar</caption>
                    <thead><tr><th scope="col"><span className="sr-only">Day</span></th>{ACTIVITY_BUCKETS.map((hour) => <th key={hour} scope="col">{bucketLabel(hour)}</th>)}</tr></thead>
                    <tbody>
                      {days.map((weekday) => (
                        <tr key={weekday.id}><th scope="row">{weekday.label}</th>{value.levels[weekday.id].map((bar, i) => (
                          <td key={ACTIVITY_BUCKETS[i]} style={bar === null ? undefined : { '--level': weekTop ? bar / weekTop : 0 }} className={bar === null ? 'empty' : undefined}>{bar === null ? '—' : bar.toLocaleString('en-US')}</td>
                        ))}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )
        }
        if (card.kind === 'matrix') {
          const rowsUsed = card.options.filter((option) => value[option.id])
          const columnsUsed = card.columns.filter((column) => rowsUsed.some((option) => value[option.id][column.id] !== undefined))
          const total = (cells) => columnsUsed.reduce((sum, column) => sum + (cells?.[column.id] || 0), 0)
          return (
            <div key={card.key} className="breakdown-card breakdown-matrix">
              <h4>{card.label}</h4>
              <div className="matrix-scroll">
                <table>
                  <thead><tr><th scope="col"><span className="sr-only">Content type</span></th>{columnsUsed.map((column) => <th key={column.id} scope="col">{column.label}</th>)}<th scope="col">Total</th></tr></thead>
                  <tbody>
                    {rowsUsed.map((option) => (
                      <tr key={option.id}><th scope="row">{option.label}</th>{columnsUsed.map((column) => <td key={column.id}>{!columnsFor(card, option.id).includes(column) ? '' : value[option.id][column.id] === undefined ? '—' : value[option.id][column.id].toLocaleString('en-US')}</td>)}<td>{total(value[option.id]).toLocaleString('en-US')}</td></tr>
                    ))}
                  </tbody>
                  {rowsUsed.length > 1 && (
                    <tfoot><tr><th scope="row">All</th>{columnsUsed.map((column) => <td key={column.id}>{rowsUsed.reduce((sum, option) => sum + (value[option.id][column.id] || 0), 0).toLocaleString('en-US')}</td>)}<td>{rowsUsed.reduce((sum, option) => sum + total(value[option.id]), 0).toLocaleString('en-US')}</td></tr></tfoot>
                  )}
                </table>
              </div>
            </div>
          )
        }
        const rows = card.kind === 'shares'
          ? card.options.filter((option) => value[option.id] !== undefined).map((option) => ({ name: option.label, percent: value[option.id] }))
          : value
        return (
          <div key={card.key} className="breakdown-card">
            <h4>{card.label}</h4>
            <ul className="bars">
              {rows.map((row) => (
                <li key={row.name}>
                  <span className="bar-label">{row.name}</span>
                  <span className="bar-track" aria-hidden="true"><span className="bar-fill" style={{ width: `${Math.min(100, row.percent || 0)}%` }} /></span>
                  <span className="bar-value">{row.percent === null ? '—' : `${row.percent}%`}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

// Manage accounts: every account with Edit, Archive (or Restore) and Delete, and Add account. Deleting asks first and
// says what goes with it. Closes only with the X or Escape.
function ManageDialog({ accounts, cards, onClose, onAdd, onEdit, onArchive, onDelete }) {
  const [confirming, setConfirming] = useState('')
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="dialog-backdrop">
      <div className="dialog manage-dialog" role="dialog" aria-modal="true" aria-labelledby="manage-accounts-title">
        <div className="dialog-head">
          <h2 id="manage-accounts-title">Manage accounts</h2>
          <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>
        </div>
        {accounts.length ? (
          <ul className="manage-list">
            {accounts.map((account) => {
              const linked = publicationsOfAccount(cards, account.id).length
              const snapshots = (account.snapshots || []).length
              return (
                <li key={account.id} className={account.archived ? 'archived' : ''}>
                  <div className="manage-who">
                    <AccountIcon platform={account.platform} size={20} />
                    <div>
                      <strong>{accountLabel(account)}</strong>
                      <span className="muted">{accountPlatformLabel(account.platform)}{account.displayName ? ` · ${account.displayName}` : ''} · {account.archived ? 'Archived' : 'Active'}</span>
                      {account.profileUrl && <a href={account.profileUrl} target="_blank" rel="noopener noreferrer">Open profile<span className="sr-only"> (opens in a new tab)</span> ↗</a>}
                    </div>
                  </div>
                  {confirming === account.id ? (
                    <div className="manage-confirm" role="alert">
                      <p>Delete {accountLabel(account)}? {snapshots ? `Its ${snapshots} snapshot${snapshots === 1 ? '' : 's'} will be deleted. ` : ''}{linked ? `${linked} linked post${linked === 1 ? '' : 's'} will stay, unlinked. ` : ''}This can’t be undone{account.archived ? '' : '; archiving keeps the history instead'}.</p>
                      <div className="account-actions">
                        <button type="button" className="button small danger" onClick={() => { onDelete(account); setConfirming('') }}>Yes, delete</button>
                        <button type="button" className="button small" onClick={() => setConfirming('')}>Keep it</button>
                      </div>
                    </div>
                  ) : (
                    <div className="account-actions">
                      <button type="button" className="button small" onClick={() => onEdit(account)}>Edit<span className="sr-only"> {accountLabel(account)}</span></button>
                      <button type="button" className="button small" onClick={() => onArchive(account, !account.archived)}>{account.archived ? 'Restore' : 'Archive'}<span className="sr-only"> {accountLabel(account)}</span></button>
                      <button type="button" className="button small" onClick={() => setConfirming(account.id)}>Delete<span className="sr-only"> {accountLabel(account)}</span></button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ) : <p className="muted">No accounts yet.</p>}
        <div className="dialog-actions">
          <button type="button" className="button primary" onClick={onAdd}>Add account</button>
        </div>
      </div>
    </div>
  )
}
