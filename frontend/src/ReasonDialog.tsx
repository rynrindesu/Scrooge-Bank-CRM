import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Field, Modal, Textarea } from './ui'
import { REASON_MAX, reasonFailure, reasonReady } from './client-actions.js'

// A confirmation that needs a written reason (client deactivation and reactivation, account closure).
// It stays open on failure so the user can read the message and retry.
// `children` adds fields above the reason; `ready` can hold the confirm button until they are filled in.
export function ReasonDialog({ title, explanation, confirmLabel, unavailableMessage, notFoundMessage, forbiddenMessage, tone = 'danger', ready = true, children, onConfirm, onDone, onClose }: {
  title: string; explanation: ReactNode; confirmLabel: string; unavailableMessage?: string; notFoundMessage?: string; forbiddenMessage?: string
  tone?: 'danger' | 'primary'; ready?: boolean; children?: (busy: boolean) => ReactNode
  onConfirm: (reason: string) => Promise<unknown>; onDone: () => void; onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(false)
  const sending = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const canSubmit = ready && reasonReady(reason)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current || !canSubmit) return
    sending.current = true; setBusy(true); setError('')
    try {
      await onConfirm(reason.trim())
      if (active.current) onDone()
    } catch (caught) {
      if (active.current) setError(reasonFailure(caught, { unavailable: unavailableMessage, notFound: notFoundMessage, forbidden: forbiddenMessage }))
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  const box = tone === 'danger' ? 'border-danger/40 bg-danger-dim/40' : 'border-line bg-panel-2'
  return <Modal title={title} onClose={busy ? () => {} : onClose} centered hideClose={busy}>
    <form onSubmit={submit} className="space-y-4">
      <div className={`border ${box} px-4 py-3 text-[13px] leading-relaxed text-fg`}>{explanation}</div>
      {children?.(busy)}
      <Field label="Reason *" hint={`${reason.length}/${REASON_MAX} characters`}>
        <Textarea name="reason" rows={4} maxLength={REASON_MAX} value={reason} disabled={busy} required autoFocus
          onChange={event => setReason(event.target.value)} />
      </Field>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" variant={tone} disabled={busy || !canSubmit}>{busy ? 'Saving…' : confirmLabel}</Button>
      </div>
    </form>
  </Modal>
}
