import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  METRICS, METRIC_GROUPS, NOTES_MAX, SCOPES, SCOPED_PLATFORMS, SOURCES, addSnapshot, ageLabel, calculatedRates, deleteSnapshot, eligibility, formatMetric, metricInputText,
  parseMetricInput, postAge, postAgeHours, sameScope, scopeLabel, snapshotCount, snapshotProblems, snapshotsOf, updateSnapshot,
} from '../../shared/analytics.mjs'
import { publicationOf, publishedAt } from '../../shared/publishing.mjs'

// The post's age at a capture: hours in the first two days when the publication time is known, otherwise days.
const ageAt = (card, platform, capturedAt) => ageLabel(postAge(card, platform, capturedAt), postAgeHours(card, platform, capturedAt))
// A calculated rate's value for people: a percentage, or a plain number (its name says "per 1,000 views").
const rateText = (rate) => (rate.value === null ? '—' : rate.unit === 'per_1000_views' ? `${rate.value}` : `${rate.value}%`)
import { PLATFORMS, PlatformIcon, labelOf, newId, now, nowLocal, studioZone, today } from './bits.jsx'

// "22 Dec 2026, 14:30" from "2026-12-22T14:30" (studio time, shown as it is).
export const formatCapture = (stamp) => {
  if (!stamp) return ''
  const [date, time] = stamp.split('T')
  return `${new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${time}`
}
const formatEntered = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')

/** The one-line summary when the Performance section is folded. */
export function performanceSummary(card) {
  const counts = (card.platforms || []).map((id) => [id, snapshotCount(card, id)]).filter(([, n]) => n)
  if (!counts.length) return ''
  const total = counts.reduce((sum, [, n]) => sum + n, 0)
  return `${total} snapshot${total === 1 ? '' : 's'} · ${counts.map(([id]) => labelOf(PLATFORMS, id)).join(', ')}`
}

/**
 * Performance: analytics snapshots per platform, under Publishing. Snapshots save straight away (separately from the
 * idea's other changes), and only for a platform that's saved as Posted with a published date (shared/analytics.mjs).
 * stored: the idea as saved. pending: platforms whose publishing details have unsaved changes on the page.
 */
