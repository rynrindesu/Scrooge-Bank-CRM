import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dateValidityMessage, datePartsToIso, enterDateDigits, padDatePart, parseIsoDate, parsePastedDate } from './date-utils.js'

// Browsers format <input type="date"> by their own locale and will not let Backspace
// cross segments, so the date is typed here as dd/mm/yyyy. The value stays yyyy-mm-dd.
type Segment = 'day' | 'month' | 'year'
type Parts = Record<Segment, string>
// Each segment shrinks to its digits once filled, so a date reads as 09/10/2025.
const SEGMENTS: { key: Segment; label: string; placeholder: string; filled: string; empty: string }[] = [
  { key: 'day', label: 'Day', placeholder: 'dd', filled: '2.2ch', empty: '2.2ch' },
  { key: 'month', label: 'Month', placeholder: 'mm', filled: '2.2ch', empty: '3ch' },
  { key: 'year', label: 'Year', placeholder: 'yyyy', filled: '4.3ch', empty: '4.3ch' }
]

export function DateInput({ value, onChange, name, min, max, required, readOnly, disabled, className = '', 'aria-invalid': ariaInvalid }: React.InputHTMLAttributes<HTMLInputElement>) {
  const [parts, setParts] = useState<Parts>(() => parseIsoDate(String(value ?? '')))
  const inputs = useRef<Partial<Record<Segment, HTMLInputElement | null>>>({})
  const picker = useRef<HTMLInputElement>(null)
  // Focus moves after the render, so the segment being left blurs with the latest parts.
  const pendingFocus = useRef<{ segment: Segment; caret: 'end' | 'select' } | null>(null)
  const locked = readOnly || disabled
  const iso = datePartsToIso(parts)
  const minDate = min === undefined ? undefined : String(min)
  const maxDate = max === undefined ? undefined : String(max)

  // Only a value set from outside (a prefill or a reset) replaces what is being typed.
  useEffect(() => {
    const incoming = parseIsoDate(String(value ?? ''))
    if (datePartsToIso(incoming) !== iso) setParts(incoming)
  }, [value])

  useLayoutEffect(() => {
    if (!pendingFocus.current) return
    const { segment, caret } = pendingFocus.current
    pendingFocus.current = null
    move(segment, caret)
  })

  useEffect(() => {
    inputs.current.day?.setCustomValidity(dateValidityMessage(parts, { min: minDate, max: maxDate }))
  }, [parts, minDate, maxDate])

  function move(segment: Segment, caret: 'end' | 'select') {
    const input = inputs.current[segment]
    input?.focus()
    if (caret === 'select') input?.select()
    else input?.setSelectionRange(input.value.length, input.value.length)
  }

  function update(next: Parts) {
    setParts(next)
    const nextIso = datePartsToIso(next)
    if (nextIso !== datePartsToIso(parseIsoDate(String(value ?? '')))) {
      const target = { name, value: nextIso }
      onChange?.({ target, currentTarget: target } as React.ChangeEvent<HTMLInputElement>)
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>, index: number) {
    if (locked) return
    const { key } = SEGMENTS[index]
    const previous = SEGMENTS[index - 1]?.key
    const following = SEGMENTS[index + 1]?.key
    const input = event.currentTarget
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length

    if (event.key === 'Backspace' && atStart && previous) {
      event.preventDefault()
      pendingFocus.current = { segment: previous, caret: 'end' }
      update({ ...parts, [previous]: parts[previous].slice(0, -1) })
    } else if (event.key === 'ArrowLeft' && atStart && previous) {
      event.preventDefault()
      move(previous, 'end')
    } else if (event.key === 'ArrowRight' && atEnd && following) {
      event.preventDefault()
      move(following, 'select')
    } else if (['/', '-', '.', ' '].includes(event.key)) {
      event.preventDefault()
      if (!parts[key] || !following) return
      pendingFocus.current = { segment: following, caret: 'select' }
      update({ ...parts, [key]: padDatePart(key, parts[key]) })
    }
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>, index: number) {
    const { key } = SEGMENTS[index]
    const { value: digits, advance } = enterDateDigits(key, event.target.value, parts[key])
    if (advance && SEGMENTS[index + 1]) pendingFocus.current = { segment: SEGMENTS[index + 1].key, caret: 'select' }
    update({ ...parts, [key]: digits })
  }

  function handlePaste(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = parsePastedDate(event.clipboardData.getData('text'))
    if (!pasted || locked) return
    event.preventDefault()
    pendingFocus.current = { segment: 'year', caret: 'end' }
    update(pasted)
  }

  function handleBlur(key: Segment) {
    const padded = padDatePart(key, parts[key])
    if (padded !== parts[key]) update({ ...parts, [key]: padded })
  }

  function openPicker() {
    try {
      picker.current?.showPicker()
    } catch {
      move('day', 'select')
    }
  }

  return <div role="group" aria-invalid={ariaInvalid} className={`${className} relative flex items-center focus-within:border-signal focus-within:shadow-[0_0_0_1px_var(--color-ink),0_0_0_2px_var(--color-signal)] ${disabled ? 'opacity-60' : ''}`}>
    {SEGMENTS.map(({ key, label, placeholder, filled, empty }, index) => <React.Fragment key={key}>
      {index > 0 && <span aria-hidden="true" className={parts[key] || parts[SEGMENTS[index - 1].key] ? 'text-fg' : 'text-fg-faint'}>/</span>}
      <input ref={element => { inputs.current[key] = element }} type="text" inputMode="numeric" autoComplete="off"
        aria-label={label} placeholder={placeholder} value={parts[key]} required={required} readOnly={readOnly} disabled={disabled}
        style={{ width: parts[key] ? filled : empty }} className="bg-transparent border-0 p-0 text-center tabular-nums shadow-none! placeholder:text-fg-faint"
        onChange={event => handleChange(event, index)} onKeyDown={event => handleKeyDown(event, index)}
        onPaste={handlePaste} onClick={event => event.currentTarget.select()} onBlur={() => handleBlur(key)} />
    </React.Fragment>)}
    {/* Holds the form value under `name` and supplies the calendar popup. */}
    <input ref={picker} type="date" name={name} value={iso} min={min} max={max} tabIndex={-1} aria-hidden="true" disabled={disabled}
      className="absolute right-0 bottom-0 w-px h-px opacity-0 pointer-events-none" onChange={event => update(parseIsoDate(event.target.value))} />
    {!locked && <button type="button" aria-label="Open calendar" onClick={openPicker} className="ml-auto shrink-0 text-fg hover:text-signal transition-colors">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" />
      </svg>
    </button>}
  </div>
}
