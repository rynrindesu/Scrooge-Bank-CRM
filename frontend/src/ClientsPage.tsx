import { Children, type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from './store'
import { Panel, Button, Field, Input, Select, Textarea, Badge, Modal, Empty, KeyVal, DashCard, ConfirmDialog } from './ui'
import * as clientApi from './api/clients.js'
import * as interactionApi from './api/interactions.js'
import { formatMoney } from './money.js'
import { COMPLAINT_STATUSES, needsFollowUpTask, nextComplaintStatus } from './interaction-rules.js'
import { NewClientForm } from './NewClientForm'
import { ClientAccounts } from './ClientAccounts'
import { IngestionPage } from './IngestionPage'
import { AdminTransactionsPage } from './AdminTransactionsPage'
import { EditClientForm } from './EditClientForm'
import { ReasonDialog } from './ReasonDialog'
import { canManageClient, canViewAllClients } from './client-actions.js'
import { AutomatedOnboarding, OnboardingJobsSection } from './AutomatedOnboarding'
import { getSnapshot } from './api/interactions.js'
import { ClientTransactions } from './ClientTransactions'

type Agent = { id: string; name: string; role: string }
type Props = {
  initialClientId?: string | null
  initialReturn?: 'risk' | 'tasks'
  initialInteractionId?: string | null
  initialJobId?: string | null
  onInitialClientConsumed?: () => void
  onReturn?: (to: 'risk' | 'tasks') => void
  onViewChurnDetails?: (clientId: string) => void
}
type ClientSummary = {
  clientId: string; fullName: string; assignedAgentId: string; email: string
  phoneNumber: string; status: 'Active' | 'Deactivated'
  verificationStatus: 'Pending' | 'Verified' | 'Rejected'; createdAt: string
}
type ClientProfile = ClientSummary & {
  firstName: string | null; lastName: string | null; dateOfBirth: string
  gender: string; countryOfBirth: string | null; nationality: string | null
  address: string; city: string; state: string; country: string; postalCode: string
  employmentStatus: string; occupation: string | null; employerName: string | null
  sourceOfIncome: string; annualIncomeBracket: string; identityType: string; identityNumber: string
  deactivationReason: string | null
}
type ClientPage = { items: ClientSummary[]; page: number; pageSize: number; totalItems: number }
type StatusFilter = '' | 'Active' | 'Deactivated'
const PAGE_SIZE = 20

function errorMessage(error: unknown) {
  const status = (error as { status?: number })?.status
  if (status === 401) return 'This service rejected your session. Sign in again, then retry.'
  if (status === 403) return 'Your account cannot access this client view.'
  if (status === 404) return 'This client is unavailable or is no longer assigned to you.'
  return 'Unable to load client information. Please try again.'
}

function useClientResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setData(null)
    setError('')
    async function fetchData() {
      try {
        const result = await load(controller.signal)
        if (!controller.signal.aborted) setData(result)
      } catch (error) {
        if (!controller.signal.aborted) setError(errorMessage(error))
      }
    }
    fetchData()
    return () => controller.abort()
  }, [load])
  return { data, error, loading: !data && !error }
}

export function ClientsPage(props: Props) {
  const { currentUser } = useStore()
  if (!currentUser) return <Empty label="Sign in to view clients." />
  return <AssignedClients key={`${currentUser.id}:${currentUser.role}`} agent={currentUser} {...props} />
}