export function Performance({ stored, isSaved, pending, onSaveAnalytics }) {
  const platforms = stored.platforms || []
  const firstWithData = platforms.find((id) => snapshotCount(stored, id)) || platforms.find((id) => eligibility(stored, id, today()).eligible) || platforms[0] || ''
  const [platform, setPlatform] = useState(firstWithData)
  const [chosen, setChosen] = useState({}) // platform -> selected snapshot id (the latest when not chosen)
  const [editing, setEditing] = useState(null) // { snapshot? } while the form is open
  const [deleting, setDeleting] = useState(null)
  const shown = platforms.includes(platform) ? platform : firstWithData

  if (!isSaved) return <p className="hint">Save the idea first, then add its analytics here.</p>
  if (!platforms.length) return <p className="hint">Pick a platform under Publishing first. Analytics are recorded per platform.</p>

  const snapshots = snapshotsOf(stored, shown) // latest first
  const selected = snapshots.find((item) => item.id === chosen[shown]) || snapshots[0] || null
  const allowed = eligibility(stored, shown, today())
  const unsaved = pending.includes(shown)
  const canAdd = allowed.eligible && !unsaved
  const name = labelOf(PLATFORMS, shown)

  function save(next, message) {
    onSaveAnalytics(next.analytics, message)
  }

  return (
    <div className="perf">
      {platforms.length > 1 && (
        <div className="view-switch perf-switch" role="group" aria-label="Platform">
          {platforms.map((id) => (
            <button key={id} type="button" className={id === shown ? 'active' : ''} aria-pressed={id === shown} onClick={() => setPlatform(id)}>
              <PlatformIcon id={id} size={16} />{labelOf(PLATFORMS, id)}{snapshotCount(stored, id) > 0 && <span className="perf-count">{snapshotCount(stored, id)}</span>}
            </button>
          ))}
        </div>
      )}

      {unsaved && <p className="perf-note">Save the idea first: {name}’s publishing details have changes that aren’t saved yet.</p>}
      {!unsaved && !allowed.eligible && <p className="perf-note">{allowed.reason}</p>}

      <div className="perf-bar">
        {snapshots.length > 0 && (
          <label className="perf-pick">Snapshot
            <select value={selected?.id || ''} onChange={(event) => setChosen((current) => ({ ...current, [shown]: event.target.value }))} aria-label={`${name} snapshot`}>
              {snapshots.map((item, index) => (
                <option key={item.id} value={item.id}>{formatCapture(item.capturedAt)} · {ageAt(stored, shown, item.capturedAt)}{item.scope ? ` · ${scopeLabel(item.scope)}` : ''}{index === 0 ? ' (latest)' : ''}</option>
              ))}
            </select>
          </label>
        )}
        <div className="perf-actions">
          {selected && <button type="button" className="button" onClick={() => setEditing({ snapshot: selected })}>Edit</button>}
          {selected && <button type="button" className="button" onClick={() => setDeleting(selected)}>Delete</button>}
          <button type="button" className="button primary" disabled={!canAdd} onClick={() => setEditing({})}>Add analytics</button>
        </div>
      </div>

      {!snapshots.length && allowed.eligible && !unsaved && <p className="hint">No analytics for {name} yet. Add a snapshot whenever you check the numbers: each one is kept, so you can see how the post grows.</p>}
      {selected && <SnapshotView card={stored} platform={shown} snapshot={selected} />}
      {snapshots.length > 1 && <Trend card={stored} platform={shown} snapshots={[...snapshots].reverse()} selectedId={selected?.id} onSelect={(id) => setChosen((current) => ({ ...current, [shown]: id }))} />}

      {editing && (
        <SnapshotForm
          card={stored}
          platform={shown}
          snapshot={editing.snapshot}
          onCancel={() => setEditing(null)}
          onSubmit={(snapshot) => {
            const next = editing.snapshot ? updateSnapshot(stored, shown, snapshot) : addSnapshot(stored, shown, snapshot)
            save(next, editing.snapshot ? 'Snapshot updated' : 'Snapshot added')
            setChosen((current) => ({ ...current, [shown]: snapshot.id }))
            setEditing(null)
          }}
        />
      )}
      {deleting && createPortal(
        <div className="dialog-backdrop" onMouseDown={() => setDeleting(null)}>
          <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-snapshot-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="dialog-head"><h2 id="delete-snapshot-title">Delete this snapshot?</h2></div>
            <p>The {name} numbers captured {formatCapture(deleting.capturedAt)} will be gone. Other snapshots stay. This can’t be undone.</p>
            <div className="dialog-actions">
              <button type="button" className="button" onClick={() => setDeleting(null)} autoFocus>Keep it</button>
              <button type="button" className="button danger" onClick={() => { save(deleteSnapshot(stored, shown, deleting.id), 'Snapshot deleted'); setChosen((current) => ({ ...current, [shown]: '' })); setDeleting(null) }}>Delete snapshot</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

function SnapshotView({ card, platform, snapshot }) {
  const recorded = METRICS.filter((metric) => snapshot.metrics[metric.key] !== undefined)
  const missing = METRICS.filter((metric) => snapshot.metrics[metric.key] === undefined)
  const rates = calculatedRates(snapshot.metrics)
  return (
    <div className="perf-snapshot">
      <p className="perf-when">
        <strong>Captured {formatCapture(snapshot.capturedAt)}</strong> · {ageAt(card, platform, snapshot.capturedAt)} · {labelOf(SOURCES, snapshot.source).toLowerCase()}
        {snapshot.scope && <> · <span className="perf-scope">{scopeLabel(snapshot.scope)}</span></>}
      </p>
      {recorded.length > 0 && (
        <dl className="perf-metrics">
          {recorded.map((metric) => (
            <div key={metric.key} className="perf-metric"><dt>{metric.short || metric.label}</dt><dd>{formatMetric(metric, snapshot.metrics[metric.key])}</dd></div>
          ))}
        </dl>
      )}
      {missing.length > 0 && recorded.length > 0 && <p className="perf-missing">Not recorded: {missing.map((metric) => metric.label.toLowerCase()).join(', ')}.</p>}
      {recorded.length > 0 && (
        <div className="perf-rates">
          <h3>Worked out from this snapshot</h3>
          <ul>
            {rates.map((rate) => (
              <li key={rate.id} className={rate.value === null ? 'unavailable' : ''}>
                <span className="perf-rate-label">{rate.label}</span>
                <span className="perf-rate-value">{rateText(rate)}</span>
                <span className="perf-rate-formula">{rate.value === null ? rate.reason : rate.formula}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {snapshot.notes && <p className="perf-notes"><span className="field-label">Notes</span>{snapshot.notes}</p>}
      <p className="perf-entered">Entered {formatEntered(snapshot.createdAt)}{snapshot.updatedAt && snapshot.updatedAt !== snapshot.createdAt ? ` · corrected ${formatEntered(snapshot.updatedAt)}` : ''}</p>
    </div>
  )
}

// How the numbers moved between snapshots (oldest first). Each reading is the running total at that time, so the
// change from the one before is shown; they're never added up. No change is shown between snapshots with different
// scopes (Instagram alone versus Facebook + Instagram): they don't measure the same thing.
const TREND_KEYS = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'followersGained']
function Trend({ card, platform, snapshots, selectedId, onSelect }) {
  const columns = METRICS.filter((metric) => TREND_KEYS.includes(metric.key) && snapshots.some((item) => item.metrics[metric.key] !== undefined))
  const engagement = (item) => calculatedRates(item.metrics).find((rate) => rate.id === 'engagement_rate').value
  const showEngagement = snapshots.some((item) => engagement(item) !== null)
  return (
    <div className="perf-trend">
      <h3>Over time</h3>
      <div className="perf-trend-scroll" tabIndex={0} role="region" aria-label="Analytics over time">
        <table>
          <thead>
            <tr><th scope="col">Captured</th>{columns.map((metric) => <th key={metric.key} scope="col">{metric.short || metric.label}</th>)}{showEngagement && <th scope="col">Engagement</th>}</tr>
          </thead>
          <tbody>
            {snapshots.map((item, index) => {
              const before = snapshots[index - 1]
              return (
                <tr key={item.id} className={item.id === selectedId ? 'selected' : ''}>
                  <th scope="row">
                    <button type="button" className="link-button" onClick={() => onSelect(item.id)} aria-label={`Show the snapshot from ${formatCapture(item.capturedAt)}`}>{formatCapture(item.capturedAt).replace(/ \d{4},/, ',')}</button>
                    <span className="perf-age">{ageAt(card, platform, item.capturedAt)}</span>
                    {item.scope && <span className="perf-age">{scopeLabel(item.scope)}</span>}
                  </th>
                  {columns.map((metric) => {
                    const value = item.metrics[metric.key]
                    const prior = before && sameScope(before, item) ? before.metrics[metric.key] : undefined
                    const change = value !== undefined && prior !== undefined ? value - prior : null
                    return (
                      <td key={metric.key}>
                        {value === undefined ? <span className="muted" aria-label="not recorded">—</span> : formatMetric(metric, value)}
                        {change !== null && change !== 0 && <span className={`perf-change ${change > 0 ? 'up' : 'down'}`}>{change > 0 ? '+' : '−'}{formatMetric(metric, Math.abs(change))}</span>}
                      </td>
                    )
                  })}
                  {showEngagement && <td>{engagement(item) === null ? <span className="muted" aria-label="not available">—</span> : `${engagement(item)}%`}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Adding or correcting a snapshot. Checked with the same rules as the save check and the API. */
function SnapshotForm({ card, platform, snapshot, onCancel, onSubmit }) {
  const [capturedAt, setCapturedAt] = useState(snapshot?.capturedAt || nowLocal())
  const [source, setSource] = useState(snapshot?.source || 'manual')
  const scoped = SCOPED_PLATFORMS.includes(platform)
  // Instagram: whose numbers these are. New snapshots start as Instagram only; older ones keep what they had.
  const [scope, setScope] = useState(scoped ? (snapshot ? snapshot.scope || '' : 'instagram') : '')
  const [values, setValues] = useState(() => Object.fromEntries(METRICS.map((metric) => [metric.key, metricInputText(metric, snapshot?.metrics[metric.key])])))
  const [notes, setNotes] = useState(snapshot?.notes || '')
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState('')
  const busy = useRef(false) // one submit at a time: a double click can't add it twice
  const name = labelOf(PLATFORMS, platform)
  const { date } = publicationOf(card, platform)
  const published = publishedAt(card, platform)
  const zone = studioZone()
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  function submit(event) {
    event.preventDefault()
    event.stopPropagation()
    if (busy.current) return
    const metrics = {}
    const wrong = {}
    for (const metric of METRICS) {
      const result = parseMetricInput(metric, values[metric.key])
      if (result.error) wrong[metric.key] = result.error
      else if (result.value !== null) metrics[metric.key] = result.value
    }
    setErrors(wrong)
    if (Object.keys(wrong).length) { setProblem('Some numbers need fixing.'); return }
    const stamp = now()
    const base = snapshot
      ? { ...snapshot, capturedAt, source, metrics, notes: notes.trim(), updatedAt: stamp }
      : { id: newId(), capturedAt, source, metrics, notes: notes.trim(), createdAt: stamp, updatedAt: stamp }
    const { scope: _old, ...rest } = base // eslint-disable-line no-unused-vars
    const next = scope ? { ...rest, scope } : rest
    const problems = snapshotProblems(card, platform, next, { now: nowLocal(), replacing: snapshot?.id || null })
    if (problems.length) { setProblem(problems.map((item) => item.message).join(' ')); return }
    busy.current = true
    onSubmit(next)
  }

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onCancel}>
      <form className="dialog perf-form" role="dialog" aria-modal="true" aria-labelledby="snapshot-title" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} onSubmit={submit} noValidate>
        <div className="dialog-head">
          <h2 id="snapshot-title">{snapshot ? 'Edit snapshot' : 'Add analytics'} <span className="perf-form-platform"><PlatformIcon id={platform} size={16} />{name}</span></h2>
          <button type="button" className="close" onClick={onCancel} aria-label="Close">×</button>
        </div>
        <p className="hint">Leave out anything you don’t have: a blank stays unknown, it doesn’t count as zero. Published {published.length === 16 ? formatCapture(published) : formatCapture(`${date}T00:00`).replace(', 00:00', '')}.</p>
        <div className="field-row">
          <label>Captured at
            <input type="datetime-local" value={capturedAt} min={published.length === 16 ? published : `${date}T00:00`} max={nowLocal()} onChange={(event) => setCapturedAt(event.target.value)} required />
          </label>
          <label>Source
            <select value={source} onChange={(event) => setSource(event.target.value)}>{SOURCES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
          </label>
          {scoped && (
            <label>Numbers from
              <select value={scope} onChange={(event) => setScope(event.target.value)}>
                {snapshot && !snapshot.scope && <option value="">Not recorded</option>}
                {SCOPES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className="perf-form-tip">When the numbers were read. For a screenshot, when it was taken.{zone && zone !== browserZone ? ` Times are studio time (${zone}).` : ''}</p>
        {METRIC_GROUPS.map((group) => (
          <fieldset key={group.id} className="perf-fields">
            <legend>{group.label}</legend>
            {METRICS.filter((metric) => metric.group === group.id).map((metric) => (
              <label key={metric.key} className={errors[metric.key] ? 'has-error' : ''}>
                {metric.label}{metric.unit === 'seconds' ? ' (seconds or 1:05)' : metric.unit === 'percent' ? ' (%)' : ''}
                <input
                  type="text"
                  inputMode={metric.unit === 'count' ? 'numeric' : 'decimal'}
                  value={values[metric.key]}
                  onChange={(event) => { const value = event.target.value; setValues((current) => ({ ...current, [metric.key]: value })) }}
                  aria-invalid={Boolean(errors[metric.key])}
                  autoComplete="off"
                />
                {errors[metric.key] && <span className="field-error">{errors[metric.key]}</span>}
              </label>
            ))}
          </fieldset>
        ))}
        <label>Notes (optional)<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} maxLength={NOTES_MAX} placeholder="What stood out: where views came from, comments, what to try next time" /></label>
        {problem && <p className="field-error" role="alert">{problem}</p>}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="button primary">{snapshot ? 'Save changes' : 'Save snapshot'}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
