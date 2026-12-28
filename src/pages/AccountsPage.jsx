import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePlanner } from '../planner/usePlanner.js'
import { PlatformIcon, formatDate, newId, now } from '../planner/bits.jsx'
import { PLATFORMS } from '../../shared/plannerFields.mjs'
import { PUBLICATION_STATUSES } from '../../shared/publishing.mjs'
import {
  ACCOUNT_PLATFORMS, HANDLE_MAX, accountLabel, accountPlatformLabel, accountProblem, accountsOn, activeAccountsOn,
  cleanHandle, isProfileUrl, linkPublications, publicationsOfAccount, unlinkedPublications,
} from '../../shared/accounts.mjs'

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
            <AccountPanel key={selected.id} account={selected} cards={cards} onEdit={() => setEditing({ account: selected })} onArchive={(value) => setArchived(selected, value)} onLink={() => setLinking(selected)} />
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

function AccountPanel({ account, cards, onEdit, onArchive, onLink }) {
  const network = accountPlatformLabel(account.platform)
  const linked = publicationsOfAccount(cards, account.id)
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

      <h2 className="account-section-title">Published content</h2>
      {linked.length ? (
        <table className="drafts-table account-content">
          <thead><tr><th scope="col">Idea</th><th scope="col">Platform</th><th scope="col">Status</th><th scope="col">Published</th></tr></thead>
          <tbody>
            {linked.map(({ card, platform, record }) => (
              <tr key={`${card.id}-${platform}`}>
                <td data-label="Idea"><a href={`#planner/idea/${card.id}`}>{card.ref ? `${card.ref} · ` : ''}{card.title}</a></td>
                <td data-label="Platform">{labelOf(PLATFORMS, platform)}</td>
                <td data-label="Status">{labelOf(PUBLICATION_STATUSES, record.status)}</td>
                <td data-label="Published">{record.status === 'posted' && record.date ? formatDate(record.date, true) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">No ideas are linked to {accountLabel(account)} yet.</p>}
      <p className="muted account-next">Account snapshots (followers, views, reach and more) and trends come next.</p>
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

