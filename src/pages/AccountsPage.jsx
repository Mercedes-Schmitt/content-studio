import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePlanner } from '../planner/usePlanner.js'
import { PlatformIcon, formatDate, newId, now, nowLocal } from '../planner/bits.jsx'
import { PLATFORMS } from '../../shared/plannerFields.mjs'
import {
  ACCOUNT_PLATFORMS, HANDLE_MAX, accountLabel, accountPlatformLabel, accountProblem, accountsOn, activeAccountsOn,
  cleanHandle, isProfileUrl, linkPublications, publicationsOfAccount, unlinkedPublications,
} from '../../shared/accounts.mjs'
import { formatMetric, metricInputText, parseMetricInput } from '../../shared/analytics.mjs'
import {
  ACCOUNT_SOURCES, PERIOD_PRESETS, accountSnapshotProblems, accountSnapshotsOf, addAccountSnapshot, deleteAccountSnapshot, metricsFor,
  periodDays, periodLabel, periodStartFor, updateAccountSnapshot,
} from '../../shared/accountAnalytics.mjs'

// Account Analytics (Analytics › Account Analytics, #analytics/accounts): the social media accounts you post from,
// one tab each. Here you add, edit and archive them, and link existing publications to them. Account-level snapshots
// and trends come in the next step; until then each tab shows the account and the content published on it.

const labelOf = (list, id) => list.find((item) => item.id === id)?.label || id
const iconOf = (platform) => ACCOUNT_PLATFORMS.find((item) => item.id === platform)?.icon

export function AccountIcon({ platform, size = 16 }) {
  return <PlatformIcon id={iconOf(platform)} size={size} />
}

export function AccountsPage({ route = '' }) {
  const { cards, status, upsert } = usePlanner()
  const [editing, setEditing] = useState(null) // { account } or { account: null } for a new one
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
    go(account)
    // The first account on a network: offer to link what's already published there (never done without asking).
    if (firstOnPlatform && unlinkedPublications(cards, account.platform).length) setLinking(account)
  }
  const setArchived = (account, value) => upsert({ ...account, archived: value, archivedAt: value ? now() : '' })

  return (
    <section className="accounts-page">
      <Header onAdd={() => setEditing({ account: null })} />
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
            <AccountPanel key={selected.id} account={selected} cards={cards} onEdit={() => setEditing({ account: selected })} onArchive={(value) => setArchived(selected, value)} onLink={() => setLinking(selected)} onSaveAccount={(next) => upsert(next)} />
          ) : (
            <p className="muted">Every account is archived. <button type="button" className="link-button strong" onClick={() => setShowArchived(true)}>Show archived accounts</button></p>
          )}
        </>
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

function Header({ onAdd }) {
  return (
    <>
      <a className="back-link" href="#analytics">← Analytics</a>
      <div className="accounts-head">
        <div>
          <p className="kicker">Analytics</p>
          <h1>Account Analytics</h1>
        </div>
        {onAdd && <button type="button" className="button primary" onClick={onAdd}>Add account</button>}
      </div>
      <p className="lede">How each of your accounts is doing as a whole, separately from how each post did.</p>
    </>
  )
}