// API dependency injection lets the screen be exercised with isolated test fixtures.
// Production always receives the authenticated API module above.
export function AssignedClients({ agent, api = clientApi, initialClientId = null, initialReturn = 'risk', initialJobId, onInitialClientConsumed, onReturn }: Props & { agent: Agent; api?: typeof clientApi }) {
  const [selected, setSelected] = useState(initialClientId)
  const [returnTo] = useState(initialClientId ? initialReturn : null)
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState(false)
  // Automated onboarding page: null = closed; jobId null = a new job.
  // A job opened from the dashboard's Pending Verification starts open here.
  const [onboarding, setOnboarding] = useState<{ jobId: string | null } | null>(initialJobId ? { jobId: initialJobId } : null)
  const [showIngestion, setShowIngestion] = useState(false)
  const [showTransactions, setShowTransactions] = useState(false)
  const [status, setStatus] = useState<StatusFilter>('')
  // Admins get the All clients view; Agents keep their own assigned list.
  const allClients = canViewAllClients(agent)
  useEffect(() => {
    if (initialClientId || initialJobId) onInitialClientConsumed?.()
  }, [initialClientId, initialJobId, onInitialClientConsumed])

  if (agent.role !== 'agent' && !allClients) return <Panel title="Clients">
    <Empty label="Your account cannot access this client view." />
  </Panel>

  function back() {
    if (returnTo && onReturn) onReturn(returnTo)
    else {
      setRevision(value => value + 1)
      setSelected(null)
    }
  }
  if (selected) return <Profile key={`${selected}:${revision}`} clientId={selected} agent={agent} api={api} onBack={back} onRetry={() => setRevision(value => value + 1)} backLabel={returnTo === 'risk' ? 'Churn Risk' : returnTo === 'tasks' ? 'Tasks' : 'All Clients'} />

  if (creating && !allClients) return <NewClientForm agent={agent} api={api} onCancel={() => { setCreating(false); setRevision(value => value + 1) }} onCreated={clientId => { setCreating(false); setPage(1); setRevision(value => value + 1); setSelected(clientId) }} />

  if (onboarding && !allClients) return <AutomatedOnboarding key={onboarding.jobId ?? 'new'} agent={agent} jobId={onboarding.jobId}
    onBack={() => { setOnboarding(null); setRevision(value => value + 1) }}
    onConfirmed={clientId => { setOnboarding(null); setPage(1); setRevision(value => value + 1); setSelected(clientId) }} />

  return <>
    <ClientList key={`${page}:${status}:${revision}`} api={api} admin={allClients} status={status}
      onStatus={next => { setStatus(next); setPage(1) }} page={page} onPage={setPage} onSelect={setSelected}
      onRetry={() => setRevision(value => value + 1)} onCreate={() => setCreating(true)}
      onStartOnboarding={() => setOnboarding({ jobId: null })} onReview={jobId => setOnboarding({ jobId })}
      onTransactions={() => setShowTransactions(true)} onIngestion={() => setShowIngestion(true)} />
    {showTransactions && <Modal title="Transactions" onClose={() => setShowTransactions(false)} wide centered viewport><AdminTransactionsPage /></Modal>}
    {showIngestion && <Modal title="Transaction Ingestion" onClose={() => setShowIngestion(false)} wide centered viewport><IngestionPage /></Modal>}
  </>
}

