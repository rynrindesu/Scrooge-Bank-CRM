import { useEffect, useRef, useState } from 'react'
import { Badge, Button, DashCard, Empty, Field, Input, KeyVal, Modal, Select } from './ui'
import * as clientApi from './api/clients.js'
import { clearAccountCreation, loadAccountCreation, prepareAccountCreation } from './api/account-creation.js'
import { balanceAsOfLabel, formatMoney, formatSgDate } from './money.js'
import { canCloseAccount } from './client-actions.js'
import { ReasonDialog } from './ReasonDialog'
import { ClientTransactions } from './ClientTransactions'

type Account = {
  accountId: string; type: string; currency: string; branchId: string; status: string; openedAt: string
  initialDeposit: string; closureReason: string | null; balance: string | null; balanceAsOf: string | null
}
type InputValues = { type: string; currency: string; branchId: string; initialDeposit: string }
type Draft = { key: string; input: InputValues }
// Which window is open: the accounts table, the open-account form, one account, or its closure.
type View = null | { kind: 'list' } | { kind: 'open' } | { kind: 'details' | 'close'; account: Account } | { kind: 'transactions'; account: Account }
const initialInput = { type: 'Savings', currency: 'SGD', branchId: '', initialDeposit: '0.00' }

const accountTone = (status: string) => status === 'Active' ? 'signal' : status === 'Closed' ? 'danger' : 'neutral'
// Account IDs are UUIDs; tables show the first block and the details window shows all of it.
const shortId = (id: string) => id.slice(0, 8).toUpperCase()

function Balance({ account }: { account: Account }) {
  return account.balance === null
    ? <span className="font-sans text-[12px] text-fg-faint">Balance unavailable</span>
    : <>{formatMoney(account.balance, account.currency)}</>
}

