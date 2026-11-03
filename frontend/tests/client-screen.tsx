// Manual browser checks with synthetic fixtures. No login bypass in the app,
// no real tokens, no network requests, and no production entry point imports this.
import React, { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AssignedClients } from '../src/ClientsPage'
import styles from '../src/index.css?inline'

// Keep preview checks independent of external font/CDN availability.
const offlineStyles = styles.replace(/@import\s+url\([^)]*\);/g, '')

const agent = { id: '11111111-1111-4111-8111-111111111111', name: 'Example Agent', role: 'agent' }
const clients = Array.from({ length: 22 }, (_, index) => ({
  clientId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, '0')}`,
  fullName: index === 0 ? 'Single Name' : `Example Client ${String(index + 1).padStart(2, '0')}`,
  assignedAgentId: agent.id, email: `example${index + 1}@example.test`, phoneNumber: '+6512345678',
  status: index === 2 ? 'Deactivated' : 'Active', verificationStatus: index === 1 ? 'Pending' : 'Verified',
  createdAt: '2026-01-22T00:00:00Z'
}))
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function Fixture() {
  const [scenario, setScenario] = useState('normal')
  const [version, setVersion] = useState(0)
  const [calls, setCalls] = useState<string[]>([])
  const api = useMemo(() => {
    const created = new Map<string, any>()
    const completed = new Map<string, any>()
    const accounts = new Map<string, any>()
    const accountResults = new Map<string, any>()
    const edits = new Map<string, any>()
    return {
    async updateClient(clientId: string, changes: Record<string, string>) {
      setCalls(previous => [...previous, `UPDATE ${Object.keys(changes).join(',')}`])
      await delay(300)
      if (scenario === 'duplicate update') throw Object.assign(new Error('A client already uses this email address or phone number.'), { status: 409, code: 'DUPLICATE' })
      if (scenario === 'validation error') throw Object.assign(new Error('Check the highlighted fields.'), { status: 400, code: 'VALIDATION_FAILED', details: [{ field: 'email', issue: 'Enter a valid email address.' }] })
      edits.set(clientId, { ...edits.get(clientId), ...changes })
      return { clientId, ...changes }
    },
    async deactivateClient(clientId: string, reason: string) {
      setCalls(previous => [...previous, 'DEACTIVATE'])
      await delay(300)
      if (scenario === 'already deactivated') throw Object.assign(new Error('This client is already deactivated.'), { status: 409, code: 'INVALID_STATE' })
      edits.set(clientId, { ...edits.get(clientId), status: 'Deactivated', deactivationReason: reason })
      return { clientId, status: 'Deactivated', deactivationReason: reason }
    },
    async createClient(input: Record<string, any>, _file: File | null, key: string) {
      if (!_file) throw Object.assign(new Error('Select an identity document.'), { status: 400 })
      setCalls(previous => [...previous, `CREATE key=${key}`])
      await delay(300)
      if (scenario === 'creation error') throw Object.assign(new Error('Upload unavailable. Retry the same submission.'), { status: 503 })
      if (scenario === 'validation error') throw Object.assign(new Error('Check the highlighted fields.'), { status: 400, details: [{ field: 'email', issue: 'Enter a valid email address.' }] })
      if (completed.has(key)) return completed.get(key)
      const clientId = crypto.randomUUID()
      const result = { clientId, documentId: crypto.randomUUID(), verificationStatus: 'Verified' }
      created.set(clientId, { ...input, clientId, assignedAgentId: agent.id, status: 'Active', verificationStatus: result.verificationStatus, createdAt: new Date().toISOString() })
      completed.set(key, result)
      if (scenario === 'lost create response') throw new Error('Response lost. Retry the same submission.')
      return result
    },
    async listAccounts(clientId: string) {
      const items = [...accounts.values()].filter(account => account.clientId === clientId)
      // Synthetic balances: deposit only. 'balance down' simulates transaction-service unavailable.
      const down = scenario === 'balance down'
      return { items: items.map(account => ({ ...account, balance: down ? null : account.initialDeposit,
        balanceAsOf: down ? null : '2026-10-16T15:59:59Z' })) }
    },
    async closeAccount(accountId: string, reason: string) {
      setCalls(previous => [...previous, 'CLOSE'])
      await delay(300)
      const account = accounts.get(accountId)
      if (scenario === 'balance down') throw Object.assign(new Error('Service unavailable'), { status: 503, code: 'DEPENDENCY_UNAVAILABLE' })
      if (account.initialDeposit !== '0.00') throw Object.assign(new Error('The account balance must be zero before it can be closed.'), { status: 409, code: 'INVALID_STATE' })
      const closed = { ...account, status: 'Closed', closureReason: reason }
      accounts.set(accountId, closed)
      return { ...closed, balance: '0.00', balanceAsOf: '2026-10-16T15:59:59Z' }
    },
    async createAccount(clientId: string, input: Record<string, string>, key: string) {
      setCalls(previous => [...previous, `ACCOUNT key=${key}`])
      await delay(300)
      const client = created.get(clientId) || clients.find(client => client.clientId === clientId)
      if (client?.status !== 'Active' || client?.verificationStatus !== 'Verified') throw Object.assign(new Error('Verify the client before opening an account.'), { status: 409, code: 'INVALID_STATE' })
      if (accountResults.has(key)) return accountResults.get(key)
      if (scenario === 'account error') throw new Error('Account creation could not be confirmed. Retry the same submission.')
      const account = { ...input, clientId, accountId: crypto.randomUUID(), status: 'Active', openedAt: new Date().toISOString(), closureReason: null }
      accounts.set(account.accountId, account); accountResults.set(key, account)
      if (scenario === 'lost account response') throw new Error('Response lost. Retry the same submission.')
      return account
    },
    async listClients({ page = 1, pageSize = 20 } = {}) {
      setCalls(previous => [...previous, `LIST page=${page}`])
      await delay(scenario === 'slow' ? 1800 : 120)
      if (scenario === 'list error') throw new Error('fixture failure')
      if (scenario === 'expired') throw Object.assign(new Error('expired'), { status: 401 })
      if (scenario === 'empty') return { items: [], page, pageSize, totalItems: 0 }
      const all = [...created.values(), ...clients].map(client => ({ ...client, ...edits.get(client.clientId) })).filter(client => client.status === 'Active')
      const offset = (page - 1) * pageSize
      return { items: all.slice(offset, offset + pageSize), page, pageSize, totalItems: all.length }
    },
    async listAdminClients({ page = 1, pageSize = 20, status = '' } = {}) {
      setCalls(previous => [...previous, `ADMIN LIST page=${page}${status ? ` status=${status}` : ''}`])
      await delay(120)
      // Every agent's clients, Deactivated included; a second agent owns every third client.
      const all = [...created.values(), ...clients].map((client, index) => ({ ...client, ...edits.get(client.clientId),
        assignedAgentId: index % 3 ? client.assignedAgentId : '22222222-2222-4222-8222-222222222222' }))
        .filter(client => !status || client.status === status)
      const offset = (page - 1) * pageSize
      return { items: all.slice(offset, offset + pageSize), page, pageSize, totalItems: all.length }
    },
    async getClient(clientId: string) {
      setCalls(previous => [...previous, `PROFILE ${clientId}`])
      // Intentionally ignores AbortSignal to exercise the component's late-response guard.
      await delay(scenario === 'slow' ? 1800 : 120)
      if (scenario === 'profile error') throw new Error('fixture audit failure')
      if (scenario === 'reassigned') throw Object.assign(new Error('not found'), { status: 404 })
      if (created.has(clientId)) return { ...created.get(clientId), ...edits.get(clientId) }
      return { ...clients.find(client => client.clientId === clientId), firstName: null, lastName: null,
        dateOfBirth: '1990-01-02', gender: 'Prefer not to say', countryOfBirth: null, nationality: null,
        address: '123 Example Road', city: 'Singapore', state: 'Singapore', country: 'Singapore', postalCode: '123456',
        employmentStatus: 'Student', occupation: null, employerName: null, sourceOfIncome: 'Family Support',
        annualIncomeBracket: 'Below SGD 30,000', identityType: 'NRIC', identityNumber: 'TEST-ONLY', ...edits.get(clientId) }
    }
  } }, [scenario])

  // The Transactions card's top 5 come from the snapshot. 'snapshot down' fails the request, 'transactions down' answers 200
  // with recentTransactions null, 'no transactions' answers with an empty list. Anything else returns five synthetic rows.
  const snapshotApi = useMemo(() => async (clientId: string) => {
    setCalls(previous => [...previous, `SNAPSHOT ${clientId}`])
    await delay(scenario === 'slow' ? 1800 : 120)
    if (scenario === 'snapshot down') throw Object.assign(new Error('fixture snapshot failure'), { status: 503 })
    if (scenario === 'transactions down') return { recentTransactions: null, unavailable: ['recentTransactions'] }
    if (scenario === 'no transactions') return { recentTransactions: { items: [], page: 1, pageSize: 5, totalItems: 0 }, unavailable: [] }
    const items = [1, 2, 3, 4, 5].map(n => ({ transactionId: `11111111-0000-4000-8000-00000000000${n}`, transactionType: n % 2 ? 'Deposit' : 'Withdrawal', amount: `${n}0.00`, date: `2026-10-0${n}T00:00:00.000Z` }))
    return { recentTransactions: { items, page: 1, pageSize: 5, totalItems: 5 }, unavailable: [] }
  }, [scenario])

  return <div className="min-h-screen bg-ink text-fg">
    <style>{offlineStyles}</style>
    <div className="border-b border-amber p-3 text-xs space-y-2">
      <p>SCREEN TEST · Synthetic fixtures only · No backend or AWS calls</p>
      <label>Scenario <select aria-label="Scenario" value={scenario} className="bg-panel border border-line p-1" onChange={event => { setScenario(event.target.value); setVersion(value => value + 1); setCalls([]) }}>
        {['normal', 'empty', 'list error', 'profile error', 'reassigned', 'expired', 'slow', 'admin', 'creation error', 'validation error', 'lost create response', 'account error', 'lost account response', 'duplicate update', 'already deactivated', 'balance down', 'snapshot down', 'transactions down', 'no transactions'].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <button className="ml-4 underline" onClick={() => { setVersion(value => value + 1); setCalls([]) }}>Reset screen</button>
      <output className="block" aria-label="Request trace">{calls.join(' | ') || 'No requests'}</output>
    </div>
    <header className="h-14 border-b border-line px-6 flex justify-between items-center font-mono text-xs"><span>▪ SCROOGE CRM</span><span>Example Agent · AGENT</span></header>
    <div className="md:flex"><aside className="hidden md:block w-60 shrink-0 border-r border-line min-h-screen p-5 font-mono text-xs text-fg-dim space-y-6"><div>Overview</div><div className="text-signal">Clients &amp; Accounts</div><div>Churn Risk</div><div>Tasks</div></aside>
      <main className="p-4 md:p-6 min-w-0 flex-1"><h1 className="font-mono uppercase text-sm text-fg-dim mb-5">Clients &amp; Accounts</h1><AssignedClients key={`${scenario}:${version}`} agent={scenario === 'admin' ? { ...agent, role: 'admin' } : agent} api={api} snapshotApi={snapshotApi} /></main>
    </div>
  </div>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