function ClientList({ api, admin, status, onStatus, page, onPage, onSelect, onRetry, onCreate, onStartOnboarding, onReview, onTransactions, onIngestion }: { api: typeof clientApi; admin: boolean; status: StatusFilter; onStatus: (status: StatusFilter) => void; page: number; onPage: (page: number) => void; onSelect: (id: string) => void; onRetry: () => void; onCreate: () => void; onStartOnboarding: () => void; onReview: (jobId: string) => void; onTransactions?: () => void; onIngestion?: () => void }) {
  const [query, setQuery] = useState('')
  const load = useCallback((signal: AbortSignal) => admin
    ? api.listAdminClients({ page, pageSize: PAGE_SIZE, status, signal })
    : api.listClients({ page, pageSize: PAGE_SIZE, signal }), [api, admin, page, status])
  const { data, error, loading } = useClientResource<ClientPage>(load)
  const clients = data?.items ?? []
  const filtered = clients.filter(client => `${client.fullName} ${client.clientId} ${client.email}`.toLowerCase().includes(query.trim().toLowerCase()))

  return <div className="enter">
    <Panel title={admin ? 'All clients' : 'Clients'} right={<div className="flex gap-2">{admin && onTransactions && <Button size="sm" variant="ghost" onClick={onTransactions}>Transactions</Button>}{admin && onIngestion && <Button size="sm" variant="ghost" onClick={onIngestion}>↻ Transaction Ingestion</Button>}<Button size="sm" variant="ghost" onClick={onRetry} disabled={loading}>Refresh</Button>{!admin && <Button size="sm" variant="primary" onClick={onCreate}>+ New Client</Button>}</div>}>
      {!admin && <div className="border-b border-line bg-panel-2 px-3 py-3">
        <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint mb-2">Onboarding Jobs</div>
        <OnboardingJobsSection onStart={onStartOnboarding} onReview={onReview} />
      </div>}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-3 py-3">
        <div className="w-full max-w-md"><Field label="Search this page"><Input placeholder="name / id / email…" value={query} disabled={loading || !!error} onChange={event => setQuery(event.target.value)} /></Field></div>
        {admin && <div className="w-44"><Field label="Status"><Select name="status" value={status} disabled={loading} onChange={event => onStatus(event.target.value as StatusFilter)}>
          <option value="">All</option><option value="Active">Active</option><option value="Deactivated">Deactivated</option>
        </Select></Field></div>}
        {data && <span className="font-mono text-[10px] text-fg-faint">Showing {filtered.length} of {clients.length} on this page</span>}
      </div>
      {loading && <p role="status" className="p-6 text-sm text-fg-dim">Loading clients…</p>}
      {error && <LoadError message={error} onRetry={onRetry} />}
      {data && <div className="overflow-x-auto"><table className={`w-full ${admin ? 'min-w-[820px]' : 'min-w-[640px]'} table-fixed text-[13px]`}>
        <colgroup><col />{admin && <col className="w-80" />}<col className="w-28" /><col className="w-36" /><col className="w-10" /></colgroup>
        <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
          <th className="text-left font-normal px-4 py-2.5">Client</th>{admin && <th className="text-left font-normal px-4 py-2.5">Assigned agent</th>}<th className="text-center font-normal px-4 py-2.5">Accounts</th><th className="text-left font-normal px-4 py-2.5">Status</th><th aria-label="Open profile" />
        </tr></thead>
        <tbody>
          {filtered.length === 0 && <tr><td colSpan={admin ? 5 : 4}><Empty label={query ? 'No clients match on this page' : page > 1 ? 'No clients on this page. Use Previous to go back.' : admin ? (status ? `No ${status} clients` : 'No clients yet') : 'No clients are currently assigned to you'} /></td></tr>}
          {filtered.map(client => <tr key={client.clientId} onClick={() => onSelect(client.clientId)} className="border-b border-line-soft hover:bg-panel-2 cursor-pointer">
            <td className="px-4 py-3"><button className="text-left text-fg hover:text-signal cursor-pointer" onClick={event => { event.stopPropagation(); onSelect(client.clientId) }}>{client.fullName}</button><div className="font-mono text-[11px] text-fg-faint break-all">{client.clientId}</div></td>
            {admin && <td className="px-4 py-3 font-mono text-[11px] text-fg-dim break-all">{client.assignedAgentId}</td>}
            <td className="px-4 py-3 text-center text-fg-dim" aria-label="Account count not available yet" title="Not available yet">—</td>
            <td className="px-4 py-3"><Status status={client.status} /></td><td className="px-4 py-3 text-fg-faint" aria-hidden="true">▸</td>
          </tr>)}
        </tbody>
      </table></div>}
      <div className="flex justify-between items-center gap-3 px-4 py-3 border-t border-line">
        <Button size="sm" disabled={loading || page === 1} onClick={() => onPage(Math.max(1, page - 1))}>Previous</Button>
        <span className="font-mono text-[11px] text-fg-dim">Page {page}</span>
        <Button size="sm" disabled={loading || !!error || !data || data.page >= Math.ceil(data.totalItems / data.pageSize)} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </Panel>
  </div>
}

function Placeholder({ title }: { title: string }) {
  return <DashCard title={title}><div className="font-mono text-[11px] text-fg-faint">Not available yet</div></DashCard>
}