// The Accounts card on the client profile. Agents can open and close accounts on
// their own clients; Admins see any client's accounts read-only. Every balance is in
// its own currency, so balances are never totalled.
export function ClientAccounts({ client, agent, api = clientApi }: {
  client: { clientId: string; status: string; verificationStatus: string }
  agent: { id: string; role: string }; api?: typeof clientApi
}) {
  const agentId = agent.id
  const isAgent = agent.role === 'agent'
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [listError, setListError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [view, setView] = useState<View>(null)
  const [input, setInput] = useState<InputValues>(initialInput)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [storageError, setStorageError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const sending = useRef(false)
  const eligible = client.status === 'Active' && client.verificationStatus === 'Verified'
  const asOf = accounts ? balanceAsOfLabel(accounts) : null

  useEffect(() => {
    active.current = true
    if (!isAgent) return () => { active.current = false }
    try {
      const saved = loadAccountCreation(agentId, client.clientId)
      setDraft(saved)
      if (saved) setInput(saved.input)
    } catch (error) { setStorageError((error as Error).message) }
    return () => { active.current = false }
  }, [agentId, client.clientId, isAgent])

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
      setDraft(null); setInput(initialInput)
      setNotice(`Account ${shortId(result.accountId)} opened successfully.`)
      setView({ kind: 'list' })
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

  function openList() { setNotice(''); setView({ kind: 'list' }) }
  function openForm() { setError(''); setNotice(''); setView({ kind: 'open' }) }

  return <>
    <DashCard title="Accounts" count={accounts ? accounts.length : undefined} tone="cyan" onClick={openList}>
      {listError ? <div className="font-mono text-[11px] text-danger">{listError}</div>
        : !accounts ? <div role="status" className="font-mono text-[11px] text-fg-faint">Loading accounts…</div>
        : accounts.length === 0 ? <div className="font-mono text-[11px] text-fg-faint">{draft ? 'An account submission is saved for retry' : 'No accounts opened'}</div>
        : <div className="space-y-2">
          {accounts.slice(0, 2).map(account => <div key={account.accountId} className="flex items-center justify-between gap-3 font-mono text-[11px]">
            <span className="text-fg-dim truncate" title={account.accountId}>{shortId(account.accountId)} · {account.type}</span>
            <span className="flex items-center gap-2 shrink-0"><span className="tnum text-fg"><Balance account={account} /></span><Badge tone={accountTone(account.status)}>{account.status}</Badge></span>
          </div>)}
          {accounts.length > 2 && <div className="font-mono text-[10px] text-fg-faint">+{accounts.length - 2} more</div>}
          {asOf && <div className="font-mono text-[10px] text-fg-faint">{asOf}</div>}
          {draft && <div className="font-mono text-[10px] text-amber">An account submission is saved for retry</div>}
        </div>}
    </DashCard>

    {view?.kind === 'list' && <Modal title={`Accounts · ${shortId(client.clientId)}`} onClose={() => setView(null)} wide centered viewport>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="font-mono text-[11px] text-fg-faint">{asOf ?? ''}</span>
          {isAgent && <Button size="sm" variant="primary" disabled={(!eligible && !draft) || !!storageError} onClick={openForm}>{draft ? 'Retry saved account' : '+ Account'}</Button>}
        </div>
        {isAgent && !eligible && !draft && <p className="text-sm text-fg-dim">New accounts require an active, verified client.</p>}
        {notice && <p role="status" className="text-sm text-signal">{notice}</p>}
        {storageError && <p role="alert" className="text-sm text-danger">{storageError}</p>}
        {listError ? <div role="alert" className="space-y-2"><p className="text-sm text-danger">{listError}</p><Button size="sm" onClick={() => setRevision(value => value + 1)}>Retry loading accounts</Button></div>
          : !accounts ? <p role="status" className="text-sm text-fg-dim">Loading accounts…</p>
          : accounts.length === 0 ? <Empty label="No accounts opened" />
          : <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-[13px]">
            <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
              <th className="text-left font-normal px-3 py-2">Account ID</th><th className="text-left font-normal px-3 py-2">Type</th><th className="text-left font-normal px-3 py-2">Opened</th><th className="text-right font-normal px-3 py-2">Balance</th><th className="text-left font-normal px-3 py-2 pl-5">Status</th><th className="text-right font-normal px-3 py-2">Actions</th>
            </tr></thead>
            <tbody>{accounts.map(account => <tr key={account.accountId} className="border-b border-line-soft">
              <td className="px-3 py-2.5 font-mono text-fg" title={account.accountId}>{shortId(account.accountId)}</td>
              <td className="px-3 py-2.5 text-fg-dim">{account.type}</td>
              <td className="px-3 py-2.5 font-mono text-fg-faint">{formatSgDate(account.openedAt)}</td>
              <td className="px-3 py-2.5 text-right font-mono tnum text-fg"><Balance account={account} /></td>
              <td className="px-3 py-2.5 pl-5"><Badge tone={accountTone(account.status)}>{account.status}</Badge></td>
              <td className="px-3 py-2.5 text-right"><Button size="sm" variant="ghost" onClick={() => setView({ kind: 'details', account })}>View</Button></td>
            </tr>)}</tbody>
          </table></div>}
      </div>
    </Modal>}

    {view?.kind === 'open' && isAgent && <Modal title="Open account" onClose={() => { if (!busy) setView({ kind: 'list' }) }} centered hideClose={busy}>
      <form onSubmit={submit} className="space-y-4">
        {draft && <p role="status" className="text-sm text-fg-dim">A submission is saved for retry. Retry it to confirm the result before opening another account.</p>}
        <fieldset disabled={busy || !!draft || !eligible || !!storageError} className="grid sm:grid-cols-2 gap-4">
          <Field label="Account type *"><Select name="accountType" value={input.type} onChange={event => setInput({ ...input, type: event.target.value })} required>{['Savings', 'Checking', 'Business'].map(type => <option key={type}>{type}</option>)}</Select></Field>
          <Field label="Currency *"><Select name="currency" value={input.currency} onChange={event => setInput({ ...input, currency: event.target.value })} required>{['SGD', 'USD', 'EUR', 'GBP'].map(currency => <option key={currency}>{currency}</option>)}</Select></Field>
          <Field label="Branch ID *"><Input name="branchId" value={input.branchId} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,31}" required placeholder="BR-012" onChange={event => setInput({ ...input, branchId: event.target.value.toUpperCase() })} /></Field>
          <Field label={`Initial deposit (${input.currency}) *`} hint="0.00 or more"><Input name="initialDeposit" inputMode="decimal" value={input.initialDeposit} maxLength={20} required placeholder="0.00" onChange={event => setInput({ ...input, initialDeposit: event.target.value })} /></Field>
        </fieldset>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={() => setView({ kind: 'list' })}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !!storageError || (!eligible && !draft)}>{busy ? 'Opening…' : draft ? 'Retry account submission' : 'Confirm account opening'}</Button>
        </div>
      </form>
    </Modal>}

    {view?.kind === 'details' && (() => {
      const account = view.account
      return <Modal title={`Account Details · ${shortId(account.accountId)}`} onClose={() => setView({ kind: 'list' })} wide centered hideClose>
        <div className="space-y-4">
          <button onClick={() => setView({ kind: 'list' })} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer">← All Accounts</button>
          <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
            <div className="sm:col-span-3 min-w-0 break-all"><KeyVal k="Account ID" v={account.accountId} /></div>
            <KeyVal k="Account Type" v={account.type} mono={false} />
            <KeyVal k="Status" v={<Badge tone={accountTone(account.status)}>{account.status}</Badge>} />
            <KeyVal k="Opening Date" v={formatSgDate(account.openedAt)} />
            <KeyVal k="Initial Deposit" v={formatMoney(account.initialDeposit, account.currency)} />
            <KeyVal k="Current Balance" v={<Balance account={account} />} />
            <KeyVal k="Balance As Of" v={account.balance !== null && account.balanceAsOf ? formatSgDate(account.balanceAsOf) : '—'} />
            <KeyVal k="Currency" v={account.currency} />
            <KeyVal k="Branch ID" v={account.branchId} />
            {account.status === 'Closed' && <div className="sm:col-span-3 min-w-0 break-words whitespace-pre-line"><KeyVal k="Closure Reason" v={account.closureReason ?? '—'} mono={false} /></div>}
          </div>
          <div className="border border-line-soft p-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Balance Trend – Last 30 Days</div>
            <p className="font-mono text-[11px] text-fg-faint">Not available yet. The trend needs transaction history from the Transactions service.</p>
          </div>
          <div className="flex justify-end gap-2">
            {canCloseAccount(agent, account) && <Button variant="danger" onClick={() => setView({ kind: 'close', account })}>Close Account</Button>}
            <Button variant="primary" onClick={() => setView({ kind: 'transactions', account })}>View Transactions</Button>
          </div>
        </div>
      </Modal>
    })()}

    {view?.kind === 'transactions' && (() => {
      const account = view.account
      return <Modal title={`Transactions · ${shortId(account.accountId)}`} onClose={() => setView({ kind: 'details', account })} wide centered viewport hideClose>
        <button onClick={() => setView({ kind: 'details', account })} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer mb-4 block">← Account Details</button>
        <ClientTransactions clientId={client.clientId} initialAccountId={account.accountId} />
      </Modal>
    })()}

    {view?.kind === 'close' && <ReasonDialog title={`Close account · ${shortId(view.account.accountId)}`} confirmLabel="Close account"
      explanation={<>Account {view.account.accountId} will be closed and kept for records. It can only be closed when its balance is exactly {formatMoney('0.00', view.account.currency)} and nothing is pending.</>}
      unavailableMessage="Balance couldn't be checked right now. Try again later."
      notFoundMessage="This account is no longer available to you."
      onConfirm={reason => api.closeAccount(view.account.accountId, reason)}
      onDone={() => { setNotice(`Account ${shortId(view.account.accountId)} closed.`); setView({ kind: 'list' }); setRevision(value => value + 1) }}
      onClose={() => setView({ kind: 'details', account: view.account })} />}
  </>
}
