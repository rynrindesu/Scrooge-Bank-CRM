import { useEffect, useId, useRef, useState } from 'react'
import { ASEAN_COUNT } from './countries.js'
import { PHONE_COUNTRIES, joinPhone, phoneCountryLabel, phoneIssue, searchPhoneCountries, splitPhone } from './phone.js'
import { FieldHeading } from './ui'

type PhoneCountry = { code: string; name: string; dial: string }

// Two boxes for one stored value ("+6591234567"): a country picker that searches by name,
// nationality or dial code, and the local number, checked against that country's lengths.
// A number that was already saved isn't checked until it changes, so an older number
// can't stop an agent from saving other edits.
export function PhoneInput({ name, label, hint, value, onChange, required, invalid }: {
  name: string
  label: string
  hint?: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  invalid?: boolean
}) {
  const [code, setCode] = useState(() => splitPhone(value).code)
  const [number, setNumber] = useState(() => splitPhone(value).national)
  const [seen, setSeen] = useState(value)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [touched, setTouched] = useState(false)
  const numberInput = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const original = useRef(value)
  const baseId = useId()
  const listId = `${baseId}-countries`
  const numberId = `${baseId}-number`

  // The form replaced the value (a loaded draft, say), rather than this field changing it.
  if (value !== seen) {
    const stored = splitPhone(value)
    setSeen(value); setCode(stored.code); setNumber(stored.national)
  }

  const options = (open ? searchPhoneCountries(query) : []) as PhoneCountry[]
  const showingAll = options === (PHONE_COUNTRIES as PhoneCountry[])
  const issue = value === original.current ? '' : phoneIssue(code, number)
  const showIssue = touched && issue !== ''

  useEffect(() => { numberInput.current?.setCustomValidity(issue) }, [issue])
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  function emit(nextCode: string, nextNumber: string) {
    const next = joinPhone(nextCode, nextNumber)
    setSeen(next)
    if (next !== value) onChange(next)
  }
  function openList() {
    setQuery('')
    setActive(Math.max(0, PHONE_COUNTRIES.findIndex(country => country.code === code)))
    setOpen(true)
  }
  function choose(country: PhoneCountry, moveToNumber: boolean) {
    setCode(country.code)
    setOpen(false)
    emit(country.code, number)
    if (number) setTouched(true)
    if (moveToNumber) numberInput.current?.focus()
  }
  function changeNumber(text: string) {
    // A full number pasted with its code also picks the country.
    if (text.trim().startsWith('+')) {
      const pasted = splitPhone(text)
      setCode(pasted.code); setNumber(pasted.national); emit(pasted.code, pasted.national)
      return
    }
    const cleaned = text.replace(/[^\d\s()-]/g, '')
    setNumber(cleaned)
    emit(code, cleaned)
  }
  function keyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openList() }
      // Typing after Escape starts a new search; the box empties before the letter lands.
      else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) openList()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(index => Math.min(options.length - 1, Math.max(0, index + step)))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (options[active]) choose(options[active], true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Tab' && query.trim() && options[active]) {
      // Tab takes the highlighted match, as Enter does, then moves on.
      choose(options[active], false)
    }
  }

  return <div>
    <label htmlFor={numberId} className="block"><FieldHeading label={label} hint={hint} /></label>
    {/* Sized by the width this field has, which depends on the form's columns and the sidebar,
        not the screen: side by side when both boxes fit, stacked when they don't. */}
    <div className={`@container relative ${open ? 'z-30' : ''}`}>
    <div className="flex flex-col @min-[19rem]:flex-row gap-2">
      <div className="relative w-full @min-[19rem]:w-36 @min-[32rem]:w-52 shrink-0">
        <input aria-label="Phone country code" value={open ? query : phoneCountryLabel(code)} readOnly={!open}
          autoComplete="off" spellCheck={false} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? `${listId}-${options[active].code}` : undefined}
          placeholder={phoneCountryLabel(code)}
          className="select-control w-full text-ellipsis bg-ink border border-line px-3 h-9 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal transition-colors cursor-pointer"
          onChange={event => { setQuery(event.target.value); setActive(0) }}
          onFocus={openList} onClick={() => { if (!open) openList() }}
          onBlur={() => setOpen(false)} onKeyDown={keyDown} />
        {open && <ul ref={list} id={listId} role="listbox" aria-label="Countries and country codes"
          className="absolute left-0 top-full mt-1 z-30 w-full @min-[19rem]:w-[min(20rem,100cqw)] max-h-64 overflow-y-auto border border-line bg-panel shadow-lg text-[13px]">
          {options.length === 0 && <li className="px-3 py-2 text-fg-dim">No country matches “{query.trim()}”.</li>}
          {options.map((country, index) => <li key={country.code} id={`${listId}-${country.code}`} role="option" data-index={index}
            aria-selected={country.code === code}
            // mousedown, not click, so the choice lands before the input's blur closes the list.
            onMouseDown={event => { event.preventDefault(); choose(country, true) }} onMouseEnter={() => setActive(index)}
            className={`px-3 py-1.5 flex items-center justify-between gap-3 cursor-pointer ${index === active ? 'bg-panel-2 text-fg' : 'text-fg-dim'}
              ${showingAll && index === ASEAN_COUNT ? 'border-t border-line' : ''}`}>
            <span className={country.code === code ? 'text-signal' : ''}>{country.name}</span>
            <span className="font-mono text-[11px] text-fg-faint shrink-0">{country.dial}</span>
          </li>)}
        </ul>}
      </div>
      <input ref={numberInput} id={numberId} name={name} type="tel" inputMode="tel" autoComplete="off" value={number} maxLength={25}
        required={required} aria-invalid={invalid || showIssue}
        className="w-full @min-[19rem]:w-0 @min-[19rem]:flex-1 bg-ink border border-line px-3 h-9 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal transition-colors"
        onChange={event => changeNumber(event.target.value)} onBlur={() => setTouched(true)} />
    </div>
    </div>
    {showIssue && <p className="text-xs text-danger mt-1">{issue}</p>}
  </div>
}