function fmtTxnDate(d: string) {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

function SnapshotTransactionsCard({ clientId }: { clientId: string }) {
  const [preview, setPreview] = useState<any[] | null>(null)
  const [showAll, setShowAll] = useState(false)
  useEffect(() => {
    setPreview(null)
    const controller = new AbortController()
    getSnapshot(clientId, { signal: controller.signal })
      .then((res: any) => {
        const items = res?.recentTransactions?.items
        setPreview(Array.isArray(items) ? items : [])
      })
      .catch(() => { setPreview([]) })
    return () => controller.abort()
  }, [clientId])
  return (
    <>
      <DashCard title="Transactions">
        {preview === null ? (
          <div className="font-mono text-[11px] text-fg-faint">Loading…</div>
        ) : preview.length === 0 ? (
          <div className="font-mono text-[11px] text-fg-faint">No transactions</div>
        ) : (
          <div className="space-y-3">
            {preview.map((t: any) => (
              <div key={t.transactionId} className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="font-mono text-[12px] text-fg">{t.transactionType}</div>
                  <div className="font-mono text-[10px] text-fg-faint">{fmtTxnDate(t.date)}</div>
                </div>
                <span className={`tnum font-mono text-[12px] shrink-0 ${t.transactionType === 'Deposit' ? 'text-signal' : 'text-danger'}`}>{t.transactionType === 'Deposit' ? '+' : '-'}{Number(t.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            ))}
            <button onClick={() => setShowAll(true)} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer mt-1">View All Transactions →</button>
          </div>
        )}
      </DashCard>
      {showAll && (
        <Modal title={`Transactions · ${clientId}`} onClose={() => setShowAll(false)} wide centered viewport>
          <ClientTransactions clientId={clientId} />
        </Modal>
      )}
    </>
  )
}

function Status({ status }: { status: ClientSummary['status'] }) {
  return <Badge tone={status === 'Active' ? 'signal' : 'neutral'}>{status}</Badge>
}
function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div role="alert" className="p-5 space-y-3"><p className="text-sm text-danger">{message}</p><Button onClick={onRetry}>Retry</Button></div>
}
function dateText(value: string) {
  // A birth date is a calendar day, not a timestamp in the viewer's timezone.
  return new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function Profile({ clientId, agent, api, onBack, onRetry, backLabel }: { clientId: string; agent: Agent; api: typeof clientApi; onBack: () => void; onRetry: () => void; backLabel: string }) {
  const load = useCallback((signal: AbortSignal) => api.getClient(clientId, { signal }), [api, clientId])
  const { data: client, error, loading } = useClientResource<ClientProfile>(load)
  const [showDetails, setShowDetails] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deactivating, setDeactivating] = useState(false)
  // Hidden for other roles and states; the API enforces the same rules.
  const canEdit = canManageClient(agent, client)
  useEffect(() => {
    if (!showDetails) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setShowDetails(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showDetails])
  const initials = client?.fullName.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()

  return <div className="enter min-w-0 space-y-4">
    <button onClick={onBack} className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim hover:text-fg cursor-pointer">← {backLabel}</button>
    {loading && <p role="status" className="p-5 text-fg-dim">Loading client profile…</p>}
    {error && <LoadError message={error} onRetry={onRetry} />}
    {client && editing && <EditClientForm client={client} api={api} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); onRetry() }} />}
    {client && !editing && <>
      <Panel title={client.clientId} right={<div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setShowDetails(true)}>View Full Details</Button>{canEdit && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>}{canEdit && <Button size="sm" variant="danger" onClick={() => setDeactivating(true)}>Deactivate</Button>}</div>}>
        <div className="p-5">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 shrink-0 border border-line bg-panel-2 flex items-center justify-center font-mono text-xl font-semibold text-signal">{initials}</div>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-2xl font-mono font-semibold text-fg break-words">{client.fullName}</h1>
                  <div className="font-mono text-[11px] text-fg-dim mt-1">{agent.role === 'agent' ? `Relationship agent: ${agent.name}` : `Assigned agent: ${client.assignedAgentId}`} · onboarded {dateText(client.createdAt)}</div>
                </div>
                {/* Sits on the right of the header; contents are left-aligned within it */}
                <div className="flex flex-col items-start gap-1.5">
                  <div className="flex flex-wrap gap-2"><Status status={client.status} /><Badge tone={client.verificationStatus === 'Verified' ? 'signal' : client.verificationStatus === 'Rejected' ? 'danger' : 'amber'}>{client.verificationStatus}</Badge></div>
                  <span className="mt-2 font-mono text-[11px] uppercase tracking-[0.12em] text-fg-faint">Churn Risk · Not available yet</span>
                </div>
              </div>
              {client.status === 'Deactivated' && client.deactivationReason && <p className="mt-2 text-xs text-fg-dim break-words whitespace-pre-line"><span className="font-mono uppercase tracking-[0.12em] text-fg-faint">Deactivation reason · </span>{client.deactivationReason}</p>}
            </div>
          </div>
          <div className="mt-4"><Details client={client} personalOnly /></div>
        </div>
      </Panel>
      {/* Client records stay owned by their respective services. */}
      <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
        <ClientWorkspace clientId={client.clientId} canCreate={agent.role === 'agent' && client.status === 'Active'} />
        <ClientAccounts key={`${agent.id}:${client.clientId}`} client={client} agent={agent} api={api} />
        <SnapshotTransactionsCard clientId={client.clientId} />
        <Placeholder title="Case Summary" />
      </div>
      {deactivating && <ReasonDialog title="Deactivate client" confirmLabel="Deactivate client"
        explanation={<>{client.fullName} will be removed from your active client list. The profile, accounts and history are kept for records; nothing is deleted.</>}
        onConfirm={reason => api.deactivateClient(client.clientId, reason)}
        onDone={() => { setDeactivating(false); onRetry() }} onClose={() => setDeactivating(false)} />}
      {showDetails && <Modal title={`Client Details · ${client.fullName}`} onClose={() => setShowDetails(false)} wide centered viewport>
        <Details client={client} />
        <div className="flex justify-end gap-2 mt-4"><Button onClick={() => setShowDetails(false)}>Close</Button>{canEdit && <Button variant="primary" onClick={() => { setShowDetails(false); setEditing(true) }}>Edit</Button>}</div>
      </Modal>}
    </>}
  </div>
}

