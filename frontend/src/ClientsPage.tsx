import { Children, type FormEvent, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useStore } from './store'
import { Panel, Button, Field, Input, Select, Textarea, Badge, Modal, Empty, KeyVal, DashCard, ConfirmDialog } from './ui'
import * as clientApi from './api/clients.js'
import { FilterCombobox } from './pages.js'
import * as interactionApi from './api/interactions.js'
import { formatMoney } from './money.js'
import { goalCurrency } from './goal-rules.js'
import { formatDateOnly } from './date-utils.js'
import { needsFollowUpTask, sortOngoingTasks,taskDisplayTitle } from './interaction-rules.js'
import { ComplaintLifecycleControls as SharedComplaintLifecycleControls, ComplaintStageFlow as SharedComplaintStageFlow, type ComplaintChange as SharedComplaintChange } from './ComplaintLifecycle'
import { NewClientForm } from './NewClientForm'
import { ClientAccounts } from './ClientAccounts'
import { IngestionPage } from './IngestionPage'
import { ingestionRun } from './api/ingestion-run.js'
import { AdminTransactionsPage } from './AdminTransactionsPage'
import { EditClientForm } from './EditClientForm'
import { ReasonDialog } from './ReasonDialog'
import { canManageClient, canReactivateClient, canViewAllClients, matchingAgents } from './client-actions.js'
import * as userApi from './api/users.js'
import { AutomatedOnboarding, OnboardingJobsSection } from './AutomatedOnboarding'
import { discardOnboardingJob } from './api/onboarding.js'
import { NewClientChoice } from './NewClientChoice'
import { getSnapshot } from './api/interactions.js'
import { RECENT_LOADING, loadRecentTransactions, recentTransactionsView } from './recent-transactions.js'
import { REFRESH_AFTER, bumpRevisions, initialRevisions } from './workspace-refresh.js'
import { ClientTransactions } from './ClientTransactions'
import { useClientRisk, ClientRiskSummary, useRiskLevels, RiskBadge, ChurnTaskCompleteModal } from './ChurnRisk'
import { isChurnTask, clientsAtRisk, CHURN_TASK_TITLE, churnTaskSummary, UNSCORED_LABEL, UNSCORED_HINT, PENDING_LABEL, PENDING_HINT } from './churn-view.js'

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
  accountCount: number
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
type AgentFilter = { userId: string; name: string } | null
const PAGE_SIZE = 20
const SEARCH_DELAY_MS = 300

// Returns the value once it has stopped changing for delayMs, so typing sends one request.
function useDebounced<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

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
type AgentOption = { value: string; label: string }

