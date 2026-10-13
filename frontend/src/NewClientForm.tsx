import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Field, Input, Panel, Select } from './ui'
import { clearCreation, pendingCreation, prepareCreation } from './api/client-creation.js'
import * as clientApi from './api/clients.js'

const options: Record<string, string[]> = {
  identityType: ['NRIC', 'Passport'],
  gender: ['Male', 'Female', 'Non-binary', 'Prefer not to say'],
  employmentStatus: ['Employed', 'Self-Employed', 'Unemployed', 'Retired', 'Student'],
  sourceOfIncome: ['Salary', 'Business Income', 'Investments', 'Pension', 'Family Support'],
  annualIncomeBracket: ['Below SGD 30,000', 'SGD 30,000–49,999', 'SGD 50,000–74,999', 'SGD 75,000–99,999', 'SGD 100,000–149,999', 'SGD 150,000 and above']
}
type FieldSpec = [string, string, number, boolean?, string?]
function readPending(agentId: string) {
  try { return pendingCreation(agentId) } catch { return { key: '', fingerprint: '' } }
}
const sections: { title: string; fields: FieldSpec[] }[] = [
  { title: 'Personal information', fields: [
    ['fullName', 'Full name', 200], ['firstName', 'First name', 50, true], ['lastName', 'Last name', 50, true],
    ['dateOfBirth', 'Date of birth', 10, false, 'date'], ['gender', 'Gender', 30],
    ['countryOfBirth', 'Country of birth', 100, true], ['nationality', 'Nationality', 50, true]
  ] },
  { title: 'Contact and address', fields: [
    ['email', 'Email', 254, false, 'email'], ['phoneNumber', 'Phone number', 30, false, 'tel'],
    ['address', 'Address', 100], ['city', 'City', 50], ['state', 'State', 50],
    ['country', 'Country', 50], ['postalCode', 'Postal code', 10]
  ] },
  { title: 'Employment and income', fields: [
    ['employmentStatus', 'Employment status', 30], ['occupation', 'Occupation', 50, true],
    ['employerName', 'Employer name', 100, true], ['sourceOfIncome', 'Source of income', 30],
    ['annualIncomeBracket', 'Annual income bracket', 50]
  ] },
  { title: 'Identity document', fields: [
    ['identityType', 'Document type', 20], ['identityNumber', 'Identity number', 32],
    ['expiryDate', 'Expiry date', 10, true, 'date']
  ] }
]