type DetailField = { key: keyof ClientProfile; label: string; date?: boolean; wide?: boolean }
const SECTIONS: { title: string; fields: DetailField[] }[] = [
  { title: 'Personal Details', fields: [
    { key: 'fullName', label: 'Full Name', wide: true }, { key: 'lastName', label: 'Last Name' }, { key: 'firstName', label: 'First Name' },
    { key: 'dateOfBirth', label: 'Date of Birth', date: true }, { key: 'gender', label: 'Gender' }, { key: 'countryOfBirth', label: 'Country of Birth' }, { key: 'nationality', label: 'Nationality' }
  ] },
  { title: 'Contact Information', fields: [{ key: 'email', label: 'Email Address' }, { key: 'phoneNumber', label: 'Mobile Number' }] },
  { title: 'Residential Address', fields: [{ key: 'address', label: 'Address', wide: true }, { key: 'city', label: 'City' }, { key: 'state', label: 'State' }, { key: 'country', label: 'Country' }, { key: 'postalCode', label: 'Postal Code' }] },
  { title: 'Employment & Income Information', fields: [{ key: 'employmentStatus', label: 'Employment Status' }, { key: 'occupation', label: 'Occupation' }, { key: 'employerName', label: 'Employer Name' }, { key: 'sourceOfIncome', label: 'Source of Income' }, { key: 'annualIncomeBracket', label: 'Annual Income Bracket' }] },
  { title: 'Identity Document', fields: [{ key: 'identityType', label: 'Document Type' }, { key: 'identityNumber', label: 'NRIC / Passport Number' }] }
]

function Details({ client, personalOnly = false }: { client: ClientProfile; personalOnly?: boolean }) {
  function display(field: DetailField) {
    const value = client[field.key]
    if (!value) return '—'
    if (field.date) return dateText(value)
    return value
  }
  return <div className="space-y-4">
    {SECTIONS.filter(section => !personalOnly || section.title === 'Personal Details').map(section => <section key={section.title} className="border border-line-soft">
      <h4 className="border-b border-line-soft bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">{section.title}</h4>
      <div className="grid sm:grid-cols-2 gap-x-8 px-4 py-1">
        {section.fields.map(field => <div key={field.key} className={field.wide ? 'sm:col-span-2 break-words' : 'min-w-0 break-words'}><KeyVal k={field.label} v={display(field)} mono={false} /></div>)}
        {section.title === 'Identity Document' && client.identityType === 'Passport' && ['Country of Issue', 'Date of Issue', 'Expiry Date'].map(label => <KeyVal key={label} k={label} v="Not available yet" />)}
      </div>
    </section>)}
  </div>
}
