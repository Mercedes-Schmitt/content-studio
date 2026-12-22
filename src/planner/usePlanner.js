import { useEffect, useRef, useState } from 'react'
import { now } from './bits.jsx'

const META = ['ref', 'version']
const content = (card) => JSON.stringify(Object.fromEntries(Object.entries(card).filter(([key]) => !META.includes(key))))

/**
 * Loads the whole planner (every card, whatever its category) and saves changes. The Content Planner and SEO pages
 * both use this, each showing only its own category.
 *
 * Saving sends only the cards that changed since the last save, with the version each was loaded at, one save at a
 * time (changes made while a save is on its way go in the next one). If a card changed somewhere else in the
 * meantime (another tab, or an app like ChatGPT through the API), the save is refused, the planner reloads the
 * latest, and `generation` goes up so open pages start again from it.
 */
export function usePlanner() {
  const [cards, setCards] = useState(null)
  const [status, setStatus] = useState('')
  const [loadError, setLoadError] = useState(false) // the first load failed (the dashboard shows an error, not zeros)
  const [seoAsOf, setSeoAsOf] = useState('')
  const [generation, setGeneration] = useState(0)
  const latest = useRef(null) // the cards as they are on this page right now
  const synced = useRef(new Map()) // id -> { json, version } as last saved or loaded
  const saving = useRef(false)
  const again = useRef(false)

  function adopt(list) {
    synced.current = new Map(list.map((card) => [card.id, { json: content(card), version: card.version }]))
    latest.current = list
    setCards(list)
  }

  function load() {
    return fetch('/api/planner')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error())))
      .then((data) => { adopt(data.cards || []); setSeoAsOf(data.seo?.asOf || ''); setLoadError(false) })
  }

  useEffect(() => {
    load().catch(() => { adopt([]); setLoadError(true); setStatus("Couldn't load your planner. Is the studio running?") })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function flush() {
    if (saving.current) { again.current = true; return }
    const local = latest.current || []
    const save = local.filter((card) => synced.current.get(card.id)?.json !== content(card))
      .map((card) => ({ ...card, version: synced.current.get(card.id)?.version }))
    const ids = new Set(local.map((card) => card.id))
    const remove = [...synced.current].filter(([id]) => !ids.has(id)).map(([id, item]) => ({ id, version: item.version }))
    if (!save.length && !remove.length) return

    saving.current = true
    setStatus('Saving…')
    fetch('/api/planner', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ save, remove }) })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw Object.assign(new Error(body.error || ''), { status: response.status, body })
        // Remember what was saved (as this page sent it) with the version the database gave it.
        const stored = new Map((body.cards || []).map((card) => [card.id, card]))
        for (const card of save) synced.current.set(card.id, { json: content(card), version: stored.get(card.id)?.version })
        for (const item of remove) synced.current.delete(item.id)
        const withMeta = (card) => (stored.has(card.id) ? { ...card, ref: stored.get(card.id).ref, version: stored.get(card.id).version } : card)
        latest.current = latest.current.map(withMeta)
        setCards(latest.current)
        saving.current = false
        if (again.current) { again.current = false; flush() } else setStatus('Saved')
      })
      .catch((error) => {
        saving.current = false
        again.current = false
        // Refused because of a conflict, or because it would leave analytics invalid: show what's stored again.
        if (error.status === 409 && (error.body?.conflict || error.body?.reload || error.body?.analytics)) {
          setStatus(error.body.conflict
            ? 'That idea was changed somewhere else, so your last change wasn’t saved. The planner now shows the latest version.'
            : error.body.analytics ? `${error.message} Your last change wasn’t saved.` : error.message)
          load().then(() => setGeneration((value) => value + 1)).catch(() => {})
          return
        }
        setStatus(error.status === 409 ? error.message : "Couldn't save. Your last change isn't stored yet.")
      })
  }

  function save(next) {
    latest.current = next
    setCards(next)
    flush()
  }

  // Adds or replaces any number of cards in one save. The version always comes from this page's copy.
  const upsert = (...changed) => {
    let next = latest.current
    for (const card of changed) {
      const { version, ...rest } = card // eslint-disable-line no-unused-vars
      const current = next.find((item) => item.id === card.id)
      const stamped = { ...rest, ...(current?.version !== undefined && { version: current.version }), updated: now(), created: card.created || now() }
      next = current ? next.map((item) => (item.id === card.id ? stamped : item)) : [...next, stamped]
    }
    save(next)
  }
  const remove = (card) => save(latest.current.filter((item) => item.id !== card.id))
  // Changes some fields of one stored card, leaving the rest as stored (analytics save this way).
  const patch = (id, fields) => { const current = latest.current.find((item) => item.id === id); if (current) upsert({ ...current, ...fields }) }

  // Fetches the latest cards again (the dashboard does when you come back to it, so changes made elsewhere, like in
  // ChatGPT, show up). Skipped while changes are waiting to be saved, so nothing typed here is lost.
  const reload = () => {
    if (saving.current || [...(latest.current || [])].some((card) => synced.current.get(card.id)?.json !== content(card))) return Promise.resolve()
    return load().then(() => setStatus('')).catch(() => { if (!latest.current?.length) setLoadError(true) })
  }

  return { cards, status, setStatus, seoAsOf, generation, save, upsert, patch, remove, reload, loadError }
}