export function AssignedClients({ agent, api = clientApi, snapshotApi, initialClientId = null, initialReturn = 'risk', initialJobId, onInitialClientConsumed, onReturn, onViewChurnDetails }: Props & { agent: Agent; api?: typeof clientApi; snapshotApi?: typeof getSnapshot }) {
  const [selected, setSelected] = useState(initialClientId)
  const [returnTo] = useState(initialClientId ? initialReturn : null)
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState(false)
  const [choosing, setChoosing] = useState(false)
  // Automated onboarding page: null = closed; jobId null = a new job.
  // A job opened from the dashboard's Pending Verification starts open here.
  const [onboarding, setOnboarding] = useState<{ jobId: string | null } | null>(initialJobId ? { jobId: initialJobId } : null)
  // A stuck onboarding job being finished by hand: it stays open until the client exists.
  const [manualStart, setManualStart] = useState<{ values: Record<string, string>; jobId: string } | null>(null)
  const [showIngestion, setShowIngestion] = useState(false)
  const [showTransactions, setShowTransactions] = useState(false)
  const [status, setStatus] = useState<StatusFilter>('')
  const [agentFilter, setAgentFilter] = useState<AgentFilter>(null)
  const [riskFilter, setRiskFilter] = useState('')
  // Active Agents' names, shown above the agent ID in the Assigned agent column.
  const [agentOptions, setAgentOptions] = useState<AgentOption[]>([])
  // Admins get the All clients view; Agents keep their own assigned list.
  const allClients = canViewAllClients(agent)
  useEffect(() => {
    if (!allClients) return
    let cancelled = false
    userApi.listAllAgents()
      .then((items: { userId: string; firstName: string; lastName: string }[]) => {
        if (!cancelled) setAgentOptions(items.map(u => ({ value: u.userId, label: `${u.firstName} ${u.lastName}` })))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [allClients])
  useEffect(() => {
    if (initialClientId || initialJobId) onInitialClientConsumed?.()
  }, [initialClientId, initialJobId, onInitialClientConsumed])

  // The card in the corner of the app was clicked after an ingestion run: show the Ingestion Runs window, from whatever this page was showing.
  const ingestionRequest = useSyncExternalStore(ingestionRun.subscribe, ingestionRun.getSnapshot).openRequested
  useEffect(() => {
    if (!ingestionRequest || !allClients) return
    setSelected(null); setCreating(false); setOnboarding(null)
    setShowIngestion(true)
    ingestionRun.consumeOpen()
  }, [ingestionRequest, allClients])

  if (agent.role !== 'agent' && !allClients) return <Panel title="Clients">
    <Empty label="Your account cannot access this client view." />
  </Panel>

  async function closeStuckJob() {
    if (!manualStart) return
    setManualStart(null)
    try { await discardOnboardingJob(manualStart.jobId, 'Client created through manual entry: extraction did not finish') }
    catch { /* The client exists, which is what matters; the job can still be discarded from the list. */ }
  }

  function back() {
    if (returnTo && onReturn) onReturn(returnTo)
    else {
      setRevision(value => value + 1)
      setSelected(null)
    }
  }
  if (selected) return <Profile key={`${selected}:${revision}`} clientId={selected} agent={agent} api={api} snapshotApi={snapshotApi} onBack={back} onRetry={() => setRevision(value => value + 1)} backLabel={returnTo === 'risk' ? 'Churn Risk' : returnTo === 'tasks' ? 'Tasks' : 'All Clients'} onViewChurnDetails={onViewChurnDetails} />

  // + New Client asks for the method first; manual entry and AI-assisted onboarding are separate processes.
  if (choosing && !allClients) return <NewClientChoice onCancel={() => setChoosing(false)} onChoose={method => {
    setChoosing(false)
    if (method === 'manual') setCreating(true)
    else setOnboarding({ jobId: null })
  }} />

  if (creating && !allClients) return <NewClientForm agent={agent} api={api} initialValues={manualStart?.values} onCancel={() => { setCreating(false); setManualStart(null); setRevision(value => value + 1) }} onCreated={async clientId => { await closeStuckJob(); setCreating(false); setPage(1); setRevision(value => value + 1); setSelected(clientId) }}
    onChangeMethod={() => { setCreating(false); setManualStart(null); setChoosing(true) }} />

  if (onboarding && !allClients) return <AutomatedOnboarding key={onboarding.jobId ?? 'new'} agent={agent} jobId={onboarding.jobId}
    onBack={() => { setOnboarding(null); setRevision(value => value + 1) }}
    onConfirmed={clientId => { setOnboarding(null); setPage(1); setRevision(value => value + 1); setSelected(clientId) }}
    onChangeMethod={() => { setOnboarding(null); setChoosing(true) }}
    onSwitchToManual={(values, jobId) => { setOnboarding(null); setManualStart({ values, jobId }); setCreating(true) }} />

  return <>
    <ClientList key={revision} api={api} admin={allClients} status={status}
      riskFilter={riskFilter} onRiskFilter={next => { setRiskFilter(next); setPage(1) }}
      onStatus={next => { setStatus(next); setPage(1) }} page={page} onPage={setPage} onSelect={setSelected}
      onRetry={() => setRevision(value => value + 1)} onCreate={() => setChoosing(true)}
      onReview={jobId => setOnboarding({ jobId })}
      agentFilter={agentFilter} onAgentFilter={next => { setAgentFilter(next); setPage(1) }} agentOptions={agentOptions}
      onTransactions={() => setShowTransactions(true)} onIngestion={() => setShowIngestion(true)} />
    {showTransactions && <Modal title="All Transactions" onClose={() => setShowTransactions(false)} wide centered viewport><AdminTransactionsPage /></Modal>}
    {showIngestion && <Modal title="Ingestion Runs" onClose={() => setShowIngestion(false)} wide centered viewport><IngestionPage /></Modal>}
  </>
}

function ClientList({ api, admin, status, onStatus, agentFilter, onAgentFilter, agentOptions = [], page, onPage, onSelect, onRetry, onCreate, onReview, onTransactions, onIngestion, riskFilter = '', onRiskFilter }: { api: typeof clientApi; admin: boolean; status: StatusFilter; onStatus: (status: StatusFilter) => void; agentFilter: AgentFilter; onAgentFilter: (agent: AgentFilter) => void; agentOptions?: AgentOption[]; page: number; onPage: (page: number) => void; onSelect: (id: string) => void; onRetry: () => void; onCreate: () => void; onReview: (jobId: string) => void; onTransactions?: () => void; onIngestion?: () => void; riskFilter?: string; onRiskFilter?: (v: string) => void }) {
  const [query, setQuery] = useState('')
  // Agents pick a client from the page they are on.
  const [selectedClientId, setSelectedClientId] = useState('')
  const agentNamesMap = Object.fromEntries(agentOptions.map(o => [o.value, o.label]))
  // Admins search every page on the server; Agents filter the page they are on.
  const search = useDebounced(admin ? query.trim() : '', SEARCH_DELAY_MS)
  const searchChanged = useRef(false)
  useEffect(() => {
    if (searchChanged.current) onPage(1)
    searchChanged.current = true
  }, [search]) // eslint-disable-line react-hooks/exhaustive-deps
  const assignedAgentId = agentFilter?.userId ?? ''
  const load = useCallback(async (signal: AbortSignal): Promise<ClientPage> => {
    const list = (p: number, size: number): Promise<ClientPage> => admin
      ? api.listAdminClients({ page: p, pageSize: size, status, assignedAgentId, search, signal })
      : api.listClients({ page: p, pageSize: size, signal })
    if (!riskFilter) return list(page, PAGE_SIZE)
    // IDT-79: a risk filter needs every client matching the other filters (not just this page),
    // so a match on any page is found.
    const items: ClientPage['items'] = []
    for (let p = 1; ; p += 1) {
      const result = await list(p, 100)
      items.push(...result.items)
      if (p * result.pageSize >= result.totalItems || !result.items.length) break
    }
    return { items, page: 1, pageSize: items.length, totalItems: items.length }
  }, [api, admin, page, status, assignedAgentId, search, riskFilter])
  const { data, error, loading: loadingClients } = useClientResource<ClientPage>(load)
  // IDT-79: each client's current churn risk, and a filter by level on top of the others, highest risk first.
  const risks = useRiskLevels()
  const loading = loadingClients || (!!riskFilter && !risks)
  const matching: ClientPage['items'] | null = riskFilter ? clientsAtRisk(data?.items ?? [], risks, riskFilter) : null
  const clients = matching ?? data?.items ?? []
  const lastPage = matching ? Math.max(1, Math.ceil(matching.length / PAGE_SIZE)) : data ? Math.ceil(data.totalItems / data.pageSize) : 1
  const filtered = !admin && selectedClientId ? clients.filter(client => client.clientId === selectedClientId)
    : matching ? matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : clients
  const filteredView = !!(search || status || agentFilter)

  return <div className="enter">
    <Panel title={admin ? 'All clients' : 'Clients'} right={<div className="flex gap-2">{admin && onTransactions && <Button size="sm" variant="ghost" onClick={onTransactions}>All Transactions</Button>}{admin && onIngestion && <Button size="sm" variant="ghost" onClick={onIngestion}>Ingestion Runs</Button>}<Button size="sm" variant="ghost" onClick={onRetry} disabled={loading}>Refresh</Button>{!admin && <Button size="sm" variant="primary" onClick={onCreate}>+ New Client</Button>}</div>}>
      {!admin && <OnboardingJobsSection onReview={onReview} />}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-3 py-3">
        <div className="flex flex-wrap gap-3 items-end">
          {!admin && <FilterCombobox label="Client" width="w-64" placeholder="All clients" value={selectedClientId || 'all'} onChange={v => setSelectedClientId(v === 'all' ? '' : v)} options={clients.map(c => ({ value: c.clientId, label: c.fullName }))} />}
          {/* The admin search box stays enabled while results load, so typing keeps focus. */}
          {admin && <div className="w-full max-w-md"><Field label="Search all clients"><Input placeholder="name / id / email…" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} /></Field></div>}
          {admin && <AgentCombobox value={agentFilter} onChange={onAgentFilter} />}
          {admin && <div className="w-44"><Field label="Status"><Select name="status" value={status} disabled={loading} onChange={event => onStatus(event.target.value as StatusFilter)}>
            <option value="">All</option><option value="Active">Active</option><option value="Deactivated">Deactivated</option>
          </Select></Field></div>}
          <div className="w-44"><Field label="Churn risk"><Select name="riskLevel" value={riskFilter} disabled={loading || !risks} onChange={event => onRiskFilter?.(event.target.value)}>
            <option value="">All</option><option value="High">High</option><option value="Med">Medium</option><option value="Low">Low</option><option value="Unscored" title={UNSCORED_HINT}>{UNSCORED_LABEL}</option><option value="none" title={PENDING_HINT}>{PENDING_LABEL}</option>
          </Select></Field></div>
        </div>
        {data && !loading && <span className="font-mono text-[10px] text-fg-faint">{matching ? `${matching.length} client${matching.length === 1 ? '' : 's'} at this risk level, highest first` : admin ? `${data.totalItems} ${data.totalItems === 1 ? 'client' : 'clients'}${filteredView ? ' match' : ''}` : `Showing ${filtered.length} of ${clients.length} on this page`}</span>}
      </div>
      {loading && <p role="status" className="p-6 text-sm text-fg-dim">Loading clients…</p>}
      {error && <LoadError message={error} onRetry={onRetry} />}
      {data && !loading && <div className="overflow-x-auto"><table className={`w-full ${admin ? 'min-w-[820px]' : 'min-w-[640px]'} table-fixed text-[13px]`}>
        <colgroup><col />{admin && <col className="w-80" />}<col className="w-28" /><col className="w-36" /><col className="w-36" /><col className="w-10" /></colgroup>
        <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
          <th className="text-left font-normal px-4 py-2.5">Client</th>{admin && <th className="text-left font-normal px-4 py-2.5">Assigned agent</th>}<th className="text-center font-normal px-4 py-2.5">Accounts</th><th className="text-left font-normal px-4 py-2.5">Churn risk</th><th className="text-left font-normal px-4 py-2.5">Status</th><th aria-label="Open profile" />
        </tr></thead>
        <tbody>
          {filtered.length === 0 && <tr><td colSpan={admin ? 6 : 5}><Empty label={(!admin && selectedClientId) || riskFilter ? 'No clients match the selected filter' : page > 1 ? 'No clients on this page. Use Previous to go back.' : admin ? (search || agentFilter ? 'No clients match these filters' : status ? `No ${status} clients` : 'No clients yet') : 'No clients are currently assigned to you'} /></td></tr>}
          {filtered.map(client => <tr key={client.clientId} onClick={() => onSelect(client.clientId)} className="border-b border-line-soft hover:bg-panel-2 cursor-pointer">
            <td className="px-4 py-3"><button className="text-left text-fg hover:text-signal cursor-pointer" onClick={event => { event.stopPropagation(); onSelect(client.clientId) }}>{client.fullName}</button><div className="font-mono text-[11px] text-fg-faint break-all">{client.clientId}</div></td>
            {admin && <td className="px-4 py-3">{agentNamesMap[client.assignedAgentId] && <div className="text-fg">{agentNamesMap[client.assignedAgentId]}</div>}<div className="font-mono text-[11px] text-fg-faint break-all">{client.assignedAgentId}</div></td>}
            <td className="px-4 py-3 text-center text-fg-dim">{client.accountCount}</td>
            <td className="px-4 py-3"><RiskBadge score={risks?.get(client.clientId)} /></td>
            <td className="px-4 py-3"><Status status={client.status} /></td><td className="px-4 py-3 text-fg-faint" aria-hidden="true">▸</td>
          </tr>)}
        </tbody>
      </table></div>}
      <div className="flex justify-between items-center gap-3 px-4 py-3 border-t border-line">
        <Button size="sm" disabled={loading || page === 1} onClick={() => onPage(Math.max(1, page - 1))}>Previous</Button>
        <span className="font-mono text-[11px] text-fg-dim">Page {page}</span>
        <Button size="sm" disabled={loading || !!error || !data || page >= lastPage} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </Panel>
  </div>
}

type AgentChoice = { userId: string; firstName: string; lastName: string; status: string }

// Admin filter: type to narrow the agent list by name, pick one to filter by their UUID.
// The list loads on first open and includes every status, because any agent may still have
// clients. Agent status only narrows this list; the clients shown follow the agent picked.
function AgentCombobox({ value, onChange }: { value: AgentFilter; onChange: (agent: AgentFilter) => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [agentStatus, setAgentStatus] = useState('')
  const [agents, setAgents] = useState<AgentChoice[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [active, setActive] = useState(0)
  const requested = useRef(false)
  const typed = useDebounced(text, SEARCH_DELAY_MS / 2)

  function load() {
    if (requested.current) return
    requested.current = true
    setLoadError(false)
    userApi.listAllAgents()
      .then((items: AgentChoice[]) => setAgents(items))
      .catch(() => { requested.current = false; setLoadError(true) })
  }
  const name = (agent: AgentChoice) => `${agent.firstName} ${agent.lastName}`
  const matches: AgentChoice[] = matchingAgents(agents ?? [], typed, agentStatus)
  function choose(agent: AgentChoice) {
    onChange({ userId: agent.userId, name: name(agent) })
    setText(''); setOpen(false)
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); load(); setActive(index => Math.min(index + 1, matches.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)) }
    else if (event.key === 'Enter' && open && matches[active]) { event.preventDefault(); choose(matches[active]) }
    else if (event.key === 'Escape') { setOpen(false); setText('') }
  }

  return <><div className="relative w-64">
    <Field label="Assigned agent">
      <div className="flex">
        <Input role="combobox" aria-expanded={open} aria-controls="agent-filter-options" aria-autocomplete="list"
          placeholder={value ? value.name : 'All agents · type to search…'} value={open ? text : value?.name ?? ''}
          className={value ? 'pr-8' : ''}
          onFocus={() => { setOpen(true); load() }} onBlur={() => { setOpen(false); setText('') }}
          onChange={event => { setText(event.target.value); setActive(0); setOpen(true) }} onKeyDown={onKeyDown} />
        {value && <button type="button" aria-label="Clear agent filter" className="-ml-8 w-8 text-fg-faint hover:text-fg cursor-pointer"
          onClick={event => { event.preventDefault(); onChange(null); setText('') }}>×</button>}
      </div>
    </Field>
    {open && <ul id="agent-filter-options" role="listbox" className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto border border-line bg-panel text-[13px]">
      {loadError ? <li className="px-3 py-2 text-fg-dim">Agents could not be loaded. Click away and reopen to retry.</li>
        : agents === null ? <li className="px-3 py-2 text-fg-dim">Loading agents…</li>
        : matches.length === 0 ? <li className="px-3 py-2 text-fg-dim">No agents match</li>
        : matches.map((agent, index) => <li key={agent.userId} role="option" aria-selected={agent.userId === value?.userId}
          className={`px-3 py-2 cursor-pointer ${index === active ? 'bg-panel-2 text-fg' : 'text-fg-dim'}`}
          onMouseEnter={() => setActive(index)} onMouseDown={event => { event.preventDefault(); choose(agent) }}>
          {name(agent)}{agent.status !== 'Active' && <span className="ml-2 font-mono text-[10px] text-fg-faint">{agent.status === 'PendingRegistration' ? 'Pending registration' : agent.status}</span>}
        </li>)}
    </ul>}
  </div>
  <div className="w-44"><Field label="Agent status"><Select name="agentStatus" value={agentStatus} onChange={event => { setAgentStatus(event.target.value); setActive(0) }}>
    <option value="">All</option><option value="PendingRegistration">Pending registration</option><option value="Active">Active</option><option value="Disabled">Disabled</option>
  </Select></Field></div></>
}

function Placeholder({ title }: { title: string }) {
  return <DashCard title={title}><div className="font-mono text-[11px] text-fg-faint">Not available yet</div></DashCard>
}

type WorkspaceKind = 'goal' | 'interaction' | 'task'
type WorkspaceResource = 'goals' | 'interactions' | 'tasks'
type GoalRecord = { goalId: string; accountId: string | null; goalName: string; goalType: string; currentAmount: string; targetAmount: string; targetDate: string; status: string }
type InteractionRecord = { interactionId: string; goalId: string | null; type: string; channel: string; notes: string; outcome: string; complaintStatus: string | null; createdAt: string }
type TaskRecord = { taskId: string; interactionId: string | null; interactionType: string | null; interactionOutcome: string | null; complaintStatus: string | null; dueDate: string; priority: string; status: string; source?: string; notes: string | null; createdAt: string; updatedAt: string }
type OngoingTaskSort = 'nearest' | 'furthest'
type OngoingTaskPriority = 'High' | 'Med' | 'Low'
type AccountRecord = { accountId: string; type: string; status: string; currency: string }
type PageResult<T> = { items: T[] }
type WorkspaceDetail = { kind: 'goal' | 'interaction' | 'task'; id: string }
type ComplaintChange = SharedComplaintChange

function priorityLabel(priority: string) {
  return priority === 'Med' ? 'Medium' : priority
}

// A churn (System) task shows a short title and description; its full notes are in Task Details.
function TaskCardTitle({ task }: { task: TaskRecord }) {
  if (!isChurnTask(task)) return <strong className="min-w-0 text-[13px] font-medium text-fg break-words">{taskDisplayTitle(task)}</strong>
  return <div className="min-w-0">
    <strong className="text-[13px] font-medium text-fg">{CHURN_TASK_TITLE}</strong>
    <p className="mt-0.5 text-xs text-fg-dim">{churnTaskSummary(task.notes)}</p>
  </div>
}

// Fixed width and top-aligned, so the status label does not stretch with a long title.
function TaskStatusBadge({ task }: { task: TaskRecord }) {
  return <span className="shrink-0 self-start w-24 flex justify-end">
    <Badge tone={task.status === 'Done' ? 'signal' : task.priority === 'High' ? 'danger' : 'neutral'}>{task.status}</Badge>
  </span>
}

function sortCompletedTasks(tasks: TaskRecord[]) {
  return [...tasks].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
}

function ClientWorkspace({ clientId, clientName = clientId, canCreate }: { clientId: string; clientName?: string; canCreate: boolean }) {
  const [revisions, setRevisions] = useState<Record<WorkspaceResource, number>>(initialRevisions)
  // Reloads only the named lists, so a Retry or a save does not refetch the ones it cannot change.
  const refresh = (...resources: readonly WorkspaceResource[]) => setRevisions(current => bumpRevisions(current, resources))
  // IDT-80: a churn follow-up (System) task is completed by logging an interaction, not with one click.
  const [completingChurn, setCompletingChurn] = useState<TaskRecord | null>(null)
  const [form, setForm] = useState<WorkspaceKind | null>(null)
  const [goalDraft, setGoalDraft] = useState(initialGoalDraft)
  const [interactionDraft, setInteractionDraft] = useState(initialInteractionDraft)
  const [taskDraft, setTaskDraft] = useState(initialTaskDraft)
  const [goalMode, setGoalMode] = useState<'existing' | 'new'>('existing')
  const [selectedGoalId, setSelectedGoalId] = useState('')
  const [updatedAmount, setUpdatedAmount] = useState('')
  const [discussionGoal, setDiscussionGoal] = useState(initialGoalDraft)
  const [detail, setDetail] = useState<WorkspaceDetail | null>(null)
  const [taskUpdating, setTaskUpdating] = useState(false)
  const [taskUpdateError, setTaskUpdateError] = useState('')
  const [complaintChange, setComplaintChange] = useState<ComplaintChange | null>(null)
  const [complaintUpdating, setComplaintUpdating] = useState(false)
  const [complaintUpdateError, setComplaintUpdateError] = useState('')
  const [showAllInteractions, setShowAllInteractions] = useState(false)
  const [showAllTasks, setShowAllTasks] = useState(false)
  const [ongoingTaskSort, setOngoingTaskSort] = useState<OngoingTaskSort>('nearest')
  const [ongoingTaskPriorities, setOngoingTaskPriorities] = useState<OngoingTaskPriority[]>(['High', 'Med', 'Low'])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const keys = useRef(createIdempotencyKeys())
  const loadGoals = useCallback((signal: AbortSignal) => interactionApi.listClientGoals(clientId, { signal }), [clientId, revisions.goals])
  const loadInteractions = useCallback((signal: AbortSignal) => interactionApi.listClientInteractions(clientId, { signal }), [clientId, revisions.interactions])
  const loadTasks = useCallback((signal: AbortSignal) => interactionApi.listClientTasks(clientId, { signal }), [clientId, revisions.tasks])
  // Accounts are opened in a separate panel, so they reload each time a goal form opens; otherwise an account
  // opened after the page loaded is missing from the Funding Account list.
  const [accountsRevision, setAccountsRevision] = useState(0)
  const loadAccounts = useCallback((signal: AbortSignal) => clientApi.listAccounts(clientId, { signal }), [clientId, accountsRevision])
  const goals = useClientResource<PageResult<GoalRecord>>(loadGoals)
  const interactions = useClientResource<PageResult<InteractionRecord>>(loadInteractions)
  const tasks = useClientResource<PageResult<TaskRecord>>(loadTasks)
  const accounts = useClientResource<PageResult<AccountRecord>>(loadAccounts)
  const goalItems = goals.data?.items ?? []
  const availableGoals = goalItems.filter(goal => goal.status !== 'Cancelled')
  const activeAccounts = (accounts.data?.items ?? []).filter(account => account.status === 'Active')
  // A goal's amounts are in its funding account's currency (closed accounts included), SGD when unlinked.
  const currencyOf = (accountId: string | null | undefined) => goalCurrency(accountId, accounts.data?.items ?? [])
  const linkedGoal = availableGoals.find(goal => goal.goalId === selectedGoalId)
  const followUpRequired = needsFollowUpTask(interactionDraft)
  async function updateTaskStatus(status: 'In-progress' | 'Done') {
    const task = detail?.kind === 'task' ? tasks.data?.items.find(item => item.taskId === detail.id) : undefined
    if (!task || taskUpdating) return
    setTaskUpdating(true)
    setTaskUpdateError('')
    try {
      await interactionApi.updateClientTaskStatus(task.taskId, { status })
      setDetail(null)
      refresh(...REFRESH_AFTER.taskStatus)
    } catch (error) {
      setTaskUpdateError(error instanceof Error ? error.message : 'The task could not be updated. Try again.')
    } finally {
      setTaskUpdating(false)
    }
  }

  async function updateComplaintStatus() {
    if (!complaintChange || complaintUpdating) return
    setComplaintUpdating(true)
    setComplaintUpdateError('')
    try {
      await interactionApi.updateClientComplaintStatus(clientId, complaintChange.interactionId, complaintChange.nextStatus)
      setComplaintChange(null)
      refresh(...REFRESH_AFTER.complaintStatus)
    } catch (error) {
      setComplaintChange(null)
      setComplaintUpdateError(error instanceof Error ? error.message : 'The complaint stage could not be updated. Try again.')
    } finally {
      setComplaintUpdating(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form || saving) return
    setSaving(true)
    setSaveError('')
    try {
      if (form === 'goal') {
        const goal = await interactionApi.createClientGoal(clientId, goalPayload(goalDraft), { key: keys.current.goal })
        await interactionApi.createClientInteraction(clientId, {
          type: 'Goal Discussion', channel: 'In-Person', outcome: 'Resolved',
          goalId: goal.goalId, notes: `Recorded financial goal: ${goal.goalName}`,
        }, { key: keys.current.interaction })
      } else if (form === 'interaction') {
        let goalId: string | undefined
        let updateLinkedGoal = false
        if (interactionDraft.type === 'Goal Discussion' && goalMode === 'existing' && linkedGoal) {
          goalId = linkedGoal.goalId
          updateLinkedGoal = true
        } else if (interactionDraft.type === 'Goal Discussion') {
          const goal = await interactionApi.createClientGoal(clientId, goalPayload(discussionGoal), { key: keys.current.goal })
          goalId = goal.goalId
        }
        await interactionApi.createClientInteraction(clientId, {
          ...interactionDraft,
          followUpDueDate: followUpRequired ? interactionDraft.followUpDueDate : undefined,
          goalId,
        }, { key: keys.current.interaction })
        if (updateLinkedGoal && linkedGoal && updatedAmount.trim()) {
          const nextAmount = Number(updatedAmount)
          await interactionApi.updateClientGoal(linkedGoal.goalId, {
            currentAmount: updatedAmount,
            ...(linkedGoal.status === 'Active' && nextAmount >= Number(linkedGoal.targetAmount) ? { status: 'Completed' } : {}),
          })
        }
      } else {
        await interactionApi.createClientTask(clientId, taskDraft, { key: keys.current.task })
      }
      setForm(null)
      refresh(...REFRESH_AFTER[form])
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'The record could not be saved. Try again.')
    } finally {
      setSaving(false)
    }
  }

  function openForm(kind: WorkspaceKind, goalId?: string) {
    setSaveError('')
    keys.current = createIdempotencyKeys()
    setGoalDraft(initialGoalDraft())
    setDiscussionGoal(initialGoalDraft())
    setInteractionDraft(goalId ? { ...initialInteractionDraft(), type: 'Goal Discussion' } : initialInteractionDraft())
    setTaskDraft(initialTaskDraft())
    setGoalMode(availableGoals.length ? 'existing' : 'new')
    setSelectedGoalId(goalId ?? availableGoals[0]?.goalId ?? '')
    setUpdatedAmount('')
    setDetail(null)
    if (kind !== 'task') setAccountsRevision(value => value + 1)
    setForm(kind)
  }

  return <>
    <Panel title="Goals" right={<div className="flex items-center gap-2"><span className="font-mono text-[10px] text-violet">{goalItems.length}</span>{canCreate && <Button size="sm" variant="ghost" onClick={() => openForm('goal')}>+ Add</Button>}</div>}>
      <WorkspaceList loading={goals.loading} error={goals.error} empty="No goals recorded." onRetry={() => refresh('goals')}>
        {goalItems.map(goal => <button key={goal.goalId} type="button" onClick={() => setDetail({ kind: 'goal', id: goal.goalId })} className="w-full border-b border-line-soft py-2.5 text-left transition-colors hover:bg-panel-2/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet last:border-0">
          <div className="flex justify-between gap-2"><strong className="text-[13px] font-medium text-fg break-words">{goal.goalName}</strong><Badge tone={goal.status === 'Active' ? 'signal' : 'neutral'}>{goal.status}</Badge></div>
          <div className="mt-1 font-mono text-[10px] text-fg-faint">{goal.goalType} · {formatMoney(goal.currentAmount, currencyOf(goal.accountId))} / {formatMoney(goal.targetAmount, currencyOf(goal.accountId))} · by {dateText(goal.targetDate)}</div>
          <div className="mt-1.5 h-1 bg-line-soft"><div className="h-full bg-violet" style={{ width: `${goalProgressPercent(goal.currentAmount, goal.targetAmount)}%` }} /></div>
        </button>)}
      </WorkspaceList>
    </Panel>
    <Panel title="Interactions" right={<div className="flex items-center gap-2"><span className="font-mono text-[10px] text-cyan">{interactions.data?.items.length ?? 0}</span>{canCreate && <Button size="sm" variant="ghost" onClick={() => openForm('interaction')}>+ Add</Button>}</div>}>
      {interactions.loading ? <p role="status" className="p-4 text-xs text-fg-dim">Loading…</p>
        : interactions.error ? <div className="p-4 space-y-2"><p role="alert" className="text-xs text-danger">{interactions.error}</p><Button size="sm" onClick={() => refresh('interactions')}>Retry</Button></div>
        : <div className="flex flex-col h-96">
          <div className="flex-1 overflow-y-auto p-4">
            {(interactions.data?.items ?? []).length === 0
              ? <p className="text-xs text-fg-faint">No interactions recorded.</p>
              : (interactions.data?.items ?? []).slice(0, 5).map(item => <button key={item.interactionId} type="button" onClick={() => { setComplaintUpdateError(''); setDetail({ kind: 'interaction', id: item.interactionId }) }} className="w-full border-b border-line-soft py-2.5 text-left transition-colors hover:bg-panel-2/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan last:border-0">
                <div className="flex justify-between gap-2"><strong className="text-[13px] font-medium text-fg">{item.type}</strong><Badge tone={item.outcome === 'Resolved' ? 'signal' : item.outcome === 'Escalated' ? 'danger' : 'amber'}>{item.outcome}</Badge></div>
                <div className="mt-1 font-mono text-[10px] text-fg-faint">{item.channel} · {dateText(item.createdAt)}</div>
                <p className="mt-1 text-xs text-fg-dim whitespace-pre-line break-words">{item.notes}</p>
                {item.type === 'Complaint' && <div className="mt-2"><ComplaintStageFlow status={item.complaintStatus ?? 'Open'} compact /></div>}
              </button>)}
          </div>
          {(interactions.data?.items.length ?? 0) > 0 && <div className="px-4 pb-4 shrink-0">
            <button type="button" onClick={() => setShowAllInteractions(true)} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan">View All Interactions →</button>
          </div>}
        </div>}
    </Panel>
    <Panel title="Tasks" right={<div className="flex items-center gap-2"><span className="font-mono text-[10px] text-amber">{tasks.data?.items.filter(task => task.status !== 'Done').length ?? 0} open</span>{canCreate && <Button size="sm" variant="ghost" onClick={() => openForm('task')}>+ Add</Button>}</div>}>
      {tasks.loading ? <p role="status" className="p-4 text-xs text-fg-dim">Loading…</p>
        : tasks.error ? <div className="p-4 space-y-2"><p role="alert" className="text-xs text-danger">{tasks.error}</p><Button size="sm" onClick={() => refresh('tasks')}>Retry</Button></div>
        : (() => {
          const ongoing = sortOngoingTasks((tasks.data?.items ?? []).filter(task => task.status !== 'Done'), ongoingTaskSort)
          const hasDone = (tasks.data?.items ?? []).some(t => t.status === 'Done')
          return <div className="flex flex-col h-96">
            <div className="flex-1 overflow-y-auto p-4">
              {ongoing.length === 0 && !hasDone
                ? <p className="text-xs text-fg-faint">No tasks recorded.</p>
                : ongoing.slice(0, 5).map(task => (
                  <button key={task.taskId} type="button" onClick={() => { setTaskUpdateError(''); setComplaintUpdateError(''); setDetail({ kind: 'task', id: task.taskId }) }} className="w-full border-b border-line-soft py-2.5 text-left transition-colors hover:bg-panel-2/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber last:border-0">
                    <div className="flex items-start justify-between gap-2"><TaskCardTitle task={task} /><TaskStatusBadge task={task} /></div>
                    <div className="mt-1 font-mono text-[10px] text-fg-faint">Due {formatDateOnly(task.dueDate)} · Created {dateText(task.createdAt)} · {priorityLabel(task.priority)} priority</div>
                    {task.interactionType === 'Complaint' && <div className="mt-2"><ComplaintStageFlow status={task.complaintStatus ?? 'Open'} compact /></div>}
                    <div className="mt-1 text-right font-mono text-[9px] text-fg-faint">ID {task.taskId}</div>
                  </button>
                ))}
            </div>
            <div className="px-4 pb-4 shrink-0">
              <button type="button" onClick={() => setShowAllTasks(true)} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber">View All Tasks ({ongoing.length}) →</button>
            </div>
          </div>
        })()}
    </Panel>
    {detail?.kind === 'goal' && (() => {
      const goal = goalItems.find(item => item.goalId === detail.id)
      if (!goal) return null
      return <Modal title={`Goal Details · ${goal.goalName}`} onClose={() => setDetail(null)} wide centered hideClose>
        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
            <KeyVal k="Goal Type" v={goal.goalType} mono={false} />
            <KeyVal k="Status" v={goal.status} mono={false} />
            <KeyVal k="Current Amount" v={formatMoney(goal.currentAmount, currencyOf(goal.accountId))} />
            <KeyVal k="Target Amount" v={formatMoney(goal.targetAmount, currencyOf(goal.accountId))} />
            <KeyVal k="Target Date" v={dateText(goal.targetDate)} />
            <KeyVal k="Funding Account" v={goal.accountId ?? 'Not linked'} />
          </div>
          <div>
            <div className="h-1.5 bg-line-soft"><div className="h-full bg-violet" style={{ width: `${goalProgressPercent(goal.currentAmount, goal.targetAmount)}%` }} /></div>
            <div className="mt-1.5 font-mono text-[11px] text-fg-dim">{goalProgressPercent(goal.currentAmount, goal.targetAmount)}% of target</div>
          </div>
          <div className="flex justify-end gap-2"><Button onClick={() => setDetail(null)}>Close</Button>{canCreate && goal.status !== 'Cancelled' && <Button variant="primary" onClick={() => openForm('interaction', goal.goalId)}>Log Goal Discussion</Button>}</div>
        </div>
      </Modal>
    })()}
    {showAllInteractions && (
      <Modal title="All Interactions" onClose={() => setShowAllInteractions(false)} wide centered viewport>
        <div className="space-y-0">
          {(interactions.data?.items ?? []).map(item => <button key={item.interactionId} type="button" onClick={() => { setShowAllInteractions(false); setComplaintUpdateError(''); setDetail({ kind: 'interaction', id: item.interactionId }) }} className="w-full border-b border-line-soft py-2.5 text-left transition-colors hover:bg-panel-2/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan last:border-0">
            <div className="flex justify-between gap-2"><strong className="text-[13px] font-medium text-fg">{item.type}</strong><Badge tone={item.outcome === 'Resolved' ? 'signal' : item.outcome === 'Escalated' ? 'danger' : 'amber'}>{item.outcome}</Badge></div>
            <div className="mt-1 font-mono text-[10px] text-fg-faint">{item.channel} · {dateText(item.createdAt)}</div>
            <p className="mt-1 text-xs text-fg-dim whitespace-pre-line break-words">{item.notes}</p>
            {item.type === 'Complaint' && <div className="mt-2"><ComplaintStageFlow status={item.complaintStatus ?? 'Open'} compact /></div>}
          </button>)}
        </div>
      </Modal>
    )}

    {showAllTasks && (() => {
      const ongoing = sortOngoingTasks((tasks.data?.items ?? []).filter(task =>
        task.status !== 'Done' && ongoingTaskPriorities.includes(task.priority as OngoingTaskPriority),
      ), ongoingTaskSort)
      const done = sortCompletedTasks((tasks.data?.items ?? []).filter(task => task.status === 'Done'))
      const renderTask = (task: TaskRecord) => (
        <button key={task.taskId} type="button" onClick={() => { setShowAllTasks(false); setTaskUpdateError(''); setComplaintUpdateError(''); setDetail({ kind: 'task', id: task.taskId }) }} className="w-full border-b border-line-soft py-2.5 text-left transition-colors hover:bg-panel-2/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber last:border-0">
          <div className="flex items-start justify-between gap-2"><TaskCardTitle task={task} /><TaskStatusBadge task={task} /></div>
          <div className="mt-1 font-mono text-[10px] text-fg-faint">Due {formatDateOnly(task.dueDate)} · Created {dateText(task.createdAt)} · {priorityLabel(task.priority)} priority</div>
          {task.interactionType === 'Complaint' && <div className="mt-2"><ComplaintStageFlow status={task.complaintStatus ?? 'Open'} compact /></div>}
          <div className="mt-1 text-right font-mono text-[9px] text-fg-faint">ID {task.taskId}</div>
        </button>
      )
      return <Modal title="All Tasks" onClose={() => setShowAllTasks(false)} wide centered viewport>
        <div className="space-y-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft py-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Ongoing</div>
            <div className="flex flex-wrap items-center gap-3">
              <fieldset aria-label="Filter ongoing tasks by priority" className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-fg-dim">
                <legend className="sr-only">Priority</legend>
                <span aria-hidden="true">Priority</span>
                {(['High', 'Med', 'Low'] as const).map(priority => <label key={priority} className="flex items-center gap-1.5 normal-case tracking-normal cursor-pointer">
                  <input type="checkbox" checked={ongoingTaskPriorities.includes(priority)} onChange={event => setOngoingTaskPriorities(current => event.target.checked ? [...current, priority] : current.filter(value => value !== priority))} className="accent-signal" />
                  <span>{priority === 'Med' ? 'Medium' : priority}</span>
                </label>)}
              </fieldset>
              <label className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-fg-dim">
                <span>Due date</span>
                <Select aria-label="Sort ongoing tasks" value={ongoingTaskSort} onChange={event => setOngoingTaskSort(event.target.value as OngoingTaskSort)} className="text-[11px] normal-case tracking-normal">
                  <option value="nearest">Nearest</option>
                  <option value="furthest">Furthest</option>
                </Select>
              </label>
            </div>
          </div>
          {ongoing.length ? ongoing.map(renderTask) : <p className="py-3 text-xs text-fg-faint">No ongoing tasks.</p>}
          {done.length > 0 && <><div className="pb-1 pt-6 font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line-soft">Completed</div>{done.map(renderTask)}</>}
        </div>
      </Modal>
    })()}

    {detail?.kind === 'interaction' && (() => {
      const item = interactions.data?.items.find(record => record.interactionId === detail.id)
      if (!item) return null
      const goal = goalItems.find(record => record.goalId === item.goalId)
      return <Modal title={`Interaction · ${item.type}`} onClose={() => setDetail(null)} wide centered hideClose>
        <div className="space-y-4">
          <button onClick={() => { setDetail(null); setShowAllInteractions(true) }} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer">← All Interactions</button>
          <div className="grid sm:grid-cols-2 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
            <KeyVal k="Channel" v={item.channel} mono={false} />
            <KeyVal k="Outcome" v={item.outcome} mono={false} />
            <KeyVal k="Date" v={dateText(item.createdAt)} />
            {item.goalId && <KeyVal k="Linked Goal" v={goal?.goalName ?? item.goalId} mono={false} />}
          </div>
          {item.type === 'Complaint' && <ComplaintStageFlow status={item.complaintStatus ?? 'Open'} />}
          <div><h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Notes</h3><p className="mt-1 whitespace-pre-line break-words text-sm text-fg-dim">{item.notes}</p></div>
          <div className="flex justify-end"><Button onClick={() => setDetail(null)}>Close</Button></div>
        </div>
      </Modal>
    })()}
    {detail?.kind === 'task' && (() => {
      const task = tasks.data?.items.find(item => item.taskId === detail.id)
      if (!task) return null
      const linkedInteraction = task.interactionId && task.interactionType === 'Complaint'
        ? { interactionId: task.interactionId, complaintStatus: task.complaintStatus }
        : undefined
      return <Modal title="Task Details" onClose={() => !taskUpdating && setDetail(null)} centered hideClose>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-x-6 border border-line-soft bg-panel-2 px-4 py-1">
            <KeyVal k="Status" v={task.status} mono={false} />
            <KeyVal k="Priority" v={priorityLabel(task.priority)} mono={false} />
            <KeyVal k="Due Date" v={formatDateOnly(task.dueDate)} />
          </div>
          <div><h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Notes</h3><p className="mt-1 whitespace-pre-line break-words text-sm text-fg-dim">{task.notes || 'No notes recorded.'}</p></div>
          {linkedInteraction && <ComplaintLifecycleControls interaction={linkedInteraction} canUpdate={canCreate} busy={complaintUpdating} error={complaintUpdateError} onRequest={change => setComplaintChange(change)} />}
          {taskUpdateError && <p role="alert" className="text-sm text-danger">{taskUpdateError}</p>}
          <div className="flex justify-end gap-2"><Button onClick={() => setDetail(null)} disabled={taskUpdating || complaintUpdating}>Close</Button>{canCreate && !linkedInteraction && task.status !== 'Done' && <Button variant="primary" onClick={() => isChurnTask(task) ? (setDetail(null), setCompletingChurn(task)) : updateTaskStatus('Done')} disabled={taskUpdating}>{taskUpdating ? 'Saving…' : 'Complete Task'}</Button>}</div>
        </div>
      </Modal>
    })()}
    {completingChurn && <ChurnTaskCompleteModal task={{ taskId: completingChurn.taskId, clientId, notes: completingChurn.notes }} clientName={clientName}
      onClose={() => setCompletingChurn(null)} onDone={() => { setCompletingChurn(null); refresh(...REFRESH_AFTER.interaction) }} />}
    {complaintChange && <ConfirmDialog
      title={`${complaintChange.resume ? 'Resume Investigation' : complaintChange.nextStatus === 'Closed' ? 'Close Complaint' : complaintChange.nextStatus === 'Resolved' ? 'Mark Complaint Resolved' : 'Start Investigation'}`}
      message={complaintChange.resume
        ? <>Resume investigation from <strong>Resolved</strong> to <strong>Investigating</strong>? The interaction outcome will return to Follow-up Required.</>
        : <>Advance the complaint to <strong>{complaintChange.nextStatus}</strong>?{complaintChange.nextStatus === 'Closed' && ' Its interaction outcome will be Resolved and all linked open tasks will be completed.'}</>}
      confirmLabel={complaintChange.resume ? 'Resume Investigation' : complaintChange.nextStatus === 'Closed' ? 'Mark as Closed' : complaintChange.nextStatus === 'Resolved' ? 'Mark as Resolved' : 'Start Investigation'}
      onClose={() => setComplaintChange(null)}
      onConfirm={() => { void updateComplaintStatus() }}
    />}
    {form && <Modal title={form === 'goal' ? 'Create Financial Goal' : form === 'interaction' ? 'Log Interaction' : 'Create Task'} onClose={() => !saving && setForm(null)} wide={form !== 'task'} centered>
      <form className="space-y-4" onSubmit={submit} noValidate>
        {form === 'goal' && <fieldset disabled={saving} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Goal Type"><Select value={goalDraft.goalType} onChange={event => setGoalDraft({ ...goalDraft, goalType: event.target.value })}><option>Property</option><option>Retirement</option><option>Education</option><option>Other</option></Select></Field>
            <Field label="Goal Name"><Input value={goalDraft.goalName} onChange={event => setGoalDraft({ ...goalDraft, goalName: event.target.value })} placeholder="e.g. HDB downpayment" maxLength={120} /></Field>
            <Field label={`Current Amount (${currencyOf(goalDraft.accountId)})`}><Input type="number" min={0} step="0.01" value={goalDraft.currentAmount} onChange={event => setGoalDraft({ ...goalDraft, currentAmount: event.target.value })} /></Field>
            <Field label={`Target Amount (${currencyOf(goalDraft.accountId)})`}><Input type="number" min={0.01} step="0.01" value={goalDraft.targetAmount} onChange={event => setGoalDraft({ ...goalDraft, targetAmount: event.target.value })} /></Field>
            <Field label="Target Date"><Input type="date" value={goalDraft.targetDate} onChange={event => setGoalDraft({ ...goalDraft, targetDate: event.target.value })} /></Field>
            <Field label="Funding Account" hint="optional"><Select value={goalDraft.accountId} onChange={event => setGoalDraft({ ...goalDraft, accountId: event.target.value })}><option value="">Not designated</option>{activeAccounts.map(account => <option key={account.accountId} value={account.accountId}>{account.accountId} · {account.type} · {account.currency}</option>)}</Select></Field>
          </div>
          {accounts.error && <p className="text-xs text-amber">Funding accounts are unavailable; you can still create the goal without linking one.</p>}
        </fieldset>}
        {form === 'interaction' && <fieldset disabled={saving} className="space-y-4">
          <div className="grid grid-cols-3 gap-4">
            <Field label="Type"><Select value={interactionDraft.type} onChange={event => setInteractionDraft({ ...interactionDraft, type: event.target.value })}><option>General Enquiry</option><option>Account Servicing</option><option>Financial Planning/Product Review</option><option>Goal Discussion</option><option>Complaint</option></Select></Field>
            <Field label="Channel"><Select value={interactionDraft.channel} onChange={event => setInteractionDraft({ ...interactionDraft, channel: event.target.value })}><option>Email</option><option>In-Person</option><option>Phone</option><option>Video Call</option></Select></Field>
            <Field label="Outcome"><Select value={interactionDraft.outcome} onChange={event => setInteractionDraft({ ...interactionDraft, outcome: event.target.value })}><option>Resolved</option><option>Follow-up Required</option><option>Escalated</option></Select></Field>
          </div>
          {followUpRequired && interactionDraft.type !== 'Complaint' && <Field label="Follow-up task priority"><Select value={interactionDraft.followUpPriority} onChange={event => setInteractionDraft({ ...interactionDraft, followUpPriority: event.target.value })}><option value="High">High</option><option value="Med">Medium</option><option value="Low">Low</option></Select></Field>}
          {followUpRequired && <Field label="Follow-up task due date"><Input type="date" value={interactionDraft.followUpDueDate} onChange={event => setInteractionDraft({ ...interactionDraft, followUpDueDate: event.target.value })} required /></Field>}
          {interactionDraft.type === 'Goal Discussion' && <section className="border border-line-soft">
            <div className="flex items-center justify-between gap-3 border-b border-line-soft bg-panel-2 px-4 py-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">Goal</span>
              <div className="flex border border-line" role="group" aria-label="Goal option">
                {([['existing', 'Link Existing Goal'], ['new', 'Create New Goal']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={goalMode === value} disabled={value === 'existing' && availableGoals.length === 0} onClick={() => setGoalMode(value)} className={`h-7 px-2.5 border-r border-line last:border-r-0 font-mono text-[10px] uppercase tracking-[0.1em] transition-colors cursor-pointer disabled:opacity-40 ${goalMode === value ? 'bg-signal-dim/60 text-signal font-semibold' : 'bg-panel-2 text-fg-dim hover:text-fg'}`}>{label}</button>)}
              </div>
            </div>
            <div className="space-y-4 p-4">
              {goalMode === 'existing' ? <>
                {availableGoals.length === 0 ? <p className="font-mono text-[11px] text-fg-faint">This client has no active goals yet. Create one instead.</p> : <>
                  <Field label="Goal"><Select aria-label="Goal" value={selectedGoalId} onChange={event => { setSelectedGoalId(event.target.value); setUpdatedAmount('') }}>{availableGoals.map(goal => <option key={goal.goalId} value={goal.goalId}>{goal.goalName} · {goal.status}</option>)}</Select></Field>
                  {linkedGoal && <div className="grid grid-cols-3 gap-x-6 border border-line-soft bg-panel-2 px-4 py-1">
                    <KeyVal k="Allocated to Goal" v={formatMoney(linkedGoal.currentAmount, currencyOf(linkedGoal.accountId))} />
                    <KeyVal k="Target Amount" v={formatMoney(linkedGoal.targetAmount, currencyOf(linkedGoal.accountId))} />
                    <KeyVal k="Progress" v={`${goalProgressPercent(updatedAmount || linkedGoal.currentAmount, linkedGoal.targetAmount)}%`} />
                    <KeyVal k="Target Date" v={dateText(linkedGoal.targetDate)} />
                    <div className="col-span-2"><KeyVal k="Funding Account" v={activeAccounts.find(account => account.accountId === linkedGoal.accountId)?.type ?? (linkedGoal.accountId ? linkedGoal.accountId : 'Not designated')} /></div>
                  </div>}
                  <Field label={`Update Amount Allocated to Goal (${currencyOf(linkedGoal?.accountId)})`} hint="optional"><Input type="number" min={0} step="1000" value={updatedAmount} onChange={event => setUpdatedAmount(event.target.value)} /><span className="mt-1.5 block font-mono text-[10px] text-fg-faint">Enter the client's latest total allocated amount.</span></Field>
                </>}
              </> : <>
                <div className="grid grid-cols-2 items-end gap-4">
                  <Field label="Goal Type"><Select value={discussionGoal.goalType} onChange={event => setDiscussionGoal({ ...discussionGoal, goalType: event.target.value })}><option>Property</option><option>Retirement</option><option>Education</option><option>Other</option></Select></Field>
                  <Field label="Goal Name"><Input value={discussionGoal.goalName} onChange={event => setDiscussionGoal({ ...discussionGoal, goalName: event.target.value })} placeholder="e.g. HDB downpayment" maxLength={120} /></Field>
                  <Field label="Funding Account" hint="optional"><Select value={discussionGoal.accountId} onChange={event => setDiscussionGoal({ ...discussionGoal, accountId: event.target.value })}><option value="">Not designated</option>{activeAccounts.map(account => <option key={account.accountId} value={account.accountId}>{account.accountId} · {account.type} · {account.currency}</option>)}</Select></Field>
                  <Field label={`Amount Allocated to Goal (${currencyOf(discussionGoal.accountId)})`}><Input type="number" min={0} step="1000" value={discussionGoal.currentAmount} onChange={event => setDiscussionGoal({ ...discussionGoal, currentAmount: event.target.value })} /></Field>
                  <Field label={`Target Amount (${currencyOf(discussionGoal.accountId)})`}><Input type="number" min={0.01} step="1000" value={discussionGoal.targetAmount} onChange={event => setDiscussionGoal({ ...discussionGoal, targetAmount: event.target.value })} /></Field>
                  <Field label="Target Date"><Input type="date" value={discussionGoal.targetDate} onChange={event => setDiscussionGoal({ ...discussionGoal, targetDate: event.target.value })} /></Field>
                </div>
                {Number(discussionGoal.targetAmount) > 0 && <div className="flex items-center justify-between font-mono text-[11px]"><span className="uppercase tracking-[0.12em] text-fg-faint">Progress</span><span className="text-violet">{goalProgressPercent(discussionGoal.currentAmount, discussionGoal.targetAmount)}%</span></div>}
              </>}
            </div>
          </section>}
          <Field label="Notes"><Textarea rows={3} value={interactionDraft.notes} onChange={event => setInteractionDraft({ ...interactionDraft, notes: event.target.value })} required maxLength={2000} autoFocus placeholder="Summary of the interaction…" /></Field>
          {followUpRequired && <div className="font-mono text-[11px] text-amber border border-amber/40 bg-amber-dim/40 px-3 py-2">{interactionDraft.type === 'Complaint' ? 'A high-priority follow-up task will be created and assigned to you.' : `A follow-up task with ${priorityLabel(interactionDraft.followUpPriority).toLowerCase()} priority will be created and assigned to you.`}</div>}
        </fieldset>}
        {form === 'task' && <fieldset disabled={saving} className="space-y-4">
          <Field label="Due Date"><Input type="date" value={taskDraft.dueDate} onChange={event => setTaskDraft({ ...taskDraft, dueDate: event.target.value })} required /></Field>
          <Field label="Priority"><Select value={taskDraft.priority} onChange={event => setTaskDraft({ ...taskDraft, priority: event.target.value })}><option>Low</option><option value="Med">Medium</option><option>High</option></Select></Field>
          <Field label="Notes"><Textarea rows={4} value={taskDraft.notes} onChange={event => setTaskDraft({ ...taskDraft, notes: event.target.value })} required maxLength={2000} placeholder="What needs to be followed up?" /></Field>
        </fieldset>}
        {saveError && <p role="alert" className="text-sm text-danger">{saveError}</p>}
        <div className="flex justify-end gap-2"><Button type="button" onClick={() => setForm(null)} disabled={saving}>Cancel</Button><Button type="submit" variant="primary" disabled={saving || (form === 'goal' && !isValidGoal(goalDraft)) || (form === 'interaction' && !isValidInteraction(interactionDraft, goalMode, discussionGoal, linkedGoal, updatedAmount)) || (form === 'task' && !isValidTask(taskDraft))}>{saving ? 'Saving…' : form === 'goal' ? 'Create Goal' : form === 'interaction' ? 'Log Interaction' : 'Create Task'}</Button></div>
      </form>
    </Modal>}
  </>
}

function ComplaintStageFlow({ status, compact = false }: { status: string; compact?: boolean }) {
  return <SharedComplaintStageFlow status={status} compact={compact} />
}

function ComplaintLifecycleControls({ interaction, canUpdate, busy, error, onRequest }: {
  interaction: Pick<InteractionRecord, 'interactionId' | 'complaintStatus'>
  canUpdate: boolean
  busy: boolean
  error: string
  onRequest: (change: ComplaintChange) => void
}) {
  return <SharedComplaintLifecycleControls interaction={interaction} canUpdate={canUpdate} busy={busy} error={error} onRequest={onRequest} />
}

function WorkspaceList({ loading, error, empty, onRetry, children }: { loading: boolean; error: string; empty: string; onRetry: () => void; children: React.ReactNode }) {
  if (loading) return <p role="status" className="p-4 text-xs text-fg-dim">Loading…</p>
  if (error) return <div className="p-4 space-y-2"><p role="alert" className="text-xs text-danger">{error}</p><Button size="sm" onClick={onRetry}>Retry</Button></div>
  return <div className="max-h-96 overflow-y-auto p-4">{Children.count(children) ? children : <p className="text-xs text-fg-faint">{empty}</p>}</div>
}

function defaultTaskDate() {
  const date = new Date()
  date.setDate(date.getDate() + 2)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

type GoalDraft = { goalType: string; goalName: string; currentAmount: string; targetAmount: string; targetDate: string; accountId: string }
type InteractionDraft = { type: string; channel: string; outcome: string; notes: string; followUpPriority: string; followUpDueDate: string }
type TaskDraft = { dueDate: string; priority: string; notes: string }

function initialGoalDraft(): GoalDraft {
  const target = new Date()
  target.setDate(target.getDate() + 730)
  return { goalType: 'Property', goalName: '', currentAmount: '0', targetAmount: '', targetDate: target.toISOString().slice(0, 10), accountId: '' }
}

function initialInteractionDraft(): InteractionDraft {
  return { type: 'General Enquiry', channel: 'Phone', outcome: 'Resolved', notes: '', followUpPriority: 'Med', followUpDueDate: '' }
}

function initialTaskDraft(): TaskDraft {
  return { dueDate: defaultTaskDate(), priority: 'Med', notes: '' }
}

function createIdempotencyKeys() {
  return { goal: crypto.randomUUID(), interaction: crypto.randomUUID(), task: crypto.randomUUID() }
}

function goalPayload(goal: GoalDraft) {
  return {
    goalType: goal.goalType, goalName: goal.goalName.trim(), currentAmount: goal.currentAmount,
    targetAmount: goal.targetAmount, targetDate: goal.targetDate, accountId: goal.accountId || null,
  }
}

function isValidGoal(goal: GoalDraft) {
  return Boolean(goal.goalName.trim() && Number.isFinite(Number(goal.currentAmount)) && Number(goal.currentAmount) >= 0
    && Number.isFinite(Number(goal.targetAmount)) && Number(goal.targetAmount) > 0 && goal.targetDate)
}

function isValidInteraction(interaction: InteractionDraft, goalMode: 'existing' | 'new', goal: GoalDraft, linkedGoal?: GoalRecord, updatedAmount = '') {
  if (!interaction.notes.trim()) return false
  if (needsFollowUpTask(interaction) && !interaction.followUpDueDate) return false
  if (interaction.type !== 'Goal Discussion') return true
  return goalMode === 'existing'
    ? Boolean(linkedGoal) && (!updatedAmount.trim() || (Number.isFinite(Number(updatedAmount)) && Number(updatedAmount) >= 0))
    : isValidGoal(goal)
}

function isValidTask(task: TaskDraft) {
  return Boolean(task.dueDate && task.notes.trim() && ['Low', 'Med', 'High'].includes(task.priority))
}

function goalProgressPercent(currentAmount: string, targetAmount: string) {
  const current = Number(currentAmount)
  const target = Number(targetAmount)
  return Math.min(100, Math.max(0, target > 0 ? current / target * 100 : 0)).toFixed(0)
}

function fmtTxnDate(d: string) {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

function SnapshotTransactionsCard({ clientId, snapshotApi = getSnapshot }: { clientId: string; snapshotApi?: typeof getSnapshot }) {
  const [state, setState] = useState<any>(RECENT_LOADING)
  const [showAll, setShowAll] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    setState(RECENT_LOADING)
    const controller = new AbortController()
    loadRecentTransactions(snapshotApi, clientId, { signal: controller.signal }).then(next => { if (next) setState(next) })
    return () => controller.abort()
  }, [clientId, snapshotApi, revision])
  const view = recentTransactionsView(state)
  const viewAll = <button onClick={() => setShowAll(true)} className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer mt-1">View All Transactions →</button>
  return (
    <>
      <DashCard title="Transactions">
        {view.loading ? (
          <div className="font-mono text-[11px] text-fg-faint">Loading…</div>
        ) : view.error ? (
          <div className="space-y-2">
            <div role="alert" className="font-mono text-[11px] text-danger">{state.message}</div>
            <div className="flex items-center gap-4">
              <button onClick={() => setRevision(r => r + 1)} className="font-mono text-[10px] text-fg-dim hover:text-fg uppercase tracking-[0.12em] cursor-pointer">Retry →</button>
              {viewAll}
            </div>
          </div>
        ) : view.empty ? (
          <div className="font-mono text-[11px] text-fg-faint">No transactions</div>
        ) : (
          <div className="space-y-3">
            {state.items.map((t: any) => (
              <div key={t.transactionId} className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="font-mono text-[12px] text-fg">{t.transactionType}</div>
                  <div className="font-mono text-[10px] text-fg-faint">{fmtTxnDate(t.date)}</div>
                </div>
                <span className={`tnum font-mono text-[12px] shrink-0 ${t.transactionType === 'Deposit' ? 'text-signal' : 'text-danger'}`}>{t.transactionType === 'Deposit' ? '+' : '-'}{Number(t.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            ))}
            {viewAll}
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

type CaseSummaryState =
  | { phase: 'loading' }
  | { phase: 'queued' }
  | { phase: 'ready'; insightId: string; summary: string[]; generatedAt: string; modelVersion: string }
  | { phase: 'failed' }
  | { phase: 'slow' }
  | { phase: 'error' }

// While a summary is being generated the card asks again this often, and gives up waiting after the limit.
const SUMMARY_POLL_MS = 5000
const SUMMARY_WAIT_MS = 120000

function CaseSummaryCard({ clientId }: { clientId: string }) {
  const [state, setState] = useState<CaseSummaryState>({ phase: 'loading' })
  const [showModal, setShowModal] = useState(false)
  const [revision, setRevision] = useState(0)
  // Set by Retry for the next load only, so a later Refresh does not queue another summary.
  const retryNext = useRef(false)

  useEffect(() => {
    setState({ phase: 'loading' })
    const controller = new AbortController()
    const startedAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = (retry: boolean) => {
      interactionApi.getCaseSummary(clientId, { signal: controller.signal, retry })
        .then((res: any) => {
          if (controller.signal.aborted) return
          if (res?.status === 'failed') {
            setState({ phase: 'failed' })
          } else if (res?.status === 'queued') {
            if (Date.now() - startedAt >= SUMMARY_WAIT_MS) {
              setState({ phase: 'slow' })
              return
            }
            setState({ phase: 'queued' })
            timer = setTimeout(() => load(false), SUMMARY_POLL_MS)
          } else {
            setState({
              phase: 'ready',
              insightId: res.insightId,
              summary: (res.summary as string).split('\n').filter(Boolean),
              generatedAt: res.generatedAt,
              modelVersion: res.modelVersion,
            })
          }
        })
        .catch(() => { if (!controller.signal.aborted) setState({ phase: 'error' }) })
    }
    const retry = retryNext.current
    retryNext.current = false
    load(retry)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [clientId, revision])

  const fmtTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore' })

  return (
    <>
      <DashCard title="Case Summary" tone="violet" onClick={state.phase === 'ready' ? () => setShowModal(true) : undefined}>
        {state.phase === 'loading' && <div className="font-mono text-[11px] text-fg-faint">Loading…</div>}
        {state.phase === 'queued' && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 font-mono text-[11px] text-violet"><span className="inline-block h-1.5 w-1.5 animate-pulse bg-violet" /> Generating AI case summary…</div>
          </div>
        )}
        {state.phase === 'slow' && (
          <div className="space-y-2">
            <div className="font-mono text-[11px] text-fg-dim">Taking longer than expected.</div>
            <button onClick={() => setRevision(r => r + 1)} className="font-mono text-[10px] text-fg-dim hover:text-fg uppercase tracking-[0.12em] cursor-pointer">Refresh →</button>
          </div>
        )}
        {state.phase === 'failed' && (
          <div className="space-y-2">
            <div className="font-mono text-[11px] text-danger">The summary could not be generated.</div>
            <button onClick={() => { retryNext.current = true; setRevision(r => r + 1) }} className="font-mono text-[10px] text-fg-dim hover:text-fg uppercase tracking-[0.12em] cursor-pointer">Retry →</button>
          </div>
        )}
        {state.phase === 'error' && (
          <div className="space-y-2">
            <div className="font-mono text-[11px] text-danger">Unable to load summary.</div>
            <button onClick={() => { retryNext.current = true; setRevision(r => r + 1) }} className="font-mono text-[10px] text-fg-dim hover:text-fg uppercase tracking-[0.12em] cursor-pointer">Retry →</button>
          </div>
        )}
        {state.phase === 'ready' && (
          <div className="space-y-2">
            <p className="text-[13px] text-fg-dim leading-relaxed line-clamp-3">{state.summary.join(' ')}</p>
            <div className="font-mono text-[10px] text-fg-faint">Generated {fmtTime(state.generatedAt)}</div>
          </div>
        )}
      </DashCard>
      {showModal && state.phase === 'ready' && (
        <Modal title="Case Summary" onClose={() => setShowModal(false)} wide centered viewport hideClose>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.12em]">
              <span className="flex items-center gap-2 text-violet"><span className="w-1.5 h-1.5 rounded-full bg-violet" /> AI-generated client insight</span>
              <span className="normal-case tracking-normal text-fg-faint">{state.insightId}</span>
            </div>
            <ul className="space-y-2.5">
              {state.summary.map((line, i) => (
                <li key={i} className="text-[14px] text-fg leading-relaxed flex gap-2"><span className="text-fg-faint">▸</span>{line}</li>
              ))}
            </ul>
            <div className="grid sm:grid-cols-2 gap-x-8 border-t border-line-soft pt-3">
              <KeyVal k="Generated At" v={fmtTime(state.generatedAt)} />
              <KeyVal k="Model Version" v={state.modelVersion} />
            </div>
            <div className="flex justify-end"><Button onClick={() => setShowModal(false)}>Close</Button></div>
          </div>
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

function Profile({ clientId, agent, api, snapshotApi, onBack, onRetry, backLabel, onViewChurnDetails }: { clientId: string; agent: Agent; api: typeof clientApi; snapshotApi?: typeof getSnapshot; onBack: () => void; onRetry: () => void; backLabel: string; onViewChurnDetails?: (clientId: string) => void }) {
  const load = useCallback((signal: AbortSignal) => api.getClient(clientId, { signal }), [api, clientId])
  const { data: client, error, loading } = useClientResource<ClientProfile>(load)
  // IDT-78: this client's churn risk from scoring-service (Agents for their own clients, Admins any).
  const { state: risk } = useClientRisk(clientId)
  const [showDetails, setShowDetails] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deactivating, setDeactivating] = useState(false)
  const [reactivating, setReactivating] = useState(false)
  const [assignedAgentName, setAssignedAgentName] = useState<string | null>(null)
  // Hidden for other roles and states; the API enforces the same rules.
  const canEdit = canManageClient(agent, client)
  const isAgent = agent.role === 'agent'
  const canReactivate = canReactivateClient(agent, client)
  useEffect(() => {
    if (isAgent || !client) return
    let cancelled = false
    userApi.listAllAgents()
      .then((items: { userId: string; firstName: string; lastName: string }[]) => {
        if (cancelled) return
        const found = items.find(u => u.userId === client.assignedAgentId)
        if (found) setAssignedAgentName(`${found.firstName} ${found.lastName}`)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [isAgent, client?.assignedAgentId])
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
      <Panel title={client.clientId} right={<div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setShowDetails(true)}>View Full Details</Button>{canEdit && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>}{canEdit && <Button size="sm" variant="danger" onClick={() => setDeactivating(true)}>Deactivate</Button>}{canReactivate && <Button size="sm" variant="primary" onClick={() => setReactivating(true)}>Reactivate</Button>}</div>}>
        <div className="p-5">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 shrink-0 border border-line bg-panel-2 flex items-center justify-center font-mono text-xl font-semibold text-signal">{initials}</div>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-2xl font-mono font-semibold text-fg break-words">{client.fullName}</h1>
                  <div className="font-mono text-[11px] text-fg-dim mt-1">{agent.role === 'agent' ? `Relationship agent: ${agent.name}` : `Assigned agent: ${assignedAgentName ? `${assignedAgentName} (${client.assignedAgentId})` : client.assignedAgentId}`} · onboarded {dateText(client.createdAt)}</div>
                </div>
                {/* Sits on the right of the header; contents are left-aligned within it */}
                <div className="flex flex-col items-start gap-1.5">
                  <div className="flex flex-wrap gap-2"><Status status={client.status} /><Badge tone={client.verificationStatus === 'Verified' ? 'signal' : client.verificationStatus === 'Rejected' ? 'danger' : 'amber'}>{client.verificationStatus}</Badge></div>
                  <ClientRiskSummary state={risk} onViewDetails={onViewChurnDetails ? () => onViewChurnDetails(client.clientId) : undefined} />
                </div>
              </div>
              {client.status === 'Deactivated' && client.deactivationReason && <p className="mt-2 text-xs text-fg-dim break-words whitespace-pre-line"><span className="font-mono uppercase tracking-[0.12em] text-fg-faint">Deactivation reason · </span>{client.deactivationReason}</p>}
            </div>
          </div>
          <div className="mt-4"><Details client={client} personalOnly /></div>
        </div>
      </Panel>
      <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
        <ClientWorkspace clientId={client.clientId} clientName={client.fullName} canCreate={isAgent && client.status === 'Active'} />
        <ClientAccounts key={`${agent.id}:${client.clientId}`} client={client} agent={agent} api={api} />
        <SnapshotTransactionsCard clientId={client.clientId} snapshotApi={snapshotApi} />
        <CaseSummaryCard clientId={client.clientId} />
      </div>
      {deactivating && <ReasonDialog title="Deactivate client" confirmLabel="Deactivate client"
        explanation={<>{client.fullName} will be removed from your active client list. The profile, accounts and history are kept for records; nothing is deleted.</>}
        onConfirm={reason => api.deactivateClient(client.clientId, reason)}
        onDone={() => { setDeactivating(false); onRetry() }} onClose={() => setDeactivating(false)} />}
      {reactivating && <ReactivateDialog client={client} api={api}
        onDone={() => { setReactivating(false); onRetry() }} onClose={() => setReactivating(false)} />}
      {showDetails && <Modal title={`Client Details · ${client.fullName}`} onClose={() => setShowDetails(false)} wide centered viewport>
        <Details client={client} />
        <div className="flex justify-end gap-2 mt-4"><Button onClick={() => setShowDetails(false)}>Close</Button>{canEdit && <Button variant="primary" onClick={() => { setShowDetails(false); setEditing(true) }}>Edit</Button>}</div>
      </Modal>}
    </>}
  </div>
}

type ReactivateAgent = { userId: string; firstName: string; lastName: string }

// Admin only. The client goes back to its previous agent unless the Admin picks another active Agent.
// The API checks the agent again, so the list is only a convenience.
function ReactivateDialog({ client, api, users = userApi, onDone, onClose }: { client: ClientProfile; api: typeof clientApi; users?: typeof userApi; onDone: () => void; onClose: () => void }) {
  const [agents, setAgents] = useState<ReactivateAgent[] | null>(null)
  const [agentsError, setAgentsError] = useState(false)
  const [choice, setChoice] = useState('')
  useEffect(() => {
    let cancelled = false
    users.listAllAgents('Active')
      .then((items: ReactivateAgent[]) => { if (!cancelled) setAgents(items) })
      .catch(() => { if (!cancelled) setAgentsError(true) })
    return () => { cancelled = true }
  }, [users])
  const name = (user: ReactivateAgent) => `${user.firstName} ${user.lastName}`
  const previous = agents?.find(user => user.userId === client.assignedAgentId)
  // Once the list has loaded without the previous agent, they have left or been disabled.
  const previousGone = agents !== null && !previous

  return <ReasonDialog title="Reactivate client" confirmLabel="Reactivate client" tone="primary"
    ready={!previousGone || choice !== ''}
    forbiddenMessage="Only an Admin can reactivate a client."
    notFoundMessage="This client could not be found."
    unavailableMessage="Reactivation could not be confirmed. Reload the client and check before trying again."
    explanation={<>{client.fullName} will become Active again and return to the assigned agent's client list. Closed accounts stay closed.</>}
    onConfirm={reason => api.reactivateClient(client.clientId, reason, choice || undefined)}
    onDone={onDone} onClose={onClose}>
    {busy => <Field label="Assigned agent" hint={agentsError ? 'Active agents could not be loaded. The client will return to their previous agent.' : previousGone ? 'The previous agent is no longer active. Choose an agent.' : undefined}>
      <Select name="assignedAgentId" value={choice} disabled={busy || agents === null} onChange={event => setChoice(event.target.value)}>
        {previousGone
          ? <option value="" disabled>Choose an agent…</option>
          : <option value="">Previous agent · {previous ? name(previous) : client.assignedAgentId}</option>}
        {agents?.filter(user => user.userId !== client.assignedAgentId).map(user => <option key={user.userId} value={user.userId}>{name(user)}</option>)}
      </Select>
    </Field>}
  </ReasonDialog>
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
