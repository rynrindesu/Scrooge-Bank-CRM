import React from 'react'
import { createPortal } from 'react-dom'
import { DateInput } from './DateInput'

/* Terminal-grade UI primitives — dense, hairline-bordered, mono-labelled */

export function Panel({ title, right, children, className = '' }: { title?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`bg-panel border border-line ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-3 px-4 h-10 border-b border-line">
          <h2 className="font-mono text-[11px] tracking-[0.18em] uppercase text-fg-dim">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  )
}

export function Button({
  children,
  variant = 'default',
  size = 'md',
  className = '',
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost'; size?: 'sm' | 'md' }) {
  const base = 'inline-flex items-center justify-center gap-1.5 font-mono uppercase tracking-[0.1em] border transition-colors disabled:opacity-40 disabled:pointer-events-none cursor-pointer'
  const sizes = { sm: 'text-[10px] h-7 px-2.5', md: 'text-[11px] h-9 px-4' }
  const variants = {
    default: 'bg-panel-2 border-line text-fg hover:border-fg-dim hover:bg-line-soft',
    primary: 'bg-signal border-signal text-[#04140d] hover:bg-[#4ff0b6] font-semibold',
    danger: 'bg-transparent border-danger/50 text-danger hover:bg-danger-dim',
    ghost: 'bg-transparent border-transparent text-fg-dim hover:text-fg hover:border-line',
  }
  return (
    <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...rest}>
      {children}
    </button>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <FieldHeading label={label} hint={hint} />
      {children}
    </label>
  )
}

export function FieldHeading({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between mb-1.5">
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim">{label}</span>
      {hint && <span className="font-mono text-[10px] text-fg-faint">{hint}</span>}
    </div>
  )
}

const inputCls = 'w-full bg-ink border border-line px-3 h-9 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal transition-colors'

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  if (props.type === 'date') return <DateInput {...props} className={`${inputCls} ${props.className ?? ''}`} />
  return <input {...props} className={`${inputCls} ${props.className ?? ''}`} />
}

export function Checkbox(props: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <input type="checkbox" {...props} className={`h-4 w-4 shrink-0 accent-signal ${props.className ?? ''}`} />
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={`${inputCls} select-control appearance-none ${props.className ?? ''}`}>
      {props.children}
    </select>
  )
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`w-full bg-ink border border-line px-3 py-2 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal transition-colors resize-y ${props.className ?? ''}`} />
}

type Tone = 'signal' | 'amber' | 'danger' | 'neutral' | 'cyan' | 'violet'
const toneMap: Record<Tone, string> = {
  signal: 'text-signal border-signal/40 bg-signal-dim/50',
  amber: 'text-amber border-amber/40 bg-amber-dim/50',
  danger: 'text-danger border-danger/40 bg-danger-dim/50',
  neutral: 'text-fg-dim border-line bg-panel-2',
  cyan: 'text-cyan border-cyan/40 bg-cyan/10',
  violet: 'text-violet border-violet/40 bg-violet/10',
}

export function Badge({ children, tone = 'neutral', dot, title }: { children: React.ReactNode; tone?: Tone; dot?: boolean; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] px-2 py-0.5 border ${toneMap[tone]}`}>
      {dot && <span className="w-1.5 h-1.5 rounded-full bg-current" />}
      {children}
    </span>
  )
}

