import { useEffect, useRef, useState } from 'react'
import { Badge, Button, Field, Input, Panel, Select } from './ui'
import * as clientApi from './api/clients.js'
import { clearAccountCreation, loadAccountCreation, prepareAccountCreation } from './api/account-creation.js'
import { balanceAsOfLabel, formatMoney } from './money.js'
import { canCloseAccount } from './client-actions.js'
import { ReasonDialog } from './ReasonDialog'

type Account = {
  accountId: string; type: string; currency: string; branchId: string; status: string; openedAt: string
  initialDeposit: string; closureReason: string | null; balance: string | null; balanceAsOf: string | null
}
type InputValues = { type: string; currency: string; branchId: string; initialDeposit: string }
type Draft = { key: string; input: InputValues }
const initialInput = { type: 'Savings', currency: 'SGD', branchId: '', initialDeposit: '0.00' }

// Shown to Agents only: Admins can view a client's profile but not its accounts.
export function ClientAccounts({ client, agent, api = clientApi }: {
  client: { clientId: string; status: string; verificationStatus: string }
  agent: { id: string; role: string }; api?: typeof clientApi
}) {
  const agentId = agent.id
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [listError, setListError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [showForm, setShowForm] = useState(false)
  const [input, setInput] = useState<InputValues>(initialInput)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [storageError, setStorageError] = useState('')
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState<Account | null>(null)
  const active = useRef(false)
  const sending = useRef(false)
  const eligible = client.status === 'Active' && client.verificationStatus === 'Verified'

  useEffect(() => {
    active.current = true
    try {
      const saved = loadAccountCreation(agentId, client.clientId)
      setDraft(saved)
      if (saved) { setInput(saved.input); setShowForm(true) }
    } catch (error) { setStorageError((error as Error).message) }
    return () => { active.current = false }
  }, [agentId, client.clientId])

  useEffect(() => {
    const controller = new AbortController()
    setAccounts(null); setListError('')
    api.listAccounts(client.clientId, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setAccounts(result.items)
    }).catch(error => {
      if (!controller.signal.aborted) setListError(error.status === 401 ? 'Sign in again to view accounts.' : error.status === 404 ? 'This client is no longer available to you.' : 'Unable to load accounts. Try again.')
    })
    return () => controller.abort()
  }, [api, client.clientId, revision])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current || (!eligible && !draft) || storageError) return
    sending.current = true; setBusy(true); setError(''); setNotice('')
    let attempt: Draft | undefined
    try {
      const prepared: Draft = prepareAccountCreation(agentId, client.clientId, input)
      attempt = prepared
      setDraft(prepared); setInput(prepared.input)
      const result = await api.createAccount(client.clientId, prepared.input, prepared.key)
      clearAccountCreation(agentId, client.clientId, prepared.key)
      if (!active.current) return
      setDraft(null); setInput(initialInput); setShowForm(false)
      setNotice(`Account ${result.accountId} opened successfully.`)
      setRevision(value => value + 1)
    } catch (caught) {
      if (!active.current) return
      const failure = caught as { code?: string; message?: string; status?: number }
      // Only a rejected validation attempt is safe to replace automatically.
      if (attempt && failure.code === 'VALIDATION_FAILED') {
        try { clearAccountCreation(agentId, client.clientId, attempt.key); setDraft(null) }
        catch (error) { setStorageError((error as Error).message) }
      }
      setError(failure.status === 401 ? 'Sign in again, then retry the saved submission.' : failure.message || 'Account creation could not be confirmed. Retry the saved submission.')
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  return <Panel title="Accounts" right={<Button size="sm" disabled={(!eligible && !draft) || busy || !!storageError} onClick={() => { setShowForm(true); setNotice('') }}>Open Account</Button>}>
    <div className="p-4 space-y-4">
      {!eligible && <p className="text-sm text-fg-dim">New accounts require an active, verified client.</p>}
      {notice && <p role="status" className="text-sm text-signal">{notice}</p>}
      {listError ? <div role="alert"><p>{listError}</p><Button size="sm" onClick={() => setRevision(value => value + 1)}>Retry loading accounts</Button></div>
        : !accounts ? <p role="status">Loading accounts…</p>
        : accounts.length === 0 ? <p className="text-sm text-fg-dim">No accounts have been opened for this client.</p>
        : <>
          {balanceAsOfLabel(accounts) && <p className="font-mono text-[11px] text-fg-faint">{balanceAsOfLabel(accounts)}</p>}
          {/* Each balance is in its own currency, so there is deliberately no total. */}
          <ul className="space-y-3">{accounts.map(account => <li key={account.accountId} className="border border-line p-3 text-sm space-y-1">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="font-mono break-all">{account.accountId}</p>
              {canCloseAccount(agent, account) && <Button size="sm" variant="danger" onClick={() => { setClosing(account); setNotice('') }}>Close account</Button>}
            </div>
            <p className="flex flex-wrap items-center gap-2">{account.type} · {account.currency} <Badge tone={account.status === 'Active' ? 'signal' : 'neutral'}>{account.status}</Badge></p>
            <p className="font-mono text-base text-fg">{account.balance === null ? <span className="text-sm text-fg-dim">Balance unavailable</span> : formatMoney(account.balance, account.currency)}</p>
            {account.status === 'Closed' && account.closureReason && <p className="text-xs text-fg-dim break-words whitespace-pre-line">Closure reason: {account.closureReason}</p>}
            <p className="text-fg-dim">Branch {account.branchId} · Opened {new Date(account.openedAt).toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore' })}</p>
          </li>)}</ul>
        </>}
      {storageError && <p role="alert" className="text-danger">{storageError}</p>}
      {showForm && <form onSubmit={submit} className="space-y-4 border-t border-line pt-4">
        {draft && <p role="status" className="text-sm text-fg-dim">A submission is saved for retry. Retry it to confirm the result before opening another account.</p>}
        <fieldset disabled={busy || !!draft || !eligible || !!storageError} className="grid sm:grid-cols-3 gap-4">
          <Field label="Account type *"><Select name="accountType" value={input.type} onChange={event => setInput({ ...input, type: event.target.value })} required>{['Savings', 'Checking', 'Business'].map(type => <option key={type}>{type}</option>)}</Select></Field>
          <Field label="Currency *"><Select name="currency" value={input.currency} onChange={event => setInput({ ...input, currency: event.target.value })} required>{['SGD', 'USD', 'EUR', 'GBP'].map(currency => <option key={currency}>{currency}</option>)}</Select></Field>
          <Field label="Branch ID *"><Input name="branchId" value={input.branchId} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,31}" required placeholder="BR-012" onChange={event => setInput({ ...input, branchId: event.target.value.toUpperCase() })} /></Field>
          <Field label={`Initial deposit (${input.currency}) *`} hint="0.00 or more"><Input name="initialDeposit" inputMode="decimal" value={input.initialDeposit} maxLength={20} required placeholder="0.00" onChange={event => setInput({ ...input, initialDeposit: event.target.value })} /></Field>
        </fieldset>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex justify-end gap-2"><Button type="button" disabled={busy} onClick={() => setShowForm(false)}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !!storageError || (!eligible && !draft)}>{busy ? 'Opening…' : draft ? 'Retry account submission' : 'Confirm account opening'}</Button></div>
      </form>}
    </div>
    {closing && <ReasonDialog title="Close account" confirmLabel="Close account"
      explanation={<>Account {closing.accountId} will be closed and kept for records. It can only be closed when its balance is exactly {formatMoney('0.00', closing.currency)} and nothing is pending.</>}
      unavailableMessage="Balance couldn't be checked right now. Try again later."
      notFoundMessage="This account is no longer available to you."
      onConfirm={reason => api.closeAccount(closing.accountId, reason)}
      onDone={() => { setNotice(`Account ${closing.accountId} closed.`); setClosing(null); setRevision(value => value + 1) }}
      onClose={() => setClosing(null)} />}
  </Panel>
}