function AccountPanel({ account, cards, onEdit, onArchive, onLink, onSaveAccount }) {
  const network = accountPlatformLabel(account.platform)
  // Published content: posted only, newest first.
  const linked = publicationsOfAccount(cards, account.id).filter(({ record }) => record.status === 'posted')
    .sort((a, b) => (b.record.date || '').localeCompare(a.record.date || '') || a.card.title.localeCompare(b.card.title))
  const unlinked = account.archived ? [] : unlinkedPublications(cards, account.platform)
  const onlyActive = activeAccountsOn(cards, account.platform).length === 1
  return (
    <div className="account-panel" role="tabpanel" id="account-panel" aria-labelledby={`account-tab-${account.id}`}>
      <div className="card account-details">
        <div className="account-title">
          <AccountIcon platform={account.platform} size={22} />
          <div>
            <h2>{accountLabel(account)}</h2>
            <p className="muted">{network}{account.displayName ? ` · ${account.displayName}` : ''} · {account.archived ? 'Archived' : 'Active'}</p>
          </div>
        </div>
        {account.profileUrl && <a className="account-profile" href={account.profileUrl} target="_blank" rel="noopener noreferrer">Open profile<span className="sr-only"> (opens in a new tab)</span> ↗</a>}
        <div className="account-actions">
          <button type="button" className="button small" onClick={onEdit}>Edit</button>
          <button type="button" className="button small" onClick={() => onArchive(!account.archived)}>{account.archived ? 'Restore' : 'Archive'}</button>
        </div>
        {account.archived && <p className="muted">Archived: its history stays here, but it can’t be picked for new publications.</p>}
      </div>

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
          <div>
            <span className="account-latest-label">{metrics[0].label}</span>
            <strong>{latestFollowers ? formatMetric(metrics[0], latestFollowers.metrics.followers) : '—'}</strong>
            {latestFollowers && <span className="muted">as of {when(latestFollowers.capturedAt)}</span>}
          </div>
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
                {recorded.length > 0 && (
                  <dl className="account-snapshot-metrics">
                    {recorded.map((metric) => (
                      <div key={metric.key}><dt>{metric.label}</dt><dd>{formatMetric(metric, snapshot.metrics[metric.key])}</dd></div>
                    ))}
                  </dl>
                )}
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
  const metrics = metricsFor(account.platform)
  const initialDays = snapshot ? (snapshot.periodStart ? periodDays(snapshot.periodStart, snapshot.periodEnd) : 0) : 7
  const [capturedAt, setCapturedAt] = useState(snapshot?.capturedAt || nowLocal())
  const [period, setPeriod] = useState(snapshot ? (!snapshot.periodStart ? 'none' : PERIOD_PRESETS.includes(initialDays) && snapshot.periodEnd === snapshot.capturedAt.slice(0, 10) ? String(initialDays) : 'custom') : '7')
  const [start, setStart] = useState(snapshot?.periodStart || '')
  const [end, setEnd] = useState(snapshot?.periodEnd || '')
  const [source, setSource] = useState(snapshot?.source || 'manual')
  const [values, setValues] = useState(() => Object.fromEntries(metrics.map((metric) => [metric.key, metricInputText(metric, snapshot?.metrics[metric.key])])))
  const [notes, setNotes] = useState(snapshot?.notes || '')
  const [problems, setProblems] = useState([])

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // A preset period ends on the capture date.
  const captureDate = capturedAt.slice(0, 10)
  const periodStart = period === 'none' ? '' : period === 'custom' ? start : captureDate ? periodStartFor(captureDate, Number(period)) : ''
  const periodEnd = period === 'none' ? '' : period === 'custom' ? end : captureDate

  const submit = (event) => {
    event.preventDefault()
    const found = []
    const parsed = {}
    for (const metric of metrics) {
      const result = parseMetricInput(metric, values[metric.key])
      if (result.error) found.push(result.error)
      else if (result.value !== null) parsed[metric.key] = result.value
    }
    const next = { id: snapshot?.id || newId(), capturedAt, periodStart, periodEnd, source, metrics: parsed, notes: notes.trim(), createdAt: snapshot?.createdAt || now(), updatedAt: now() }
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
        <p className="field-hint">The follower total is as of the capture time; every other number is for the reporting period. Leave a box blank if the app doesn’t show it: blank stays unknown, never zero.</p>
        <fieldset className="snapshot-metrics">
          <legend>Numbers</legend>
          {metrics.map((metric) => (
            <label key={metric.key}>{metric.label}{metric.availability === 'maybe' && <span className="legend-note"> (if shown)</span>}
              <input type="text" inputMode="decimal" autoComplete="off" value={values[metric.key]} placeholder={metric.unit === 'seconds' ? 'e.g. 12h 30m' : 'e.g. 12.4K'}
                onChange={(event) => { setValues((current) => ({ ...current, [metric.key]: event.target.value })); setProblems([]) }} />
            </label>
          ))}
        </fieldset>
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