export function Modal({ title, onClose, children, wide, expanded, viewport, centered, hideClose }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; expanded?: boolean; viewport?: boolean; centered?: boolean; hideClose?: boolean }) {
  return createPortal(
    <div className={`fixed inset-0 z-[65] flex justify-center bg-black/70 backdrop-blur-sm overflow-y-auto ${centered ? 'items-center' : 'items-start'} ${expanded ? 'p-0' : 'p-4 sm:p-10'}`} onMouseDown={onClose}>
      <div className={`enter w-full ${expanded ? 'max-w-none' : wide ? 'max-w-3xl' : 'max-w-lg'} bg-panel border border-line shadow-2xl ${viewport ? expanded ? 'h-dvh max-h-dvh flex flex-col overflow-hidden' : 'max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <header className="flex items-center justify-between px-5 h-12 border-b border-line shrink-0">
          <h3 className="font-mono text-[12px] tracking-[0.16em] uppercase text-fg">{title}</h3>
          {!hideClose && (
            <button onClick={onClose} className="text-fg-faint hover:text-fg font-mono text-sm cursor-pointer">
              [ESC]
            </button>
          )}
        </header>
        <div className={`p-5 ${viewport ? 'min-h-0 overflow-y-auto' : ''}`}>{children}</div>
      </div>
    </div>,
    document.body,
  )
}

export function Drawer({
  title,
  onClose,
  subheader,
  footer,
  children,
}: {
  title: string
  onClose: () => void
  subheader?: React.ReactNode
  footer: React.ReactNode
  children: React.ReactNode
}) {
  React.useEffect(() => {
    document.documentElement.classList.add('drawer-open')
    return () => document.documentElement.classList.remove('drawer-open')
  }, [])

  return createPortal(
    <div className="fixed top-14 left-0 right-0 bottom-0 z-50 bg-black/70 backdrop-blur-sm md:left-60" onMouseDown={onClose}>
      <aside className="enter absolute inset-0 flex flex-col overflow-hidden bg-panel border-l border-line shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <header className="flex items-center justify-between px-5 h-12 border-b border-line shrink-0">
          <h3 className="font-mono text-[12px] tracking-[0.16em] uppercase text-fg">{title}</h3>
          <button onClick={onClose} className="text-fg-faint hover:text-fg font-mono text-sm cursor-pointer">
            [ESC]
          </button>
        </header>
        {subheader && <div className="shrink-0 border-b border-line px-5 py-3">{subheader}</div>}
        <div className="h-0 min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-24">{children}</div>
        <footer className="shrink-0 border-t border-line bg-panel px-5 py-3">{footer}</footer>
      </aside>
    </div>,
    document.body,
  )
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  destructive = false,
  plain = false,
  onConfirm,
  onClose,
}: {
  title: string
  message: React.ReactNode
  confirmLabel?: string
  destructive?: boolean
  plain?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal title={title} onClose={onClose} centered>
      <div className="space-y-5">
        <div className={plain ? '' : `border px-4 py-3 text-[13px] leading-relaxed ${destructive ? 'border-danger/40 bg-danger-dim/40 text-fg' : 'border-line bg-panel-2 text-fg-dim'}`}>{message}</div>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={destructive ? 'danger' : 'primary'} onClick={onConfirm}>{confirmLabel}</Button>
        </div>
      </div>
    </Modal>
  )
}

/* Transient success message; auto-dismisses after a few seconds */
export function Toast({ message, onClose, duration = 4000 }: { message: string; onClose: () => void; duration?: number }) {
  const onCloseRef = React.useRef(onClose)
  onCloseRef.current = onClose
  React.useEffect(() => {
    const timer = setTimeout(() => onCloseRef.current(), duration)
    return () => clearTimeout(timer)
  }, [message, duration])
  return createPortal(
    <div role="status" className="enter fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-[70] flex items-center gap-3 border border-signal/40 bg-panel px-4 py-3 shadow-2xl">
      <span className="w-1.5 h-1.5 bg-signal" />
      <span className="font-mono text-[11px] text-signal">{message}</span>
      <button onClick={onClose} className="ml-2 font-mono text-[11px] text-fg-faint hover:text-fg cursor-pointer" aria-label="Dismiss">✕</button>
    </div>,
    document.body,
  )
}

const textTone: Record<Tone, string> = {
  signal: 'text-signal', amber: 'text-amber', danger: 'text-danger', neutral: 'text-fg-dim', cyan: 'text-cyan', violet: 'text-violet',
}

/* Client workspace card: the whole card opens its full view. Without onClick it is a static placeholder. */
export function DashCard({ title, count, tone = 'neutral', onClick, children }: { title: string; count?: React.ReactNode; tone?: Tone; onClick?: () => void; children: React.ReactNode }) {
  const header = (
    <header className="flex items-center justify-between gap-3 px-4 h-10 border-b border-line">
      <h2 className="font-mono text-[11px] tracking-[0.18em] uppercase text-fg-dim">{title}</h2>
      <div className="flex items-center gap-2">
        {count !== undefined && <span className={`font-mono text-[11px] tnum ${textTone[tone]}`}>{count}</span>}
        {onClick && <span className="font-mono text-[11px] text-fg-faint group-hover:text-signal transition-colors">↗</span>}
      </div>
    </header>
  )
  const body = <div className="p-4 flex-1">{children}</div>
  return onClick
    ? <button onClick={onClick} className="group text-left bg-panel border border-line hover:border-fg-dim transition-colors flex flex-col cursor-pointer">{header}{body}</button>
    : <section aria-label={title} className="text-left bg-panel border border-line flex flex-col">{header}{body}</section>
}

export function Empty({ label }: { label: string }) {
  return <div className="px-4 py-10 text-center font-mono text-[11px] uppercase tracking-[0.14em] text-fg-faint">{label}</div>
}

export function KeyVal({ k, v, mono = true }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-1 py-2.5 border-b border-line-soft last:border-0">
      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{k}</span>
      <span className={`text-[13px] text-fg ${mono ? 'font-mono' : ''}`}>{v}</span>
    </div>
  )
}
