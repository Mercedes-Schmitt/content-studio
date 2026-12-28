import { useEffect, useRef, useState } from 'react'
import { shotProgress } from '../../shared/ideaBank.mjs'
import { newId } from './bits.jsx'

// Closes a pop-up when you tap or click outside it, or press Escape.
export function useDismiss(open, onClose) {
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onPointer = (event) => { if (ref.current && !ref.current.contains(event.target)) onClose() }
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey) }
  }, [open, onClose])
  return ref
}

/** The three-dot menu for secondary actions. items: [{ label, onSelect, danger?, disabled? }] */
export function MoreMenu({ label, items, className = '' }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const ref = useDismiss(open, close)
  const listRef = useRef(null)
  useEffect(() => { if (open) listRef.current?.querySelector('button:not(:disabled)')?.focus() }, [open])

  function onKeyDown(event) {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    const buttons = [...listRef.current.querySelectorAll('button:not(:disabled)')]
    const at = buttons.indexOf(document.activeElement)
    buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
  }

  return (
    <div className={`more-menu ${className}`} ref={ref}>
      <button type="button" className="more-button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
      </button>
      {open && (
        <div className="more-list" role="menu" ref={listRef} onKeyDown={onKeyDown}>
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" className={item.danger ? 'danger' : ''} disabled={item.disabled} onClick={() => { close(); item.onSelect() }}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Copies text to the clipboard and says so for a moment. */
export function CopyButton({ text, what, label = 'Copy', className = 'copy-button' }) {
  const [state, setState] = useState('')
  useEffect(() => {
    if (!state) return undefined
    const timer = setTimeout(() => setState(''), 2000)
    return () => clearTimeout(timer)
  }, [state])
  async function copy() {
    try { await navigator.clipboard.writeText(text); setState('Copied') } catch { setState('Couldn’t copy') }
  }
  return (
    <button type="button" className={className} onClick={copy} disabled={!text.trim()} aria-label={state ? `${what}: ${state}` : `Copy ${what}`}>
      <span aria-hidden="true">{state || label}</span>
    </button>
  )
}

/**
 * A one-line text box that wraps and grows to show all of a long entry, instead of hiding the end. Return doesn't add
 * a new line (onEnter runs instead, if given), and pasted line breaks become spaces, so each entry stays one line.
 */
function GrowingText({ value, onChange, onEnter, ...rest }) {
  const ref = useRef(null)
  // Content height plus the borders (the box is border-box), so nothing is clipped.
  const fit = () => { const box = ref.current; if (box) { box.style.height = 'auto'; box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px` } }
  useEffect(fit, [value])
  // Measure again whenever its width changes, including when a collapsed section opens and it first gets a width.
  useEffect(() => {
    const box = ref.current
    if (!box || typeof ResizeObserver === 'undefined') return undefined
    let width = box.clientWidth
    const observer = new ResizeObserver(() => { if (box.clientWidth !== width) { width = box.clientWidth; fit() } })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/[\r\n]+/g, ' '))}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onEnter?.(event) } }}
      {...rest}
    />
  )
}

/** The shot list: tick lines off as you film them, edit them in place, add more at the bottom. */
export function ShotList({ shots, onChange }) {
  const [text, setText] = useState('')
  const progress = shotProgress(shots)
  const update = (id, fields) => onChange(shots.map((shot) => (shot.id === id ? { ...shot, ...fields } : shot)))
  function add(event) {
    event.preventDefault()
    const clean = text.trim()
    if (!clean || shots.length >= 100) return
    onChange([...shots, { id: newId(), text: clean.slice(0, 300), done: false }])
    setText('')
  }
  return (
    <div className="shot-list">
      <div className="field-head">
        <span className="field-label" id="shots-label">Shot list</span>
        {progress.total > 0 && <span className="shot-progress">{progress.done} of {progress.total} filmed</span>}
      </div>
      {shots.length > 0 && (
        <ul aria-labelledby="shots-label">
          {shots.map((shot, index) => (
            <li key={shot.id} className={shot.done ? 'done' : ''}>
              <input type="checkbox" checked={shot.done} onChange={(event) => update(shot.id, { done: event.target.checked })} aria-label={`Filmed: ${shot.text || `shot ${index + 1}`}`} />
              <GrowingText value={shot.text} onChange={(value) => update(shot.id, { text: value })} maxLength={300} aria-label={`Shot ${index + 1}`} />
              <button type="button" className="icon-button" onClick={() => onChange(shots.filter((item) => item.id !== shot.id))} aria-label={`Remove shot ${index + 1}`}>×</button>
            </li>
          ))}
        </ul>
      )}
      <div className="shot-add">
        <GrowingText
          value={text}
          onChange={setText}
          onEnter={add}
          placeholder="Add a shot, e.g. Wide of the torii gates at dawn"
          maxLength={300}
          aria-label="New shot"
        />
        <button type="button" className="button small" onClick={add} disabled={!text.trim()}>Add</button>
      </div>
    </div>
  )
}
