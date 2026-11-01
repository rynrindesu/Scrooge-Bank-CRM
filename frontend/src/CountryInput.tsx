import { useEffect, useId, useRef, useState } from 'react'
import { ASEAN_COUNT, COUNTRY_OPTIONS, searchCountries, toCountryName } from './countries.js'

type Country = { code: string; name: string }

// A text box that is also a dropdown: open the full list with the arrow (Singapore and
// ASEAN first), or type a name, code ("sg", "sgp") or nationality ("Singaporean") to
// filter it. Leaving the box turns any accepted spelling into the country's list name.
// A value that isn't a country blocks the form from submitting.
export function CountryInput({ name, value, onChange, required, invalid }: {
  name: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  invalid?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()

  const typed = value.trim()
  const known = toCountryName(typed)
  // While the text is already a chosen country, the arrow shows the whole list.
  const [showAll, setShowAll] = useState(false)
  const options: Country[] = showAll || known === typed ? COUNTRY_OPTIONS : searchCountries(typed)
  const unknown = typed !== '' && !known

  useEffect(() => {
    input.current?.setCustomValidity(unknown ? 'Choose a country from the list.' : '')
  }, [unknown])
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  function show(all: boolean) {
    setShowAll(all)
    const list = all || known === typed ? COUNTRY_OPTIONS : searchCountries(typed)
    setActive(Math.max(0, list.findIndex(country => country.name === known)))
    setOpen(true)
  }
  function choose(country: Country) {
    onChange(country.name)
    setOpen(false)
    setShowAll(false)
  }
  function settle() {
    setOpen(false)
    setShowAll(false)
    if (known && known !== value) onChange(known)
  }
  function keyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) return show(false)
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(index => Math.min(options.length - 1, Math.max(0, index + step)))
    } else if (event.key === 'Enter' && open && options[active]) {
      event.preventDefault()
      choose(options[active])
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Tab' && open && typed && options[active] && !known) {
      // Tab takes the highlighted suggestion, as Enter does, then moves on.
      choose(options[active])
    }
  }

  return <div className="relative">
    <input ref={input} name={name} value={value} required={required} autoComplete="off" spellCheck={false}
      role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-invalid={invalid || unknown}
      aria-activedescendant={open && options[active] ? `${listId}-${options[active].code}` : undefined}
      placeholder="Type or choose a country"
      className="select-control w-full bg-ink border border-line px-3 h-9 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal transition-colors"
      onChange={event => { onChange(event.target.value); setShowAll(false); setActive(0); setOpen(true) }}
      onFocus={() => show(false)} onBlur={settle} onKeyDown={keyDown} />
    {/* Click area over the select-style arrow. A span, not a button: inside the Field <label>
        a button would steal the label's click. */}
    <span aria-hidden="true" className="absolute right-0 top-0 h-9 w-8 cursor-pointer"
      onMouseDown={event => {
        event.preventDefault()
        if (open) setOpen(false)
        else { input.current?.focus(); show(true) }
      }} />
    {open && <ul ref={list} id={listId} role="listbox" className="absolute left-0 right-0 top-full mt-1 z-30 max-h-64 overflow-y-auto border border-line bg-panel shadow-lg text-[13px]">
      {options.length === 0 && <li className="px-3 py-2 text-fg-dim">No country matches “{typed}”.</li>}
      {options.map((country, index) => <li key={country.code} id={`${listId}-${country.code}`} role="option" data-index={index}
        aria-selected={country.name === known}
        // mousedown, not click, so the choice lands before the input's blur closes the list.
        onMouseDown={event => { event.preventDefault(); choose(country) }} onMouseEnter={() => setActive(index)}
        className={`px-3 py-1.5 flex items-center justify-between gap-3 cursor-pointer ${index === active ? 'bg-panel-2 text-fg' : 'text-fg-dim'}
          ${options === COUNTRY_OPTIONS && index === ASEAN_COUNT ? 'border-t border-line' : ''}`}>
        <span className={country.name === known ? 'text-signal' : ''}>{country.name}</span>
        <span className="font-mono text-[10px] text-fg-faint">{country.code}</span>
      </li>)}
    </ul>}
    {unknown && !open && <p className="text-xs text-danger mt-1">Choose a country from the list.</p>}
  </div>
}
