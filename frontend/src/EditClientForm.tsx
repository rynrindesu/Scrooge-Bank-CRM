import { useEffect, useRef, useState } from 'react'
import { Button, KeyVal, Panel } from './ui'
import { ClientFields, type FieldIssue } from './ClientFields'
import { LOCKED_FIELDS, changedFields, editFailure, editValues } from './client-edit.js'
import * as clientApi from './api/clients.js'

type EditableClient = Record<string, string | null> & {
  clientId: string; fullName: string; assignedAgentId: string; status: string; verificationStatus: string
}

export function EditClientForm({ client, api = clientApi, onSaved, onCancel }: {
  client: EditableClient; api?: typeof clientApi
  onSaved: () => void; onCancel: () => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() => editValues(client))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [details, setDetails] = useState<FieldIssue[]>([])
  const active = useRef(false)
  const sending = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const changes = changedFields(client, values)
  const hasChanges = Object.keys(changes).length > 0

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current || !hasChanges) return
    sending.current = true
    setBusy(true); setError(''); setDetails([])
    try {
      await api.updateClient(client.clientId, changes)
      if (active.current) onSaved()
    } catch (caught) {
      if (!active.current) return
      const failure = editFailure(caught)
      setError(failure.message); setDetails(failure.details)
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  return <Panel title={`Edit client · ${client.fullName}`} right={<Button size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>}>
    <form onSubmit={submit} className="p-4 sm:p-6 space-y-6">
      {error && <div role="alert" className="text-sm text-danger border border-danger/40 p-3">{error}</div>}
      <section className="border border-line grid sm:grid-cols-2 gap-x-8 px-4 py-1" aria-label="Read-only details">
        <KeyVal k="Client ID" v={client.clientId} />
        <KeyVal k="Assigned agent" v={client.assignedAgentId} />
        <KeyVal k="Status" v={client.status} mono={false} />
        <KeyVal k="Verification" v={client.verificationStatus} mono={false} />
      </section>
      <p className="text-sm text-fg-dim">Change only what needs updating. The identity document and its number cannot be changed here. Fields marked * are required.</p>
      <fieldset disabled={busy} className="space-y-6">
        <ClientFields values={values} details={details} readOnly={LOCKED_FIELDS} omit={['expiryDate']}
          onChange={(key, value) => setValues(previous => ({ ...previous, [key]: value }))} />
      </fieldset>
      <div className="flex justify-end gap-3">
        <Button type="button" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy || !hasChanges}>{busy ? 'Saving…' : 'Save changes'}</Button>
      </div>
    </form>
  </Panel>
}
