import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Panel } from './ui'
import { ClientFields, clientSections } from './ClientFields'
import { ChosenDocumentPreview, DOCUMENT_TYPES, DocumentFileField } from './DocumentFileField'
import { clearCreation, pendingCreation, prepareCreation } from './api/client-creation.js'
import * as clientApi from './api/clients.js'

function readPending(agentId: string) {
  try { return pendingCreation(agentId) } catch { return { key: '', fingerprint: '' } }
}

export function NewClientForm({ agent, api = clientApi, onCreated, onCancel, onChangeMethod, initialValues }: {
  agent: { id: string; name: string }; api?: typeof clientApi
  onCreated: (clientId: string) => void; onCancel: () => void
  // Back to the + New Client method choice (manual entry or AI-assisted).
  onChangeMethod?: () => void
  // What was already typed, when coming from a stuck onboarding job.
  initialValues?: Record<string, string>
}) {
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(clientSections.flatMap(section => section.fields.map(([key]) => [key, '']))),
    identityType: 'NRIC', phoneNumber: '+65', country: 'Singapore', city: 'Singapore', state: 'Singapore',
    ...initialValues
  }))
  const [file, setFile] = useState<File | null>(null)
  // Optional back of the NRIC, previewed so the agent can check the address. It is never sent.
  const [backFile, setBackFile] = useState<File | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [details, setDetails] = useState<{ field: string; issue: string }[]>([])
  const [pending, setPending] = useState(() => readPending(agent.id))
  const [clearConfirmed, setClearConfirmed] = useState(false)
  const active = useRef(false)
  const sending = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  // A new file replaces a wrong or rejected one: its earlier rejection no longer applies.
  function chooseFile(selected: File) {
    setFile(selected); setReviewed(false)
    if (details.some(detail => detail.field === 'document')) setError('')
    setDetails(previous => previous.filter(detail => detail.field !== 'document'))
  }

  // The agent confirms the details against what is shown, so a different back needs a new review.
  function chooseBackFile(selected: File | null) {
    setBackFile(selected); setReviewed(false)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current) return
    if (!file || !DOCUMENT_TYPES.includes(file.type) || file.size === 0 || file.size > 5 * 1024 * 1024) {
      setError('Select a JPEG, PNG or PDF of 5 MB or smaller.'); return
    }
    sending.current = true
    setBusy(true); setError(''); setDetails([])
    let key: string | undefined
    try {
      const input = { ...Object.fromEntries(Object.entries(values).map(([field, value]) => [field, value.trim()])), reviewed }
      key = await prepareCreation(agent.id, input, file)
      // Do not send if the user left while file hashing was in progress.
      if (!active.current) return
      setPending(pendingCreation(agent.id))
      const result = await api.createClient(input, file, key)
      clearCreation(agent.id, key)
      if (active.current) onCreated(result.clientId)
    } catch (caught) {
      const failure = caught as { status?: number; code?: string; message?: string; details?: { field: string; issue: string }[] }
      // These responses definitively rejected this attempt before a commit.
      if (key && (failure.status === 400 || failure.code === 'DUPLICATE')) clearCreation(agent.id, key)
      if (active.current) {
        setPending(readPending(agent.id))
        setDetails(failure.details || [])
        const fileRejected = (failure.details || []).some(detail => detail.field === 'document')
        setError(fileRejected ? `${failure.message || 'The identity document was rejected.'} Choose a different file under Identity document, then create the client again.`
          : failure.status === 401 ? 'Sign in again, then retry with the same details and attachment.'
          : failure.status === 403 ? 'Only an active Agent can create clients.'
          : failure.status === 404 ? 'This client is no longer available to you. Check with your administrator.'
          : failure.message || 'Creation could not be confirmed. Retry with the same details and attachment.')
      }
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  const isNric = values.identityType === 'NRIC'

  return <Panel title="New client · Manual entry" right={<Button size="sm" disabled={busy} onClick={onCancel}>Back to clients</Button>}>
    <form onSubmit={submit} className="p-4 sm:p-6 space-y-6">
      {onChangeMethod && <button type="button" disabled={busy} onClick={onChangeMethod} className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim hover:text-fg cursor-pointer">← Change method</button>}
      <p className="text-sm text-fg-dim">Assigned Agent: <span className="text-fg">{agent.name}</span>. Enter the client’s details. Upload an identity document and review it against the client’s details. Fields marked * are required.</p>
      {pending && <div className="border border-amber/40 p-3 text-sm space-y-2" role="status">
        <p>A submission is saved for retry. Use the same details and attachment if the result was uncertain. Closing this tab loses its retry reference.</p>
        <label className="flex gap-2 items-start"><Checkbox checked={clearConfirmed} disabled={busy} onChange={event => setClearConfirmed(event.target.checked)} />I checked the client list and confirmed that it is safe to start a different submission.</label>
        <Button type="button" size="sm" disabled={busy || !clearConfirmed || !pending.key} onClick={() => {
          if (pending.key) clearCreation(agent.id, pending.key)
          setPending(null); setClearConfirmed(false); setError('')
        }}>Clear saved submission</Button>
      </div>}
      <fieldset disabled={busy} className="space-y-6">
        <ClientFields values={values} details={details}
          onChange={(key, value) => { setValues(previous => ({ ...previous, [key]: value })); setReviewed(false) }}
          sectionExtra={title => title === 'Identity document' && <div className={`sm:col-span-2 grid gap-4 ${isNric ? 'sm:grid-cols-2' : ''}`}>
            <div className="space-y-4">
              <DocumentFileField file={file} label={isNric ? 'Front of NRIC *' : 'Document file *'} issue={details.find(detail => detail.field === 'document')?.issue}
                onFile={chooseFile} />
              {file && <ChosenDocumentPreview file={file} title={isNric ? 'Front of NRIC' : 'Passport'} />}
            </div>
            {isNric && <div className="space-y-4">
              <DocumentFileField file={backFile} label="Back of NRIC (optional)" onFile={chooseBackFile} />
              {backFile && <ChosenDocumentPreview file={backFile} title="Back of NRIC" />}
              <p className="text-xs text-fg-dim">Shown here to check the address. It isn’t saved with the client.{backFile && <> <button type="button" className="text-signal hover:underline cursor-pointer" onClick={() => chooseBackFile(null)}>Remove</button></>}</p>
            </div>}
          </div>} />
        <label className="flex gap-3 items-start text-sm"><Checkbox required checked={reviewed} onChange={event => setReviewed(event.target.checked)} />I have reviewed the client details against the identity document and confirm they are correct. This will mark the client as Verified.</label>
      </fieldset>
      {error && <div role="alert" className="text-sm text-danger border border-danger/40 p-3">{error}</div>}
      <div className="flex justify-end gap-3">
        <Button type="button" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy || !reviewed}>{busy ? 'Creating…' : pending ? 'Retry submission' : 'Create client'}</Button>
      </div>
    </form>
  </Panel>
}