export function NewClientForm({ agent, api = clientApi, onCreated, onCancel }: {
  agent: { id: string; name: string }; api?: typeof clientApi
  onCreated: (clientId: string) => void; onCancel: () => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(sections.flatMap(section => section.fields.map(([key]) => [key, '']))),
    identityType: 'NRIC', country: 'Singapore', city: 'Singapore', state: 'Singapore'
  }))
  const [file, setFile] = useState<File | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [details, setDetails] = useState<{ field: string; issue: string }[]>([])
  const [pending, setPending] = useState(() => readPending(agent.id))
  const [clearConfirmed, setClearConfirmed] = useState(false)
  const active = useRef(false)
  const sending = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const employed = ['Employed', 'Self-Employed'].includes(values.employmentStatus)

  function required(key: string, optional = false) {
    if (key === 'nationality') return values.identityType === 'Passport'
    if (key === 'expiryDate') return Boolean(file) && values.identityType === 'Passport'
    if (key === 'occupation' || key === 'employerName') return employed
    return !optional
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current) return
    if (file && (file.size === 0 || file.size > 5 * 1024 * 1024)) {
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
        setError(failure.status === 401 ? 'Sign in again, then retry with the same details and attachment, if any.'
          : failure.status === 403 ? 'Only an active Agent can create clients.'
          : failure.status === 404 ? 'This client is no longer available to you. Check with your administrator.'
          : failure.message || 'Creation could not be confirmed. Retry with the same details and attachment, if any.')
      }
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  return <Panel title="New client · Manual entry" right={<Button size="sm" disabled={busy} onClick={onCancel}>Back to clients</Button>}>
    <form onSubmit={submit} className="p-4 sm:p-6 space-y-6">
      <p className="text-sm text-fg-dim">Assigned Agent: <span className="text-fg">{agent.name}</span>. Enter the client’s details. An identity document is optional; clients without one are saved as Pending. Fields marked * are required.</p>
      {pending && <div className="border border-amber/40 p-3 text-sm space-y-2" role="status">
        <p>A submission is saved for retry. Use the same details and attachment, if any if the result was uncertain. Closing this tab loses its retry reference.</p>
        <label className="flex gap-2 items-start"><Checkbox checked={clearConfirmed} disabled={busy} onChange={event => setClearConfirmed(event.target.checked)} />I checked the client list and confirmed that it is safe to start a different submission.</label>
        <Button type="button" size="sm" disabled={busy || !clearConfirmed || !pending.key} onClick={() => {
          if (pending.key) clearCreation(agent.id, pending.key)
          setPending(null); setClearConfirmed(false); setError('')
        }}>Clear saved submission</Button>
      </div>}
      <fieldset disabled={busy} className="space-y-6">
        {sections.map(section => <section key={section.title} className="border border-line">
          <h2 className="font-mono text-xs uppercase tracking-wider bg-panel-2 border-b border-line px-4 py-3">{section.title}</h2>
          <div className="grid sm:grid-cols-2 gap-4 p-4">
            {section.fields.filter(([key]) => key !== 'expiryDate' || file).map(([key, label, max, optional, type]) => <div key={key}>
              <Field label={`${label}${required(key, optional) ? ' *' : ''}`} hint={key === 'phoneNumber' ? 'Include +country code' : key === 'dateOfBirth' ? 'Age 18–100' : undefined}>
                {options[key] ? <Select name={key} value={values[key]} required={required(key, optional)} onChange={event => { setValues(previous => ({ ...previous, [key]: event.target.value })); setReviewed(false) }}>
                  <option value="">Select…</option>{options[key].map(value => <option key={value}>{value}</option>)}
                </Select> : <Input name={key} type={type || 'text'} value={values[key]} maxLength={max} required={required(key, optional)} aria-invalid={details.some(detail => detail.field === key)}
                  onChange={event => { setValues(previous => ({ ...previous, [key]: event.target.value })); setReviewed(false) }} />}
              </Field>
              {details.filter(detail => detail.field === key).map(detail => <p key={detail.issue} className="text-xs text-danger mt-1">{detail.issue}</p>)}
            </div>)}
            {section.title === 'Identity document' && <div className="sm:col-span-2 space-y-2">
              <Field label="Document file (optional)" hint="JPEG, PNG or PDF · up to 5 MB">
                <Input type="file" name="document" accept="image/jpeg,image/png,application/pdf" onChange={event => {
                  const selected = event.target.files?.[0] || null
                  setFile(selected)
                  if (!selected) setValues(previous => ({ ...previous, expiryDate: '' }))
                  setReviewed(false)
                }} />
              </Field>
              {file && <p className="text-xs text-fg-dim">Selected: {file.name}</p>}
              {details.filter(detail => detail.field === 'document').map(detail => <p key={detail.issue} className="text-xs text-danger">{detail.issue}</p>)}
            </div>}
          </div>
        </section>)}
        <label className="flex gap-3 items-start text-sm"><Checkbox required checked={reviewed} onChange={event => setReviewed(event.target.checked)} />{file ? 'I have reviewed the client details against the identity document and confirm they are correct. This will mark the client as Verified.' : 'I have reviewed the client details and confirm they are correct. This will save the client as Pending until verification.'}</label>
      </fieldset>
      {error && <div role="alert" className="text-sm text-danger border border-danger/40 p-3">{error}</div>}
      <div className="flex justify-end gap-3">
        <Button type="button" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy || !reviewed}>{busy ? 'Creating…' : pending ? 'Retry submission' : 'Create client'}</Button>
      </div>
    </form>
  </Panel>
}
