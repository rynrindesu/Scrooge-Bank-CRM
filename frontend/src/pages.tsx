<<<<<<< HEAD
import { canViewClient } from './client-access.js'
=======
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
import React, { useEffect, useMemo, useState } from 'react'
import { useStore, type IngestionBatch, fmtMoney, fmtDate, fmtTime, userName, RISK_ANALYSIS_DURATION_MS, COMPLAINT_STATUSES, type ComplaintStatus, type Account, type TaskCompletionResult, type UpdateClientResult, validateClientField, singaporeLocation, GENDER_OPTIONS, type ClientFieldKey, needsFollowUpTask, EXTRACTION_THRESHOLD, type OnboardingJob, type OnboardingJobStatus, goalProgress, type GoalDiscussionInput, type ClientGoal, type InteractionInput, type AuditEntry, type Client, type Role, type RiskLevel, type Task, type Interaction, type Transaction, type User } from './store'
import { Panel, Button, Field, Input, Checkbox, Select, Textarea, Badge, Modal, Drawer, ConfirmDialog, Empty, KeyVal, Toast } from './ui'

<<<<<<< HEAD
/* Scope helper: Agent visibility follows original creation, not reassignment. */
=======
/* Scope helper: agents see only their own clients */
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
function useVisibleClients() {
  const { state, currentUser } = useStore()
  return useMemo(() => {
    if (!currentUser) return []
<<<<<<< HEAD
    return state.clients.filter((c) => canViewClient(currentUser, c))
=======
    if (currentUser.role === 'agent') return state.clients.filter((c) => c.agentId === currentUser.id)
    return state.clients
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
  }, [state.clients, currentUser])
}

type Tone = 'signal' | 'amber' | 'danger' | 'neutral' | 'cyan' | 'violet'
const verifyTone = (s: Client['verificationStatus']): Tone => (s === 'Verified' ? 'signal' : s === 'Rejected' ? 'danger' : 'amber')
const riskTone = (l: RiskLevel): Tone => (l === 'High' ? 'danger' : l === 'Med' ? 'amber' : l === 'Unscored' ? 'neutral' : 'signal')
const riskLabel = (l: RiskLevel) => (l === 'Med' ? 'Medium' : l)
// Unscored clients have no score, so show a dash instead of a number
const riskScoreText = (score: number | null) => (score === null ? '—' : (score * 100).toFixed(0))
const basedOnText = (count: number) => `Based on ${count} active account${count === 1 ? '' : 's'}`
const iTone = (t: string): Tone => (t === 'Complaint' ? 'danger' : t === 'Goal Discussion' ? 'violet' : 'cyan')
const oTone = (o: string): Tone => (o === 'Resolved' ? 'signal' : o === 'Escalated' ? 'danger' : 'amber')
const complaintTone = (s: ComplaintStatus): Tone => (s === 'Open' ? 'danger' : s === 'Investigating' ? 'amber' : s === 'Resolved' ? 'signal' : 'neutral')
const COMPLAINT_NEXT_ACTION: Record<ComplaintStatus, string | null> = { Open: 'Start Investigation', Investigating: 'Mark Resolved', Resolved: 'Close Complaint', Closed: null }
const accountTone = (s: Account['status']): Tone => (s === 'Active' ? 'signal' : s === 'Pending' ? 'amber' : s === 'Closed' ? 'danger' : 'neutral')
const pTone = (p: string): Tone => (p === 'High' ? 'danger' : p === 'Med' ? 'amber' : 'neutral')
const sTone = (s: Task['status']): Tone => (s === 'Done' ? 'signal' : s === 'In-Progress' ? 'cyan' : 'amber')

// Static class maps — Tailwind v4 only generates classes that appear as literals
const TEXT: Record<string, string> = { signal: 'text-signal', amber: 'text-amber', danger: 'text-danger', cyan: 'text-cyan', violet: 'text-violet', fg: 'text-fg', neutral: 'text-fg-dim' }
const BG: Record<string, string> = { signal: 'bg-signal', amber: 'bg-amber', danger: 'bg-danger', cyan: 'bg-cyan', violet: 'bg-violet' }

/* ================================================================== *
 * DASHBOARD
 * ================================================================== */
export function Dashboard({ go, onReviewJob }: { go: (v: string) => void; onReviewJob?: (jobId: string) => void }) {
  const { state, currentUser, discardOnboardingJob } = useStore()
  const [discardJob, setDiscardJob] = useState<OnboardingJob | null>(null)
  const myJobs = state.onboardingJobs.filter((job) => job.createdBy === currentUser?.id)
  const pendingJobs = myJobs.filter((job) => job.status === 'ManualReview' || job.status === 'ExtractionReady').sort((a, b) => +new Date(b.extractedAt ?? b.createdAt) - +new Date(a.extractedAt ?? a.createdAt))
  const processingJobs = myJobs.filter((job) => job.status === 'Open' || job.status === 'ExtractionPending').length
  const clients = useVisibleClients()
  const isAgent = currentUser?.role === 'agent'
  const myTasks = state.tasks.filter((t) => (isAgent ? t.assignedAgentId === currentUser?.id : true) && t.status !== 'Done')
  const highRisk = state.risk.filter((r) => r.riskLevel === 'High' && clients.some((c) => c.id === r.clientId))
  const agents = state.users.filter((user) => user.role === 'agent')
  const admins = state.users.filter((user) => user.role === 'admin')
  const isRootAdmin = currentUser?.role === 'root_admin'
  const stats = isAgent
    ? [
        { k: 'My Clients', v: clients.length, sub: `${clients.filter((c) => c.status === 'Active').length} active`, tone: 'cyan' as const, to: 'clients' },
        { k: 'Open Tasks', v: myTasks.length, sub: `${myTasks.filter((t) => t.priority === 'High').length} high priority`, tone: 'amber' as const, to: 'tasks' },
        { k: 'High Churn Risk', v: highRisk.length, sub: 'needs outreach', tone: 'danger' as const, to: 'risk' },
      ]
    : [
        { k: 'Total Clients', v: clients.length, sub: `${clients.filter((c) => c.status === 'Active').length} active`, tone: 'cyan' as const, to: 'clients' },
        { k: 'Total Agents', v: agents.length, sub: `${agents.filter((agent) => agent.status === 'active').length} active`, tone: 'signal' as const, to: 'users' },
        // Root admin only — admins cannot see or manage other admins
        ...(isRootAdmin ? [{ k: 'Total Admins', v: admins.length, sub: `${admins.filter((admin) => admin.status === 'active').length} active`, tone: 'violet' as const, to: 'admins' }] : []),
        { k: 'High Risk Watchlist', v: highRisk.length, sub: 'clients need attention', tone: 'danger' as const, to: 'risk' },
      ]

  return (
    <div className="enter space-y-4">
      <div className={`grid grid-cols-2 ${stats.length === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-px bg-line border border-line`}>
        {stats.map((s) => (
          <button key={s.k} onClick={() => go(s.to)} className="bg-panel px-4 py-5 text-left hover:bg-panel-2 transition-colors cursor-pointer group">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">{s.k}</div>
            <div className={`mt-2 text-3xl font-mono font-semibold tnum ${TEXT[s.tone] ?? 'text-fg'}`}>{s.v}</div>
            <div className="mt-1 font-mono text-[11px] text-fg-dim group-hover:text-fg">{s.sub}</div>
          </button>
        ))}
      </div>

      {discardJob && (
        <ConfirmDialog
          title={`Discard Onboarding · ${jobDisplayName(discardJob)}`}
          message="Discard this onboarding job? No client will be created and it will be removed from Pending Verification."
          confirmLabel="Discard Onboarding"
          destructive
          onClose={() => setDiscardJob(null)}
          onConfirm={() => { discardOnboardingJob(discardJob.jobId); setDiscardJob(null) }}
        />
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        {isAgent && <Panel title="Client Profile — Pending Verification" right={<Button size="sm" variant="ghost" onClick={() => go('clients')}>Open ▸</Button>}>
          {/* Onboarding jobs (Manual Review / Extraction Ready) waiting for this agent's confirmation */}
          {pendingJobs.length === 0 ? (
            <Empty label={processingJobs ? 'Documents are still being processed' : 'No onboarding awaiting verification'} />
          ) : (
            <ul>
              {pendingJobs.map((job) => (
                <li key={job.jobId} className="flex items-center justify-between gap-3 px-4 py-3 border-b border-line-soft last:border-0">
                  <div className="min-w-0">
                    <div className="text-[13px] text-fg truncate">{jobDisplayName(job)}</div>
                    <div className="font-mono text-[11px] text-fg-faint mt-0.5">
                      <span className={TEXT[onboardingTone(job.status)]}>● {ONBOARDING_STATUS_LABEL[job.status]}</span> · {job.docType}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className={`font-mono text-[13px] tnum ${(job.overallConfidence ?? 0) >= EXTRACTION_THRESHOLD ? 'text-signal' : 'text-amber'}`}>{Math.round((job.overallConfidence ?? 0) * 100)}%</span>
                    <Button size="sm" onClick={() => onReviewJob?.(job.jobId)}>Review ▸</Button>
                    <button onClick={() => setDiscardJob(job)} aria-label={`Discard onboarding for ${jobDisplayName(job)}`} title="Discard onboarding" className="font-mono text-[12px] text-fg-faint hover:text-danger cursor-pointer">✕</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {processingJobs > 0 && pendingJobs.length > 0 && <div className="border-t border-line-soft px-4 py-2 font-mono text-[10px] text-fg-faint">{processingJobs} more document{processingJobs === 1 ? ' is' : 's are'} still being processed.</div>}
        </Panel>}

        <Panel title="High-Risk Watchlist" className={!isAgent ? 'lg:col-span-2' : ''} right={<Button size="sm" variant="ghost" onClick={() => go('risk')}>Open ▸</Button>}>
          {highRisk.length === 0 ? (
            <Empty label="No high-risk clients" />
          ) : (
            <ul>
              {highRisk.map((r) => {
                const c = state.clients.find((x) => x.id === r.clientId)!
                return (
                  <li key={r.clientId} className="px-4 py-3 border-b border-line-soft last:border-0">
                    <div className="flex items-center justify-between">
                      <div className="text-[13px] text-fg">{c.firstName} {c.lastName}</div>
                      <span className="font-mono text-danger text-[13px] tnum">{riskScoreText(r.riskScore)}%</span>
                    </div>
                    <div className="font-mono text-[11px] text-fg-faint mt-0.5">{r.reasons[0]}</div>
                  </li>
                )
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  )
}

/* ================================================================== *
 * FEATURE 1 — USER MANAGEMENT (admin)
 * ================================================================== */
const ACCOUNT_STATUS_LABELS: Record<User['status'], string> = { active: 'Active', disabled: 'Disabled', pending_setup: 'Pending Setup' }

/* Shared filter bar shown above tables — labelled dropdowns, "Clear filters" and a result count */
function FilterBar({ children, active, onClear, shown, total }: { children: React.ReactNode; active: boolean; onClear: () => void; shown: number; total: number }) {
  return (
    <div className="flex flex-wrap items-end gap-3 border-b border-line p-3">
      {children}
      {active && <Button size="sm" variant="ghost" onClick={onClear}>Clear filters</Button>}
      <span className="ml-auto pb-2 font-mono text-[10px] text-fg-faint">Showing {shown} of {total}</span>
    </div>
  )
}

function FilterSelect({ label, width, value, onChange, children }: { label: string; width: string; value: string; onChange: (value: string) => void; children: React.ReactNode }) {
  return (
    <div className={width}>
      <Field label={label}>
        <Select value={value} onChange={(e) => onChange(e.target.value)} className="text-[12px]">{children}</Select>
      </Field>
    </div>
  )
}

const ACCOUNT_STATUS_OPTIONS = (
  <>
    <option value="all">All</option>
    {(Object.keys(ACCOUNT_STATUS_LABELS) as User['status'][]).map((status) => <option key={status} value={status}>{ACCOUNT_STATUS_LABELS[status]}</option>)}
  </>
)

<<<<<<< HEAD
export { AdminsPage, UsersPage } from './AdminsPage.jsx'
=======
export function UsersPage({ onViewAllRisk, onViewChurnDetails }: { onViewAllRisk?: (agentId: string) => void; onViewChurnDetails?: (clientId: string) => void }) {
  const { state, createUser } = useStore()
  const [createState, setCreateState] = useState<null | 'form' | 'success'>(null)
  const [createdAgentEmail, setCreatedAgentEmail] = useState('')
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<'all' | User['status']>('all')
  const agents = state.users.filter((user) => user.role === 'agent')
  const visibleAgents = agents.filter((agent) => statusFilter === 'all' || agent.status === statusFilter)
  const selectedAgent = selectedAgentId ? agents.find((agent) => agent.id === selectedAgentId) : null

  if (selectedAgent) return <AgentOverview agent={selectedAgent} onBack={() => setSelectedAgentId(null)} onViewAllRisk={onViewAllRisk} onViewChurnDetails={onViewChurnDetails} />

  return (
    <div className="enter">
      <Panel
        title={`Agents · ${visibleAgents.length}`}
        right={<Button size="sm" variant="primary" onClick={() => setCreateState('form')}>+ New Agent</Button>}
      >
        <FilterBar active={statusFilter !== 'all'} onClear={() => setStatusFilter('all')} shown={visibleAgents.length} total={agents.length}>
          <FilterSelect label="Account Status" width="w-44" value={statusFilter} onChange={(v) => setStatusFilter(v as 'all' | User['status'])}>{ACCOUNT_STATUS_OPTIONS}</FilterSelect>
        </FilterBar>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] table-fixed text-[13px]">
            {/* Columns are sized to their content and packed left; the arrow column takes the remaining width */}
            <colgroup><col className="w-64" /><col className="w-36" /><col className="w-28" /><col className="w-44" /><col /></colgroup>
            <thead>
              <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
                <th className="text-left font-normal px-4 py-2.5">Agent Name</th>
                <th className="text-left font-normal px-4 py-2.5">Agent ID</th>
                <th className="text-center font-normal px-4 py-2.5">Clients</th>
                <th className="text-left font-normal px-4 py-2.5">Account Status</th>
                <th className="px-4 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {visibleAgents.length === 0 && <tr><td colSpan={5}><Empty label="No agents" /></td></tr>}
              {visibleAgents.map((agent) => {
                const clientCount = state.clients.filter((client) => client.agentId === agent.id).length
                return (
                  <tr key={agent.id} onClick={() => setSelectedAgentId(agent.id)} className="border-b border-line-soft hover:bg-panel-2 cursor-pointer">
                    <td className="px-4 py-3 text-fg">{agent.name}</td>
                    <td className="px-4 py-3 font-mono text-[11px] text-fg-faint">{agent.id}</td>
                    <td className="px-4 py-3 text-center font-mono text-fg-dim tnum">{clientCount}</td>
                    <td className="px-4 py-3"><Badge tone={agent.status === 'active' ? 'signal' : agent.status === 'disabled' ? 'danger' : 'amber'} dot>{agent.status.replace('_', ' ')}</Badge></td>
                    <td className="px-4 py-3 text-right font-mono text-fg-faint">▸</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {createState === 'form' && (
        <Modal title="Create Agent" onClose={() => setCreateState(null)} centered>
          <CreateManagedUserForm submitLabel="Create Agent" roleLabel="agent" onSubmit={({ firstName, lastName, email }) => {
            const baseUsername = `${firstName.charAt(0)}.${lastName}`.toLowerCase().replace(/[^a-z0-9.]/g, '')
            const duplicates = state.users.filter((user) => user.username === baseUsername || user.username.startsWith(`${baseUsername}.`)).length
            const username = duplicates ? `${baseUsername}.${duplicates + 1}` : baseUsername
            createUser({ name: `${firstName.trim()} ${lastName.trim()}`, username, email, role: 'agent', mfaEnabled: false })
            setCreatedAgentEmail(email)
            setCreateState('success')
          }} />
        </Modal>
      )}

      {createState === 'success' && (
        <Modal title="Agent Account Created" onClose={() => setCreateState(null)} centered>
          <div className="space-y-4">
            <div className="border border-signal/40 bg-signal-dim/40 px-4 py-3">
              <div className="font-mono text-[12px] uppercase tracking-[0.12em] text-signal">Agent account created successfully</div>
              <p className="mt-3 text-[13px] leading-relaxed text-fg">Account setup instructions have been sent to {createdAgentEmail}. <br /> The agent will need to complete the setup and create their password before signing in.</p>
            </div>
            <div className="flex justify-end"><Button variant="primary" onClick={() => setCreateState(null)}>Done</Button></div>
          </div>
        </Modal>
      )}
    </div>
  )
}

export function AdminsPage() {
  const { state, createUser } = useStore()
  const [createState, setCreateState] = useState<null | 'form' | 'success'>(null)
  const [createdAdminEmail, setCreatedAdminEmail] = useState('')
  const [selectedAdminId, setSelectedAdminId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [toast, setToast] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | User['status']>('all')
  const admins = state.users.filter((user) => user.role === 'admin')
  const visibleAdmins = admins.filter((admin) => statusFilter === 'all' || admin.status === statusFilter)
  const selectedAdmin = selectedAdminId ? admins.find((admin) => admin.id === selectedAdminId) : null

  if (selectedAdmin) {
    return (
      <AdminOverview
        admin={selectedAdmin}
        onBack={() => setSelectedAdminId(null)}
        onDeleted={(name) => {
          setSelectedAdminId(null)
          setToast(`${name}'s Admin account has been deleted.`)
        }}
      />
    )
  }

  return (
    <div className="enter space-y-4">
      {notice && <div className="flex items-center justify-between border border-signal/40 bg-signal-dim/40 px-3 py-2"><span className="font-mono text-[11px] text-signal">{notice}</span><Button size="sm" variant="ghost" onClick={() => setNotice('')}>Dismiss</Button></div>}
      <Panel title={`Admins · ${visibleAdmins.length}`} right={<Button size="sm" variant="primary" onClick={() => setCreateState('form')}>+ New Admin</Button>}>
        <FilterBar active={statusFilter !== 'all'} onClear={() => setStatusFilter('all')} shown={visibleAdmins.length} total={admins.length}>
          <FilterSelect label="Account Status" width="w-44" value={statusFilter} onChange={(v) => setStatusFilter(v as 'all' | User['status'])}>{ACCOUNT_STATUS_OPTIONS}</FilterSelect>
        </FilterBar>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] table-fixed text-[13px]">
            {/* Columns are sized to their content and packed left; the arrow column takes the remaining width */}
            <colgroup><col className="w-64" /><col className="w-36" /><col className="w-44" /><col /></colgroup>
            <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-4 py-2.5">Admin Name</th><th className="text-left font-normal px-4 py-2.5">Admin ID</th><th className="text-left font-normal px-4 py-2.5">Account Status</th><th className="px-4 py-2.5"></th></tr></thead>
            <tbody>{visibleAdmins.length === 0 && <tr><td colSpan={4}><Empty label="No admins" /></td></tr>}{visibleAdmins.map((admin) => (
              <tr key={admin.id} onClick={() => setSelectedAdminId(admin.id)} className="border-b border-line-soft hover:bg-panel-2 cursor-pointer">
                <td className="px-4 py-3 text-fg">{admin.name}</td>
                <td className="px-4 py-3 font-mono text-[11px] text-fg-faint">{admin.id}</td>
                <td className="px-4 py-3"><Badge tone={admin.status === 'active' ? 'signal' : admin.status === 'disabled' ? 'danger' : 'amber'} dot>{admin.status.replace('_', ' ')}</Badge></td>
                <td className="px-4 py-3 text-right font-mono text-fg-faint">▸</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Panel>

      {createState === 'form' && (
        <Modal title="Create Admin" onClose={() => setCreateState(null)} centered>
          <CreateManagedUserForm submitLabel="Create Admin" roleLabel="admin" onSubmit={({ firstName, lastName, email }) => {
            const baseUsername = `${firstName.charAt(0)}.${lastName}`.toLowerCase().replace(/[^a-z0-9.]/g, '')
            const duplicates = state.users.filter((user) => user.username === baseUsername || user.username.startsWith(`${baseUsername}.`)).length
            const username = duplicates ? `${baseUsername}.${duplicates + 1}` : baseUsername
            createUser({ name: `${firstName.trim()} ${lastName.trim()}`, username, email, role: 'admin', mfaEnabled: false })
            setCreatedAdminEmail(email)
            setCreateState('success')
          }} />
        </Modal>
      )}

      {toast && <Toast message={toast} onClose={() => setToast('')} />}

      {createState === 'success' && (
        <Modal title="Admin Account Created" onClose={() => setCreateState(null)} centered>
          <div className="space-y-4">
            <div className="border border-signal/40 bg-signal-dim/40 px-4 py-3">
              <div className="font-mono text-[12px] uppercase tracking-[0.12em] text-signal">Admin account created successfully</div>
              <p className="mt-3 text-[13px] leading-relaxed text-fg">Account setup instructions have been sent to {createdAdminEmail}. The Admin will need to complete the setup and create their password before signing in.</p>
            </div>
            <div className="flex justify-end"><Button variant="primary" onClick={() => setCreateState(null)}>Done</Button></div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function AdminOverview({ admin, onBack, onDeleted }: { admin: User; onBack: () => void; onDeleted: (name: string) => void }) {
  const { updateUser, disableUser, deleteUser, log } = useStore()
  const [showEdit, setShowEdit] = useState(false)
  const [confirmAction, setConfirmAction] = useState<null | 'reset' | 'disable' | 'enable'>(null)
  // Two-step delete: 'warn' explains the consequence, 'type' requires the admin's name
  const [deleteStep, setDeleteStep] = useState<null | 'warn' | 'type'>(null)
  const [deleteConfirmName, setDeleteConfirmName] = useState('')
  const canDelete = admin.role !== 'root_admin'
  const deleteNameMatches = deleteConfirmName.trim() === admin.name
  const [notice, setNotice] = useState('')
  const [instructionsResent, setInstructionsResent] = useState(false)

  const completeAction = () => {
    if (confirmAction === 'reset') {
      log({ action: 'PASSWORD_RESET_SENT', category: 'AUTH', target: admin.id, detail: `reset instructions sent to ${admin.email}` })
      setNotice(`Password-reset instructions sent to ${admin.email}.`)
    } else if (confirmAction === 'disable') {
      disableUser(admin.id)
      setNotice(`${admin.name}'s account has been disabled.`)
    } else if (confirmAction === 'enable') {
      updateUser(admin.id, { status: 'active' })
      setNotice(`${admin.name}'s account has been enabled.`)
    }
    setConfirmAction(null)
  }

  const closeDelete = () => {
    setDeleteStep(null)
    setDeleteConfirmName('')
  }

  const confirmDelete = () => {
    if (!canDelete || !deleteNameMatches) return
    deleteUser(admin.id)
    closeDelete()
    onDeleted(admin.name)
  }

  const confirmation = confirmAction === 'reset'
    ? { title: 'Reset Password', message: `Send password-reset instructions to ${admin.email}? The Admin will create their own new password.`, label: 'Send Instructions', destructive: false }
    : confirmAction === 'disable'
      ? { title: 'Disable Admin', message: `Disable ${admin.name}'s CRM access?`, label: 'Disable Account', destructive: true }
      : confirmAction === 'enable'
        ? { title: 'Enable Admin', message: `Enable ${admin.name}'s CRM access?`, label: 'Enable Account', destructive: false }
        : null

  return (
    <div className="enter space-y-4">
      <Button size="sm" variant="ghost" onClick={onBack}>← All Admins</Button>
      {notice && <div className="flex items-center justify-between border border-signal/40 bg-signal-dim/40 px-3 py-2"><span className="font-mono text-[11px] text-signal">{notice}</span><Button size="sm" variant="ghost" onClick={() => setNotice('')}>Dismiss</Button></div>}
      <Panel title={admin.id} right={
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setShowEdit(true)}>Edit Details</Button>
          {admin.status === 'active' && <Button size="sm" variant="ghost" onClick={() => setConfirmAction('reset')}>Reset Password</Button>}
          {admin.status === 'active' && <Button size="sm" variant="danger" onClick={() => setConfirmAction('disable')}>Disable Account</Button>}
          {admin.status === 'disabled' && <Button size="sm" variant="primary" onClick={() => setConfirmAction('enable')}>Enable Account</Button>}
        </div>
      }>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-x-8 px-5 py-3">
          <KeyVal k="Admin Name" v={admin.name} mono={false} />
          <KeyVal k="Email" v={admin.email} />
          <KeyVal k="Role" v="Admin" mono={false} />
          <KeyVal k="Account Status" v={<Badge tone={admin.status === 'active' ? 'signal' : admin.status === 'disabled' ? 'danger' : 'amber'}>{admin.status.replace('_', ' ')}</Badge>} />
        </div>
        {/* Destructive action kept apart from the routine account actions above */}
        {admin.status !== 'pending_setup' && canDelete && (
          <div className="border-t border-line-soft px-5 py-2.5">
            <button onClick={() => setDeleteStep('warn')} className="font-mono text-[10px] uppercase tracking-[0.12em] text-danger/70 hover:text-danger transition-colors cursor-pointer">Delete Admin</button>
          </div>
        )}
      </Panel>

      {admin.status === 'pending_setup' && (
        <Panel title="Account Setup">
          <div className="p-4">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Setup invitation sent to:</div>
            <div className="mt-1 font-mono text-[13px] text-fg">{admin.email}</div>
            <p className="mt-4 text-[13px] text-fg-dim">The Admin has not completed account setup yet.</p>
            <div className="mt-4 flex items-center gap-3">
              <Button size="sm" onClick={() => {
                log({ action: 'SETUP_INVITATION_RESENT', category: 'AUTH', target: admin.id, detail: `setup instructions resent to ${admin.email}` })
                setInstructionsResent(true)
              }}>Resend Setup Instructions</Button>
              {instructionsResent && <span className="font-mono text-[10px] text-signal">Instructions resent</span>}
            </div>
          </div>
        </Panel>
      )}

      {deleteStep === 'warn' && (
        <Modal title="Delete Admin · Step 1 of 2" onClose={closeDelete} centered hideClose>
          <div className="space-y-5">
            <div className="border border-danger/40 bg-danger-dim/40 px-4 py-3 text-[13px] leading-relaxed text-fg">
              Deleting this Admin permanently removes the account and its CRM access. This action cannot be undone.
            </div>
            <div className="grid grid-cols-2 gap-x-6 border border-line bg-panel-2 px-4 py-2">
              <KeyVal k="Admin Name" v={admin.name} mono={false} />
              <KeyVal k="User ID" v={admin.id} />
            </div>
            <div className="flex justify-end gap-2">
              <Button onClick={closeDelete}>Cancel</Button>
              <Button variant="danger" onClick={() => setDeleteStep('type')}>Continue</Button>
            </div>
          </div>
        </Modal>
      )}

      {deleteStep === 'type' && (
        <Modal title="Delete Admin · Step 2 of 2" onClose={closeDelete} centered hideClose>
          <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); confirmDelete() }}>
            <p className="text-[13px] leading-relaxed text-fg-dim">
              To confirm, type the Admin's name <span className="font-mono text-fg">{admin.name}</span> below.
            </p>
            <Field label="Admin Name">
              <Input value={deleteConfirmName} onChange={(e) => setDeleteConfirmName(e.target.value)} placeholder={admin.name} autoFocus autoComplete="off" />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={closeDelete}>Cancel</Button>
              <Button type="submit" variant="danger" disabled={!deleteNameMatches}>Delete Admin</Button>
            </div>
          </form>
        </Modal>
      )}

      {showEdit && (
        <Modal title={`Edit Admin · ${admin.id}`} onClose={() => setShowEdit(false)} centered>
          <EditManagedUserForm user={admin} onSubmit={(data) => { updateUser(admin.id, data); setShowEdit(false); setNotice('Admin details updated successfully.') }} />
        </Modal>
      )}

      {confirmation && <ConfirmDialog title={confirmation.title} message={confirmation.message} confirmLabel={confirmation.label} destructive={confirmation.destructive} onClose={() => setConfirmAction(null)} onConfirm={completeAction} />}
    </div>
  )
}

function CreateManagedUserForm({ onSubmit, submitLabel, roleLabel }: { onSubmit: (data: { firstName: string; lastName: string; email: string }) => void; submitLabel: string; roleLabel: 'agent' | 'admin' }) {
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '' })
  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); onSubmit(form) }}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="First Name"><Input value={form.firstName} onChange={(event) => setForm((previous) => ({ ...previous, firstName: event.target.value }))} required /></Field>
        <Field label="Last Name"><Input value={form.lastName} onChange={(event) => setForm((previous) => ({ ...previous, lastName: event.target.value }))} required /></Field>
      </div>
      <div>
        <Field label="Email"><Input type="email" value={form.email} onChange={(event) => setForm((previous) => ({ ...previous, email: event.target.value }))} required /></Field>
        <div className="mt-1.5 font-mono text-[10px] leading-relaxed text-fg-faint">ⓘ Account access will be sent to this email. The {roleLabel} will complete their password and MFA setup.</div>
      </div>
      <div className="flex justify-end"><Button variant="primary" type="submit">{submitLabel}</Button></div>
    </form>
  )
}
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

function EditManagedUserForm({ user, onSubmit }: { user: User; onSubmit: (data: Partial<User>) => void }) {
  const nameParts = user.name.trim().split(/\s+/)
  const [form, setForm] = useState({
    firstName: nameParts[0] ?? '',
    lastName: nameParts.slice(1).join(' '),
    email: user.email,
  })
  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); onSubmit({ name: `${form.firstName.trim()} ${form.lastName.trim()}`, email: form.email }) }}>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="First Name"><Input value={form.firstName} onChange={(event) => setForm((previous) => ({ ...previous, firstName: event.target.value }))} required /></Field>
        <Field label="Last Name"><Input value={form.lastName} onChange={(event) => setForm((previous) => ({ ...previous, lastName: event.target.value }))} required /></Field>
      </div>
      <Field label="Email"><Input type="email" value={form.email} onChange={(event) => setForm((previous) => ({ ...previous, email: event.target.value }))} required /></Field>
      <div className="flex justify-end"><Button variant="primary" type="submit">Save Changes</Button></div>
    </form>
  )
}

type AgentDrill = 'open-tasks' | 'overdue' | 'complaints' | 'risk'

function AgentOverview({ agent, onBack, backLabel = 'All Agents', onViewAllRisk, onViewChurnDetails }: { agent: User; onBack: () => void; backLabel?: string; onViewAllRisk?: (agentId: string) => void; onViewChurnDetails?: (clientId: string) => void }) {
  const { state, updateClient, updateUser, disableUser, log } = useStore()
  const [showEdit, setShowEdit] = useState(false)
  const [reassignFlow, setReassignFlow] = useState<null | 'transfer' | 'disable'>(null)
  const [reassignStep, setReassignStep] = useState<1 | 2>(1)
  const [reassignTargetId, setReassignTargetId] = useState('')
  const [selectedClientIds, setSelectedClientIds] = useState<Set<string>>(new Set())
  const [setupInstructionsResent, setSetupInstructionsResent] = useState(false)
  const [confirmAction, setConfirmAction] = useState<null | 'reset-password' | 'disable' | 'enable' | 'reassign-disable' | 'reassign-clients'>(null)
  const [notice, setNotice] = useState('')
  const [drill, setDrill] = useState<AgentDrill | null>(null)
  const [viewClientId, setViewClientId] = useState<string | null>(null)
  const clients = state.clients.filter((client) => client.agentId === agent.id)
  const clientIds = new Set(clients.map((client) => client.id))
  const tasks = state.tasks.filter((task) => task.assignedAgentId === agent.id)
  const openTasks = tasks.filter((task) => task.status !== 'Done')
  const overdueTasks = openTasks.filter((task) => new Date(task.dueDate) < new Date())
  const interactions = state.interactions.filter((interaction) => interaction.agentId === agent.id)
  const complaints = interactions.filter((interaction) => interaction.type === 'Complaint')
  const risks = state.risk.filter((risk) => clientIds.has(risk.clientId))
  const highRisk = risks.filter((risk) => risk.riskLevel === 'High')
  const activeAgents = state.users.filter((user) => user.role === 'agent' && user.status === 'active')
  const otherActiveAgents = activeAgents.filter((user) => user.id !== agent.id)
  const clientRisk = (clientId: string) => state.risk.find((risk) => risk.clientId === clientId)
  const clientOpenTasks = (clientId: string) => state.tasks.filter((task) => task.clientId === clientId && task.status !== 'Done').length

  const requestPasswordReset = () => {
    setConfirmAction('reset-password')
  }

  const requestDisable = () => {
    if (clients.length > 0) {
      setSelectedClientIds(new Set(clients.map((client) => client.id)))
      setReassignTargetId('')
      setReassignStep(1)
      setReassignFlow('disable')
      return
    }
    setConfirmAction('disable')
  }

  const reassignSelectedClients = () => {
    if (!reassignTargetId || selectedClientIds.size === 0) return
    setConfirmAction(reassignFlow === 'disable' ? 'reassign-disable' : 'reassign-clients')
  }

  const completeConfirmedAction = () => {
    if (confirmAction === 'reset-password') {
      log({ action: 'PASSWORD_RESET_SENT', category: 'AUTH', target: agent.id, detail: `reset instructions sent to ${agent.email}` })
      setNotice(`Password-reset instructions sent to ${agent.email}.`)
    } else if (confirmAction === 'disable') {
      disableUser(agent.id)
      setNotice(`${agent.name}'s account has been disabled.`)
    } else if (confirmAction === 'enable') {
      updateUser(agent.id, { status: 'active' })
      setNotice(`${agent.name}'s account has been enabled.`)
    } else if (confirmAction === 'reassign-disable') {
      const reassignedCount = selectedClientIds.size
      selectedClientIds.forEach((clientId) => updateClient(clientId, { agentId: reassignTargetId }))
      disableUser(agent.id)
      setSelectedClientIds(new Set())
      setReassignFlow(null)
      setNotice(`${reassignedCount} client${reassignedCount === 1 ? '' : 's'} reassigned successfully. ${agent.name}'s account has been disabled.`)
    } else if (confirmAction === 'reassign-clients') {
      const reassignedCount = selectedClientIds.size
      selectedClientIds.forEach((clientId) => updateClient(clientId, { agentId: reassignTargetId }))
      setSelectedClientIds(new Set())
      setReassignFlow(null)
      setNotice(`${reassignedCount} client${reassignedCount === 1 ? '' : 's'} reassigned successfully.`)
    }
    setConfirmAction(null)
  }

  const confirmationDetails = (() => {
    const replacement = state.users.find((user) => user.id === reassignTargetId)
    const clientLabel = `${selectedClientIds.size} client${selectedClientIds.size === 1 ? '' : 's'}`
    const reassignmentSummary = replacement ? (
      <div className="py-1">
        <div className="text-center font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{clientLabel} selected</div>
        <div className="mt-5 grid grid-cols-[1fr_auto_1fr] items-center gap-4 text-center">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Current Agent</div>
            <div className="mt-1 text-[16px] font-semibold text-fg">{agent.name}</div>
            <div className="mt-0.5 font-mono text-[10px] text-fg-faint">{agent.id}</div>
          </div>
          <span className="font-mono text-lg text-signal">→</span>
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">New Agent</div>
            <div className="mt-1 text-[16px] font-semibold text-fg">{replacement.name}</div>
            <div className="mt-0.5 font-mono text-[10px] text-fg-faint">{replacement.id}</div>
          </div>
        </div>
        <p className="mt-5 text-center text-[12px] leading-relaxed text-fg-dim">{agent.name} will no longer have access to the selected client{selectedClientIds.size === 1 ? '' : 's'} after reassignment.</p>
      </div>
    ) : null
    if (confirmAction === 'reset-password') return { title: 'Reset Password', message: `Send password-reset instructions to ${agent.email}? The agent will set their own new password.`, label: 'Send Instructions', destructive: false }
    if (confirmAction === 'disable') return { title: 'Disable Account', message: `Disable ${agent.name}'s CRM access?`, label: 'Disable Account', destructive: true }
    if (confirmAction === 'enable') return { title: 'Enable Account', message: `Enable ${agent.name}'s CRM access?`, label: 'Enable Account', destructive: false }
    if (confirmAction === 'reassign-disable') return { title: 'Reassign and Disable', message: reassignmentSummary, label: 'Reassign & Disable', destructive: true, plain: true }
    if (confirmAction === 'reassign-clients') return { title: 'Confirm Reassignment', message: reassignmentSummary, label: `Reassign ${selectedClientIds.size} Client${selectedClientIds.size === 1 ? '' : 's'}`, destructive: false, plain: true }
    return null
  })()

  // Drill-down → read-only client profile; returning reopens the same drill-down
  const viewedClient = viewClientId ? state.clients.find((client) => client.id === viewClientId) : null
  if (viewedClient) return <ClientDetail client={viewedClient} readOnly backLabel={agent.name} onBack={() => setViewClientId(null)} onViewChurnDetails={onViewChurnDetails} />

  const byDueDate = (a: Task, b: Task) => +new Date(a.dueDate) - +new Date(b.dueDate)
  const riskGroups = ([['High', 'High Risk'], ['Med', 'Medium Risk'], ['Low', 'Low Risk'], ['Unscored', 'Unscored']] as const).map(([level, label]) => ({
    level,
    label,
    rows: risks.filter((risk) => risk.riskLevel === level).sort((a, b) => (b.riskScore ?? -1) - (a.riskScore ?? -1)),
  }))

  return (
    <div className="enter space-y-4">
      <Button size="sm" variant="ghost" onClick={onBack}>← {backLabel}</Button>
      {notice && <div className="flex items-center justify-between border border-signal/40 bg-signal-dim/40 px-3 py-2"><span className="font-mono text-[11px] text-signal">{notice}</span><Button size="sm" variant="ghost" onClick={() => setNotice('')}>Dismiss</Button></div>}
      <Panel title={agent.id} right={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setShowEdit(true)}>Edit Details</Button>
          {agent.status !== 'pending_setup' && <Button size="sm" variant="ghost" onClick={requestPasswordReset}>Reset Password</Button>}
          {agent.status === 'disabled'
            ? <Button size="sm" variant="primary" onClick={() => setConfirmAction('enable')}>Enable Account</Button>
            : <Button size="sm" variant="danger" onClick={requestDisable}>Disable Account</Button>}
        </div>
      }>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-x-8 px-5 py-3">
          <KeyVal k="Agent" v={agent.name} mono={false} />
          <KeyVal k="Email" v={agent.email} />
          <KeyVal k="Role" v={agent.role === 'agent' ? 'Agent' : agent.role.replace('_', ' ')} mono={false} />
          <KeyVal k="Status" v={<Badge tone={agent.status === 'active' ? 'signal' : agent.status === 'disabled' ? 'danger' : 'amber'}>{agent.status.replace('_', ' ')}</Badge>} />
        </div>
      </Panel>
      {agent.status === 'pending_setup' && (
        <Panel title="Account Setup">
          <div className="p-4">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Setup invitation sent to:</div>
            <div className="mt-1 font-mono text-[13px] text-fg">{agent.email}</div>
            <p className="mt-4 text-[13px] text-fg-dim">The agent has not completed account setup yet.</p>
            <div className="mt-4 flex items-center gap-3">
              <Button size="sm" onClick={() => {
                log({ action: 'SETUP_INVITATION_RESENT', category: 'AUTH', target: agent.id, detail: `setup instructions resent to ${agent.email}` })
                setSetupInstructionsResent(true)
              }}>Resend Setup Instructions</Button>
              {setupInstructionsResent && <span className="font-mono text-[10px] text-signal">Instructions resent</span>}
            </div>
          </div>
        </Panel>
      )}
      <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-px bg-line border border-line">
        {([
          ['Clients', clients.length, 'cyan', null],
          ['Open Tasks', openTasks.length, 'amber', 'open-tasks'],
          ['Overdue Tasks', overdueTasks.length, 'danger', 'overdue'],
          ['Complaints', complaints.length, 'danger', 'complaints'],
          ['High Risk Clients', highRisk.length, 'danger', 'risk'],
        ] as const).map(([label, value, tone, target]) => target ? (
          <button key={label} onClick={() => setDrill(target)} className="group flex flex-col justify-between bg-panel px-4 py-4 text-left hover:bg-panel-2 transition-colors cursor-pointer">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">{label}</span>
              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint opacity-0 group-hover:opacity-100 transition-opacity">View →</span>
            </div>
            <div className={`mt-2 font-mono text-2xl font-semibold tnum ${TEXT[tone]}`}>{value}</div>
          </button>
        ) : (
          <div key={label} className="flex flex-col justify-between bg-panel px-4 py-4 sm:col-span-2 lg:col-span-1">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">{label}</div>
            <div className={`mt-2 font-mono text-2xl font-semibold tnum ${TEXT[tone]}`}>{value}</div>
          </div>
        ))}
      </div>
      <Panel
        title={`Assigned Clients · ${clients.length}`}
        right={<Button size="sm" disabled={clients.length === 0 || otherActiveAgents.length === 0} onClick={() => { setSelectedClientIds(new Set()); setReassignTargetId(''); setReassignStep(1); setReassignFlow('transfer') }}>Reassign Clients</Button>}
      >
        {clients.length === 0 ? <Empty label="No assigned clients" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-4 py-2.5">Client Name</th><th className="text-left font-normal px-4 py-2.5">Client ID</th><th className="text-left font-normal px-4 py-2.5">Risk Level</th><th className="text-center font-normal px-4 py-2.5">Open Tasks</th></tr></thead>
              <tbody>{clients.map((client) => {
                const risk = clientRisk(client.id)
                return (
                  <tr key={client.id} className="border-b border-line-soft last:border-0">
                    <td className="px-4 py-3 text-fg">{client.firstName} {client.lastName}</td>
                    <td className="px-4 py-3 font-mono text-fg-faint">{client.id}</td>
                    <td className="px-4 py-3">{risk ? <Badge tone={riskTone(risk.riskLevel)} dot>{riskLabel(risk.riskLevel)}</Badge> : <span className="font-mono text-fg-faint">—</span>}</td>
                    <td className="px-4 py-3 text-center font-mono text-fg-dim tnum">{clientOpenTasks(client.id)}</td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
        )}
      </Panel>

      {(drill === 'open-tasks' || drill === 'overdue') && (() => {
        const list = (drill === 'open-tasks' ? openTasks : overdueTasks).slice().sort(byDueDate)
        return (
          <Modal title={`${drill === 'open-tasks' ? 'Open Tasks' : 'Overdue Tasks'} · ${agent.name}`} onClose={() => setDrill(null)} wide centered>
            {list.length === 0 ? <Empty label={drill === 'open-tasks' ? 'No open tasks' : 'No overdue tasks'} /> : (
              <ul className="border border-line-soft">
                {list.map((task) => <TaskRow key={task.id} task={task} readOnly onViewClient={setViewClientId} />)}
              </ul>
            )}
          </Modal>
        )
      })()}

      {drill === 'complaints' && (
        <Modal title={`Complaints · ${agent.name}`} onClose={() => setDrill(null)} wide centered>
          {complaints.length === 0 ? <Empty label="No complaints logged" /> : (
            <ul className="space-y-3">
              {complaints.slice().sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)).map((interaction) => (
                <InteractionRow key={interaction.id} interaction={interaction} showClient onViewClient={setViewClientId} />
              ))}
            </ul>
          )}
        </Modal>
      )}

      {drill === 'risk' && (
        <Modal title={`Risk Watchlist · ${agent.name}`} onClose={() => setDrill(null)} wide centered>
          <div className="space-y-4">
            {riskGroups.map(({ level, label, rows }) => (
              <div key={level} className="border border-line-soft">
                <div className="flex items-center justify-between border-b border-line-soft bg-panel-2 px-4 py-2">
                  <Badge tone={riskTone(level)} dot>{label}</Badge>
                  <span className="font-mono text-[10px] text-fg-faint tnum">{rows.length} client{rows.length === 1 ? '' : 's'}</span>
                </div>
                {rows.length === 0 ? <div className="px-4 py-3 font-mono text-[11px] text-fg-faint">No clients at this level</div> : rows.map((risk) => {
                  const client = state.clients.find((c) => c.id === risk.clientId)!
                  return (
                    <div key={risk.clientId} className="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-2.5 last:border-0">
                      <div className="min-w-0">
                        <div className="text-[13px] text-fg">{client.firstName} {client.lastName} <span className="font-mono text-[11px] text-fg-faint">· {client.id}</span></div>
                        <div className="font-mono text-[10px] text-fg-faint mt-0.5 line-clamp-1">
                          {basedOnText(risk.basedOnAccountCount)}{risk.riskLevel === 'Unscored' ? ' — not scored' : risk.reasons[0] ? ` · ${risk.reasons[0]}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className={`font-mono text-[13px] font-semibold tnum ${TEXT[riskTone(level)]}`}>{riskScoreText(risk.riskScore)}</span>
                        <Button size="sm" variant="ghost" onClick={() => setViewClientId(risk.clientId)}>View Client →</Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            ))}
            <div className="flex justify-end">
              <Button size="sm" onClick={() => onViewAllRisk?.(agent.id)}>View All Risk →</Button>
            </div>
          </div>
        </Modal>
      )}

      {showEdit && (
        <Modal title={`Edit Agent · ${agent.id}`} onClose={() => setShowEdit(false)} centered>
          <UserForm
            agentOnly
            init={agent}
            onSubmit={(data) => {
              updateUser(agent.id, data)
              setShowEdit(false)
            }}
          />
        </Modal>
      )}

      {reassignFlow && (
        <Modal title={`Reassign Clients · Step ${reassignStep} of 2`} onClose={() => setReassignFlow(null)} wide centered>
          {reassignStep === 1 ? (
            <div className="space-y-4">
              {reassignFlow === 'disable' && (
                <div className="border border-amber/40 bg-amber-dim/40 px-3 py-3 font-mono text-[11px] leading-relaxed text-amber">
                  This agent currently manages {clients.length} client{clients.length === 1 ? '' : 's'}. All clients must be reassigned before the account can be disabled.
                </div>
              )}
              <label className="flex cursor-pointer items-center gap-3 border border-line bg-panel-2 px-4 py-3">
                <Checkbox
                  checked={clients.length > 0 && selectedClientIds.size === clients.length}
                  disabled={reassignFlow === 'disable'}
                  onChange={(event) => setSelectedClientIds(event.target.checked ? new Set(clients.map((client) => client.id)) : new Set())}
                />
                <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg">Select All</span>
                <span className="ml-auto font-mono text-[10px] text-fg-faint">{selectedClientIds.size} selected</span>
              </label>
              <div className="max-h-80 overflow-y-auto border border-line">
                {clients.map((client) => {
                  const risk = clientRisk(client.id)
                  return (
                    <label key={client.id} className="grid cursor-pointer grid-cols-[auto_1fr_auto_auto] items-center gap-3 border-b border-line-soft px-4 py-3 last:border-0">
                      <Checkbox
                        checked={selectedClientIds.has(client.id)}
                        disabled={reassignFlow === 'disable'}
                        onChange={(event) => setSelectedClientIds((previous) => {
                          const next = new Set(previous)
                          if (event.target.checked) next.add(client.id)
                          else next.delete(client.id)
                          return next
                        })}
                      />
                      <span className="text-[13px] text-fg">{client.firstName} {client.lastName}</span>
                      <span className="font-mono text-[10px] text-fg-faint">{client.id}</span>
                      {risk ? <Badge tone={riskTone(risk.riskLevel)}>{riskLabel(risk.riskLevel)}</Badge> : <span className="font-mono text-[10px] text-fg-faint">—</span>}
                    </label>
                  )
                })}
              </div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] text-fg-faint">{selectedClientIds.size} client{selectedClientIds.size === 1 ? '' : 's'} selected</span>
                <div className="flex gap-2">
                  <Button onClick={() => setReassignFlow(null)}>Cancel</Button>
                  <Button variant="primary" disabled={selectedClientIds.size === 0 || (reassignFlow === 'disable' && selectedClientIds.size !== clients.length)} onClick={() => setReassignStep(2)}>Continue</Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="border border-line">
                <div className="border-b border-line bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Selected Clients · Current Agent: {agent.name}</div>
                {clients.filter((client) => selectedClientIds.has(client.id)).map((client) => (
                  <div key={client.id} className="flex items-center justify-between border-b border-line-soft px-4 py-2.5 last:border-0">
                    <span className="text-[13px] text-fg">{client.firstName} {client.lastName}</span>
                    <span className="font-mono text-[10px] text-fg-faint">{client.id}</span>
                  </div>
                ))}
              </div>
              <Field label="New Agent">
                <Select value={reassignTargetId} onChange={(event) => setReassignTargetId(event.target.value)}>
                  <option value="" disabled>Select Agent</option>
                  {otherActiveAgents.map((option) => <option key={option.id} value={option.id}>{option.name} · {option.id}</option>)}
                </Select>
              </Field>
              {reassignTargetId && (() => {
                const target = state.users.find((user) => user.id === reassignTargetId)!
                const targetClientCount = state.clients.filter((client) => client.agentId === target.id).length
                return (
                  <div className="grid grid-cols-3 gap-x-6 border border-line bg-panel-2 px-4 py-2">
                    <KeyVal k="Agent" v={target.name} mono={false} />
                    <KeyVal k="Agent ID" v={target.id} />
                    <KeyVal k="Assigned Clients" v={targetClientCount} />
                  </div>
                )
              })()}
              <div className="flex items-center justify-between">
                <Button onClick={() => setReassignStep(1)}>Back</Button>
                <Button variant="primary" disabled={!reassignTargetId} onClick={reassignSelectedClients}>Reassign {selectedClientIds.size} Client{selectedClientIds.size === 1 ? '' : 's'}</Button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {confirmationDetails && (
        <ConfirmDialog
          title={confirmationDetails.title}
          message={confirmationDetails.message}
          confirmLabel={confirmationDetails.label}
          destructive={confirmationDetails.destructive}
          plain={confirmationDetails.plain}
          onClose={() => setConfirmAction(null)}
          onConfirm={completeConfirmedAction}
        />
      )}
    </div>
  )
}

function UserForm({ init, onSubmit, agentOnly = false }: { init?: { name: string; username: string; email: string; role: Role; mfaEnabled: boolean }; onSubmit: (d: any) => void; agentOnly?: boolean }) {
  const [f, setF] = useState({ name: init?.name ?? '', username: init?.username ?? '', email: init?.email ?? '', role: init?.role ?? ('agent' as Role), mfaEnabled: init?.mfaEnabled ?? true })
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }))
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit({ ...f, mfaEnabled: true }) }}>
      <Field label="Full Name"><Input value={f.name} onChange={(e) => set('name', e.target.value)} required placeholder="Jane Marlowe" /></Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Username"><Input value={f.username} onChange={(e) => set('username', e.target.value)} required placeholder="j.marlowe" /></Field>
        {!agentOnly && <Field label="Role">
          <Select value={f.role} onChange={(e) => set('role', e.target.value)}>
            <option value="agent">agent</option>
            <option value="admin">admin</option>
            <option value="root_admin" disabled={init?.role !== 'root_admin'}>root_admin</option>
          </Select>
        </Field>}
      </div>
      <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} required placeholder="j.marlowe@scroogebank.com" /></Field>
      {/* MFA is mandatory by policy — shown read-only, not a choice */}
      <div>
        <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim">MFA</div>
        <div className="flex h-9 items-center gap-2 border border-line bg-panel-2 px-3 text-[12px] text-fg-dim"><span className="text-signal">✓</span> Required by security policy</div>
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="primary" type="submit">{init ? 'Save Changes' : agentOnly ? 'Create Agent' : 'Create User'}</Button>
      </div>
    </form>
  )
}

/* ================================================================== *
 * FEATURE 2 — CLIENT PROFILE MANAGEMENT
 * ================================================================== */
type ClientReturnTarget = 'risk' | 'tasks'
const CLIENT_RETURN_LABEL: Record<ClientReturnTarget, string> = { risk: 'Churn Risk', tasks: 'Tasks' }

export function ClientsPage({ initialClientId = null, initialReturn = 'risk', initialInteractionId = null, initialJobId = null, onInitialClientConsumed, onReturn, onViewChurnDetails }: { initialClientId?: string | null; initialReturn?: ClientReturnTarget; initialInteractionId?: string | null; initialJobId?: string | null; onInitialClientConsumed?: () => void; onReturn?: (to: ClientReturnTarget) => void; onViewChurnDetails?: (clientId: string) => void }) {
  const { state, currentUser } = useStore()
  const clients = useVisibleClients()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<string | null>(initialClientId)
  // Opened from another page (Churn Risk / Tasks): "back" returns there instead of the client list
  const [returnTo] = useState<ClientReturnTarget | null>(initialClientId ? initialReturn : null)
  const [focusInteractionId] = useState(initialInteractionId)
  const [showNew, setShowNew] = useState(false)
  const [showTxns, setShowTxns] = useState(false)
  const [viewJobId, setViewJobId] = useState<string | null>(null) // admin: read-only onboarding job details
  const [resumeJobId, setResumeJobId] = useState<string | null>(initialJobId)
  const [agentFilter, setAgentFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const isAgent = currentUser?.role === 'agent'
  const isAdmin = !isAgent

  useEffect(() => {
    if (initialClientId || initialJobId) onInitialClientConsumed?.()
  }, [initialClientId, initialJobId, onInitialClientConsumed])

<<<<<<< HEAD
  const client = sel ? clients.find((c) => c.id === sel) ?? null : null
=======
  const client = sel ? state.clients.find((c) => c.id === sel) ?? null : null
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
  if (client) return <ClientDetail client={client} onBack={() => returnTo ? onReturn?.(returnTo) : setSel(null)} backLabel={returnTo ? CLIENT_RETURN_LABEL[returnTo] : 'All Clients'} onViewChurnDetails={onViewChurnDetails} initialInteractionId={focusInteractionId} />

  const filtered = clients
    .filter((c) => `${c.firstName} ${c.lastName} ${c.id} ${c.nric} ${c.email}`.toLowerCase().includes(q.toLowerCase()))
    .filter((c) => !isAdmin || agentFilter === 'all' || c.agentId === agentFilter)
    .filter((c) => !isAdmin || statusFilter === 'all' || c.status === statusFilter)
    .sort((a, b) => Number(b.status === 'Active') - Number(a.status === 'Active')) // Active first
  const acctCount = (id: string) => state.accounts.filter((a) => a.clientId === id).length
  const agentOptions = state.users.filter((user) => user.role === 'agent' && clients.some((client) => client.agentId === user.id))
  const activeJobs = state.onboardingJobs.filter((job) => ['Open', 'ExtractionPending', 'ManualReview', 'ExtractionReady'].includes(job.status) && (currentUser?.role !== 'agent' || job.createdBy === currentUser.id))

  return (
    <div className="enter">
      <Panel
        title={`Clients · ${filtered.length}`}
        right={
          <div className="flex gap-2">
            {!isAgent && <Button size="sm" variant="ghost" onClick={() => setShowTxns(true)}>↻ Transaction Ingestion</Button>}
            {isAgent && <Button size="sm" variant="primary" onClick={() => setShowNew(true)}>+ New Client</Button>}
          </div>
        }
      >
        {activeJobs.length > 0 && (
          <div className="border-b border-line bg-panel-2 px-3 py-2">
            <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">Onboarding Jobs</div>
            <div className="space-y-1.5">
              {activeJobs.map((job) => {
                const reviewable = job.status === 'ManualReview' || job.status === 'ExtractionReady'
                return (
                  <div key={job.jobId} className="flex items-center justify-between gap-3 border border-line px-3 py-2">
                    <div>
                      <div className="font-mono text-[11px] text-fg">{reviewable ? jobDisplayName(job) : job.uploadedFileName}</div>
                      <div className="font-mono text-[10px] text-fg-faint">{job.docType} · {reviewable ? (isAdmin ? 'Awaiting agent review' : 'Fields ready for review') : 'Extracting client information'}{isAdmin ? ` · ${userName(state.users, job.createdBy)}` : ''}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={onboardingTone(job.status)} dot>{ONBOARDING_STATUS_LABEL[job.status]}</Badge>
                      {isAdmin
                        ? <Button size="sm" variant="ghost" onClick={() => setViewJobId(job.jobId)}>View</Button>
                        : <Button size="sm" variant={reviewable ? 'primary' : 'default'} onClick={() => setResumeJobId(job.jobId)}>{reviewable ? 'Review' : 'View Progress'}</Button>}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <FilterBar active={Boolean(q) || agentFilter !== 'all' || statusFilter !== 'all'} onClear={() => { setQ(''); setAgentFilter('all'); setStatusFilter('all') }} shown={filtered.length} total={clients.length}>
          <div className="min-w-60 flex-1 max-w-md">
            <Field label="Search"><Input placeholder="name / id / nric / email…" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          </div>
          {isAdmin && (
            <FilterSelect label="Agent" width="w-52" value={agentFilter} onChange={setAgentFilter}>
              <option value="all">All agents</option>
              {agentOptions.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </FilterSelect>
          )}
          {isAdmin && (
            <FilterSelect label="Status" width="w-40" value={statusFilter} onChange={setStatusFilter}>
              <option value="all">All</option>
              <option>Active</option><option value="Deactivated">Deleted</option>
            </FilterSelect>
          )}
        </FilterBar>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] table-fixed text-[13px]">
            {/* Columns are sized to their content and packed left; the arrow column takes the remaining width */}
            {isAdmin
              ? <colgroup><col className="w-64" /><col className="w-48" /><col className="w-28" /><col className="w-36" /><col /></colgroup>
              : <colgroup><col className="w-64" /><col className="w-28" /><col className="w-36" /><col /></colgroup>}
            <thead>
              <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
                <th className="text-left font-normal px-4 py-2.5">Client</th>
                {!isAgent && <th className="text-left font-normal px-4 py-2.5">Agent</th>}
                <th className="text-center font-normal px-4 py-2.5">Accounts</th>
                <th className="text-left font-normal px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && <tr><td colSpan={5}><Empty label={q || agentFilter !== 'all' || statusFilter !== 'all' ? 'No clients match these filters' : 'No clients'} /></td></tr>}
              {filtered.map((c) => (
                <tr key={c.id} onClick={() => setSel(c.id)} className="border-b border-line-soft hover:bg-panel-2 cursor-pointer">
                  <td className="px-4 py-3">
                    <div className="text-fg">{c.firstName} {c.lastName}</div>
                    <div className="font-mono text-[11px] text-fg-faint">{c.id}</div>
                  </td>
                  {!isAgent && <td className="px-4 py-3 text-fg-dim">{userName(state.users, c.agentId)}</td>}
                  <td className="px-4 py-3 text-center font-mono text-fg-dim tnum">{acctCount(c.id)}</td>
                  <td className="px-4 py-3"><Badge tone={c.status === 'Active' ? 'signal' : 'neutral'}>{c.status === 'Deactivated' ? 'Deleted' : c.status}</Badge></td>
                  <td className="px-4 py-3 text-right font-mono text-fg-faint">▸</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {viewJobId && isAdmin && (() => {
        const job = state.onboardingJobs.find((j) => j.jobId === viewJobId)
        if (!job) return null
        const fields = Object.entries(job.extractedFields)
        return (
          <Modal title={`Onboarding Job · ${job.jobId}`} onClose={() => setViewJobId(null)} wide centered viewport>
            <div className="space-y-4">
              <div className="border border-line bg-panel-2 px-3 py-2 font-mono text-[10px] text-fg-dim">View-only — only the agent who started this job can review, confirm or discard it.</div>
              <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
                <KeyVal k="Status" v={<Badge tone={onboardingTone(job.status)} dot>{ONBOARDING_STATUS_LABEL[job.status]}</Badge>} />
                <KeyVal k="Document Type" v={job.docType} />
                <KeyVal k="Agent" v={userName(state.users, job.createdBy)} mono={false} />
                <KeyVal k="Started" v={fmtTime(job.createdAt)} />
                <KeyVal k="Extracted" v={job.extractedAt ? fmtTime(job.extractedAt) : '—'} />
                <KeyVal k="Overall Confidence" v={job.overallConfidence !== null ? `${Math.round(job.overallConfidence * 100)}%` : '—'} />
                <div className="sm:col-span-3"><KeyVal k="Uploaded File" v={job.uploadedFileName} /></div>
              </div>
              <div>
                <h4 className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim mb-2">Extracted Fields · {fields.length}</h4>
                {fields.length === 0 ? <Empty label="Extraction still in progress" /> : (
                  <table className="w-full text-[13px]">
                    <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-3 py-2">Field</th><th className="text-left font-normal px-3 py-2">Value</th><th className="text-right font-normal px-3 py-2">Confidence</th></tr></thead>
                    <tbody>{fields.map(([k, f]) => (
                      <tr key={k} className="border-b border-line-soft">
                        <td className="px-3 py-2.5 text-fg-dim">{IDENTITY_FIELD_LABELS[k] ?? k}</td>
                        <td className="px-3 py-2.5 text-fg">{f.value}</td>
                        <td className={`px-3 py-2.5 text-right font-mono tnum ${f.confidence < EXTRACTION_THRESHOLD ? 'text-amber' : 'text-signal'}`}>{Math.round(f.confidence * 100)}%{f.confidence < EXTRACTION_THRESHOLD ? ' ⚠' : ''}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                )}
              </div>
              <div className="flex justify-end"><Button onClick={() => setViewJobId(null)}>Close</Button></div>
            </div>
          </Modal>
        )
      })()}
      {showTxns && !isAgent && <Modal title="Transaction Ingestion" onClose={() => setShowTxns(false)} wide centered viewport><IngestionPage /></Modal>}
      {(showNew || resumeJobId) && (
        <NewClientModal
          key={resumeJobId ?? 'new'}
          jobId={resumeJobId}
          onClose={() => { setShowNew(false); setResumeJobId(null) }}
          onDone={(id) => { setShowNew(false); setResumeJobId(null); setSel(id) }}
        />
      )}
    </div>
  )
}

/* Inline terminal sparkline — running balance over the transaction series */
function Sparkline({ values, tone = 'signal', className = '' }: { values: number[]; tone?: string; className?: string }) {
  if (values.length < 2) return null
  const w = 240, h = 48, min = Math.min(...values), max = Math.max(...values), span = max - min || 1
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - ((v - min) / span) * h])
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')
  const color = `var(--color-${tone})`
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={`w-full h-12 ${className}`}>
      <path d={`${d} L${w},${h} L0,${h} Z`} fill={color} opacity="0.1" />
      <path d={d} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.5" fill={color} />
    </svg>
  )
}

/* Charts — Accounts (balance over time) and Transactions (money in / out), both in SGD over the last 30 days */
const FX_TO_SGD: Record<string, number> = { SGD: 1, USD: 1.35, EUR: 1.46, GBP: 1.71, AUD: 0.89, HKD: 0.17, MYR: 0.29, CNY: 0.19, JPY: 0.0091 } // indicative demo rates
const toSGD = (amount: number, ccy: string) => amount * (FX_TO_SGD[ccy] ?? 1)
const DAY_MS = 86400000
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return +d }
const fmtShortDate = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
const fmtAxis = (n: number) => (Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e3 ? `${(n / 1e3).toFixed(Math.abs(n) >= 1e4 ? 0 : 1)}k` : n.toFixed(0))
const niceCeil = (v: number) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p }
const CHART = { W: 600, H: 210, L: 58, R: 12, T: 12, B: 26 }
const signedAmount = (t: Transaction) => (t.type === 'Deposit' ? t.amount : -t.amount)

function ChartTooltip({ x, children }: { x: number; children: React.ReactNode }) {
  const pct = (x / CHART.W) * 100
  return (
    <div className="pointer-events-none absolute top-1 z-10 whitespace-nowrap border border-line bg-panel px-2.5 py-1.5 font-mono text-[10px] text-fg shadow-lg" style={pct > 60 ? { right: `${100 - pct}%` } : { left: `${pct}%` }}>
      {children}
    </div>
  )
}

/* Accounts — balance per day, rebuilt backwards from the current balance using the account's completed transactions */
function BalanceTrendChart({ account, txns }: { account: Account; txns: Transaction[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const today = startOfToday()
  const opened = new Date(account.openedAt); opened.setHours(0, 0, 0, 0)
  const from = Math.max(today - 29 * DAY_MS, +opened)
  const done = txns.filter((t) => t.accountId === account.id && t.status === 'Completed')
  const days = Math.round((today - from) / DAY_MS) + 1
  const points = Array.from({ length: days }, (_, i) => {
    const day = from + i * DAY_MS
    const later = done.filter((t) => +new Date(t.date) >= day + DAY_MS).reduce((sum, t) => sum + signedAmount(t), 0)
    return { day, balance: toSGD(account.currentBalance - later, account.currency) }
  })
  const values = points.map((p) => p.balance)
  let lo = Math.min(...values), hi = Math.max(...values)
  const pad = (hi - lo) * 0.15 || Math.max(Math.abs(hi) * 0.1, 1)
  lo = Math.max(0, lo - pad); hi = hi + pad
  const { W, H, L, R, T, B } = CHART, pw = W - L - R, ph = H - T - B
  const x = (i: number) => L + (points.length === 1 ? pw / 2 : (i / (points.length - 1)) * pw)
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * ph
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join(' ')
  const ticks = [lo, (lo + hi) / 2, hi]
  const labelEvery = Math.max(1, Math.ceil(points.length / 6))
  const change = values[values.length - 1] - values[0]
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_190px]">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--color-line)" strokeDasharray="2 4" />
              <text x={L - 8} y={y(v) + 3} textAnchor="end" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace">{fmtAxis(v)}</text>
            </g>
          ))}
          <path d={`${line} L${x(points.length - 1)},${T + ph} L${x(0)},${T + ph} Z`} fill="var(--color-cyan)" opacity="0.12" />
          <path d={line} fill="none" stroke="var(--color-cyan)" strokeWidth="2" />
          {points.map((p, i) => (i % labelEvery === 0 || i === points.length - 1) && (
            <text key={p.day} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace">{fmtShortDate(p.day)}</text>
          ))}
          {hover !== null && <circle cx={x(hover)} cy={y(points[hover].balance)} r="4" fill="var(--color-cyan)" />}
          {points.map((p, i) => (
            <rect key={`h${p.day}`} x={x(i) - pw / points.length / 2} y={T} width={Math.max(pw / points.length, 4)} height={ph} fill="transparent" onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
        {hover !== null && <ChartTooltip x={x(hover)}>{fmtShortDate(points[hover].day)} · {fmtMoney(points[hover].balance, 'SGD')}</ChartTooltip>}
        <div className="mt-1 font-mono text-[10px] text-fg-faint">Balance (SGD){account.currency !== 'SGD' ? ` · converted from ${account.currency} at an indicative rate` : ''}</div>
      </div>
      <div className="space-y-3">
        <div className="border border-line-soft px-4 py-3"><div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Current Balance</div><div className="mt-1 font-mono text-lg tnum text-fg">{fmtMoney(account.currentBalance, account.currency)}</div></div>
        <div className="border border-line-soft px-4 py-3"><div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">30-Day Balance Change</div><div className={`mt-1 font-mono text-lg tnum ${change > 0 ? 'text-signal' : change < 0 ? 'text-danger' : 'text-fg'}`}>{change > 0 ? '+' : change < 0 ? '−' : ''}{fmtMoney(Math.abs(change), 'SGD')}</div></div>
      </div>
    </div>
  )
}

/* Transactions — weekly deposits vs withdrawals as side-by-side bars rising from zero */
function cashFlowPeriods(txns: Transaction[]) {
  const today = startOfToday(), start = today - 29 * DAY_MS
  return Array.from({ length: 5 }, (_, i) => {
    const from = start + i * 7 * DAY_MS, to = Math.min(from + 7 * DAY_MS, today + DAY_MS)
    const inPeriod = txns.filter((t) => +new Date(t.date) >= from && +new Date(t.date) < to)
    const sum = (type: Transaction['type']) => inPeriod.filter((t) => t.type === type).reduce((s, t) => s + toSGD(t.amount, t.currency), 0)
    return { label: `${fmtShortDate(from)} – ${fmtShortDate(to - DAY_MS)}`, fromLabel: fmtShortDate(from), toLabel: fmtShortDate(to - DAY_MS), deposits: sum('Deposit'), withdrawals: sum('Withdrawal') }
  })
}
function CashFlowChart({ txns, compact = false }: { txns: Transaction[]; compact?: boolean }) {
  const [hover, setHover] = useState<number | null>(null)
  const periods = cashFlowPeriods(txns)
  const hi = niceCeil(Math.max(0, ...periods.flatMap((p) => [p.deposits, p.withdrawals])))
  const { W, T } = CHART
  const H = compact ? 60 : CHART.H + 12, L = compact ? 0 : CHART.L, R = compact ? 0 : CHART.R, B = compact ? 0 : CHART.B + 12
  const pw = W - L - R, ph = H - T - B, gw = pw / periods.length, bw = gw * 0.28
  const y = (v: number) => T + (1 - v / hi) * ph
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className={`w-full ${compact ? 'h-12' : 'h-auto'}`} preserveAspectRatio={compact ? 'none' : 'xMidYMid meet'}>
        {!compact && [0, hi / 2, hi].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--color-line)" strokeDasharray={v ? '2 4' : undefined} />
            <text x={L - 8} y={y(v) + 3} textAnchor="end" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace">{fmtAxis(v)}</text>
          </g>
        ))}
        {periods.map((p, i) => {
          const cx = L + gw * i + gw / 2
          return (
            <g key={p.label} onMouseEnter={() => setHover(i)}>
              <rect x={L + gw * i} y={T} width={gw} height={ph} fill={hover === i ? 'var(--color-line)' : 'transparent'} opacity="0.35" />
              <rect x={cx - bw - 2} y={y(p.deposits)} width={bw} height={T + ph - y(p.deposits)} fill="var(--color-signal)" />
              <rect x={cx + 2} y={y(p.withdrawals)} width={bw} height={T + ph - y(p.withdrawals)} fill="var(--color-amber)" />
              {!compact && <text x={cx} y={H - B + 13} textAnchor="middle" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace"><tspan x={cx}>{p.fromLabel} –</tspan><tspan x={cx} dy="12">{p.toLabel}</tspan></text>}
            </g>
          )
        })}
      </svg>
      {hover !== null && (
        <ChartTooltip x={L + gw * hover + gw / 2}>
          <div className="text-fg-dim">{periods[hover].label}</div>
          <div className="text-signal">Deposits {fmtMoney(periods[hover].deposits, 'SGD')}</div>
          <div className="text-amber">Withdrawals {fmtMoney(periods[hover].withdrawals, 'SGD')}</div>
        </ChartTooltip>
      )}
      {!compact && (
        <div className="mt-1 flex flex-wrap justify-between gap-2 font-mono text-[10px] text-fg-faint">
          <span>Amount (SGD) · weekly</span>
          <span className="flex gap-4"><span><span className="mr-1.5 inline-block h-2 w-2 bg-signal" />Deposits</span><span><span className="mr-1.5 inline-block h-2 w-2 bg-amber" />Withdrawals</span></span>
        </div>
      )}
    </div>
  )
}
const txnStatusTone = (s: Transaction['status']): Tone => (s === 'Completed' ? 'signal' : s === 'Failed' ? 'danger' : 'amber')

/* Feature 3 — read-only transaction view shared by the client profile (agent), the agent Transactions page
   and the admin Transactions page. Scope comes from the accounts passed in: agents only ever get their own clients' accounts. */
function TransactionsView({ accounts, initialAccountId = null, showClient = false }: { accounts: Account[]; initialAccountId?: string | null; showClient?: boolean }) {
  const { state } = useStore()
  const [clientFilter, setClientFilter] = useState('all')
  const [accountFilter, setAccountFilter] = useState(initialAccountId ?? 'all')
  const [txnType, setTxnType] = useState('all')
  const [txnStatus, setTxnStatus] = useState('all')
  const [detailId, setDetailId] = useState<string | null>(null)
  useEffect(() => { setAccountFilter(initialAccountId ?? 'all') }, [initialAccountId])
  const clientOptions = state.clients.filter((c) => accounts.some((a) => a.clientId === c.id))
  const accountOptions = accounts.filter((a) => clientFilter === 'all' || a.clientId === clientFilter)
  const acctIds = new Set(accountOptions.map((a) => a.id))
  const acctType = (id: string) => state.accounts.find((a) => a.id === id)?.type ?? '—'
  const clientOf = (accountId: string) => { const c = state.clients.find((x) => x.id === state.accounts.find((a) => a.id === accountId)?.clientId); return c ? `${c.firstName} ${c.lastName}` : '—' }
  const shownTxns = state.transactions
    .filter((t) => acctIds.has(t.accountId) && (accountFilter === 'all' || t.accountId === accountFilter) && (txnType === 'all' || t.type === txnType) && (txnStatus === 'all' || t.status === txnStatus))
    .sort((a, b) => +new Date(b.date) - +new Date(a.date))
  const detail = state.transactions.find((t) => t.id === detailId) ?? null
  return (
    <>
  <div className="space-y-5">
    {/* Read-only: transactions are ingested from the external core-banking feed */}
    <div className="flex flex-wrap gap-3">
      {showClient && (
          <FilterSelect label="Client" width="w-56" value={clientFilter} onChange={(v) => { setClientFilter(v); setAccountFilter('all') }}>
            <option value="all">All Clients</option>
            {clientOptions.map((c) => <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>)}
          </FilterSelect>
        )}
        <FilterSelect label="Account" width="w-56" value={accountFilter} onChange={setAccountFilter}>
        <option value="all">All Accounts</option>
        {accountOptions.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.type}</option>)}
      </FilterSelect>
      <FilterSelect label="Type" width="w-40" value={txnType} onChange={setTxnType}>
        <option value="all">All</option><option>Deposit</option><option>Withdrawal</option>
      </FilterSelect>
      <FilterSelect label="Status" width="w-40" value={txnStatus} onChange={setTxnStatus}>
        <option value="all">All</option><option>Completed</option><option>Pending</option><option>Failed</option>
      </FilterSelect>
    </div>
    {(() => {
      const periods = cashFlowPeriods(shownTxns)
      const deposits = periods.reduce((sum, p) => sum + p.deposits, 0), withdrawals = periods.reduce((sum, p) => sum + p.withdrawals, 0), net = deposits - withdrawals
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          {([['Total Deposits', fmtMoney(deposits, 'SGD'), 'text-signal'], ['Total Withdrawals', fmtMoney(withdrawals, 'SGD'), 'text-amber'], ['Net Flow', `${net > 0 ? '+' : net < 0 ? '−' : ''}${fmtMoney(Math.abs(net), 'SGD')}`, net > 0 ? 'text-signal' : net < 0 ? 'text-danger' : 'text-fg']] as const).map(([label, value, tone]) => (
            <div key={label} className="border border-line-soft px-4 py-3"><div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{label} · 30 days</div><div className={`mt-1 font-mono text-lg tnum ${tone}`}>{value}</div></div>
          ))}
        </div>
      )
    })()}
    <div className="border border-line-soft p-3">
      <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Cash Flow – Last 30 Days</div>
      <CashFlowChart txns={shownTxns} />
    </div>
    <div>
      <h4 className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim mb-2">Transactions · {shownTxns.length}</h4>
      {shownTxns.length === 0 ? <Empty label="No transactions match these filters" /> : (
        <div className="overflow-x-auto"><table className="w-full text-[13px]">
          <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-3 py-2">Transaction ID</th><th className="text-left font-normal px-3 py-2">Date</th>{showClient && <th className="text-left font-normal px-3 py-2">Client</th>}<th className="text-left font-normal px-3 py-2">Account</th><th className="text-left font-normal px-3 py-2">Type</th><th className="text-right font-normal px-3 py-2">Amount</th><th className="text-left font-normal px-3 py-2 pl-5">Status</th></tr></thead>
          <tbody>{shownTxns.map((t) => (
            <tr key={t.id} onClick={() => setDetailId(t.id)} className="cursor-pointer border-b border-line-soft hover:bg-panel-2"><td className="px-3 py-2.5 font-mono text-fg-dim">{t.id}</td><td className="px-3 py-2.5 font-mono text-fg-faint">{fmtDate(t.date)}</td>{showClient && <td className="px-3 py-2.5 text-fg">{clientOf(t.accountId)}</td>}<td className="px-3 py-2.5 font-mono text-fg-dim">{t.accountId}<span className="text-fg-faint"> · {acctType(t.accountId)}</span></td><td className="px-3 py-2.5"><div className="text-fg">{t.type}</div><div className="text-[11px] text-fg-faint">{t.description}</div></td><td className={`px-3 py-2.5 text-right font-mono tnum ${t.type === 'Deposit' ? 'text-signal' : 'text-fg'}`}>{t.type === 'Deposit' ? '+' : '−'}{fmtMoney(t.amount, t.currency)}</td><td className="px-3 py-2.5 pl-5"><Badge tone={txnStatusTone(t.status)}>{t.status}</Badge></td></tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  </div>
      {detail && (() => {
        const account = state.accounts.find((a) => a.id === detail.accountId)
        return (
          <Modal title={`Transaction Details · ${detail.id}`} onClose={() => setDetailId(null)} centered>
            <div className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
                <KeyVal k="Transaction ID" v={detail.id} />
                <KeyVal k="Status" v={<Badge tone={txnStatusTone(detail.status)}>{detail.status}</Badge>} />
                <KeyVal k="Date" v={fmtTime(detail.date)} />
                <KeyVal k="Type" v={detail.type} mono={false} />
                <KeyVal k="Amount" v={`${detail.type === 'Deposit' ? '+' : '−'}${fmtMoney(detail.amount, detail.currency)}`} />
                <KeyVal k="Currency" v={detail.currency} />
                <KeyVal k="Client" v={clientOf(detail.accountId)} mono={false} />
                <KeyVal k="Account" v={account ? `${account.id} · ${account.type}` : detail.accountId} />
                <div className="sm:col-span-2"><KeyVal k="Description" v={detail.description} mono={false} /></div>
              </div>
              <div className="font-mono text-[10px] text-fg-faint">Read-only · ingested from the core-banking system</div>
              <div className="flex justify-end"><Button onClick={() => setDetailId(null)}>Close</Button></div>
            </div>
          </Modal>
        )
      })()}
    </>
  )
}

/* Dashboard card shell — clickable, opens full detail */
function DashCard({ title, count, tone = 'neutral', onClick, children }: { title: string; count?: React.ReactNode; tone?: Tone; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="group text-left bg-panel border border-line hover:border-fg-dim transition-colors flex flex-col cursor-pointer">
      <header className="flex items-center justify-between gap-3 px-4 h-10 border-b border-line">
        <h2 className="font-mono text-[11px] tracking-[0.18em] uppercase text-fg-dim">{title}</h2>
        <div className="flex items-center gap-2">
          {count !== undefined && <span className={`font-mono text-[11px] tnum ${TEXT[tone] ?? 'text-fg-dim'}`}>{count}</span>}
          <span className="font-mono text-[11px] text-fg-faint group-hover:text-signal transition-colors">↗</span>
        </div>
      </header>
      <div className="p-4 flex-1">{children}</div>
    </button>
  )
}

/* Full client detail — card-grid dashboard; each card expands to full view */
type CardId = 'goals' | 'interactions' | 'tasks' | 'accounts' | 'txns' | 'summary'
function ClientDetail({ client, onBack, backLabel = 'All Clients', readOnly: readOnlyView = false, onViewChurnDetails, initialInteractionId = null }: { client: Client; onBack: () => void; backLabel?: string; readOnly?: boolean; onViewChurnDetails?: (clientId: string) => void; initialInteractionId?: string | null }) {
  const { state, currentUser, log, updateClient, verifyClient, requestIdentityVerification, submitIdentityDocument, deleteClient, createAccount, closeAccount, logInteraction, completeTask, requestCaseSummary } = useStore()
  const [verifying, setVerifying] = useState(false)
  const [submitDoc, setSubmitDoc] = useState<null | { docType: 'NRIC' | 'Passport'; fileName: string }>(null) // record the document the client sent in
  const isAdmin = currentUser?.role !== 'agent'
  const deactivated = client.status === 'Deactivated'
  const readOnly = readOnlyView || deactivated // a Deactivated client is view-only: no client, account, interaction or task actions
  const canEdit = !isAdmin && !readOnly
  const [detailsMode, setDetailsMode] = useState<null | 'view' | 'edit'>(null)
  const [showAcct, setShowAcct] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const [confirmDeleteClient, setConfirmDeleteClient] = useState(false)
  const [accountToClose, setAccountToClose] = useState<string | null>(null)
  const [closeReason, setCloseReason] = useState('')
  const [closeBlocked, setCloseBlocked] = useState<Account | null>(null)
  const [viewAccountId, setViewAccountId] = useState<string | null>(null)
  const [txnAccount, setTxnAccount] = useState<string | null>(null) // null = All Accounts; set by View Transactions from Account Details
  const [viewGoalId, setViewGoalId] = useState<string | null>(null)
  const [showAgent, setShowAgent] = useState(false) // admin: relationship agent's details, returning here
  // Client read access is audited once per profile open (the ref also absorbs React's dev double-invoke)
  const viewedRef = React.useRef<string | null>(null)
  useEffect(() => {
    if (viewedRef.current === client.id) return
    viewedRef.current = client.id
    log({ action: 'CLIENT_VIEWED', category: 'CLIENT', target: client.id, detail: `profile opened by ${currentUser?.role === 'agent' ? 'agent' : 'admin'}` })
  }, [client.id])
  const [logGoalId, setLogGoalId] = useState<string | null>(null) // Log Interaction opened from a goal → Goal Discussion preselected
  const startCloseAccount = (a: Account) => (a.currentBalance !== 0 ? setCloseBlocked(a) : (setCloseReason(''), setAccountToClose(a.id)))
  const [open, setOpen] = useState<CardId | null>(initialInteractionId ? 'interactions' : null)
  // Task completion from the profile uses the same flow as the Tasks page
  const [completingTask, setCompletingTask] = useState<Task | null>(null)
  const [taskToast, setTaskToast] = useState('')
  const startCompleteTask = (t: Task) => (t.interactionId === null ? setCompletingTask(t) : setTaskToast(completionMessage(t.id, completeTask(t.id))))

  const accounts = state.accounts.filter((a) => a.clientId === client.id)
  const acctIds = accounts.map((a) => a.id)
  const txns = state.transactions.filter((t) => acctIds.includes(t.accountId)).sort((a, b) => +new Date(b.date) - +new Date(a.date))
  const interactions = state.interactions.filter((i) => i.clientId === client.id).sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
  const tasks = state.tasks.filter((t) => t.clientId === client.id)
  const openTasks = tasks.filter((t) => t.status !== 'Done')
  const goals = state.goals.filter((g) => g.clientId === client.id)
  const risk = state.risk.find((r) => r.clientId === client.id)
  const acctType = (id: string) => state.accounts.find((a) => a.id === id)?.type ?? '—'
  const totalSGD = accounts.filter((a) => a.currency === 'SGD').reduce((s, a) => s + a.currentBalance, 0)

  const initials = `${client.firstName[0] ?? ''}${client.lastName[0] ?? ''}`.toUpperCase()

  // AI case summary (ClientInsight): cached per client, regenerated when missing, older than 24h, or after a new interaction
  const insight = state.insights.find((x) => x.clientId === client.id) ?? null
  const summaryGenerating = Boolean(state.insightsGenerating[client.id])
  const summary = insight ? insight.summary.split('\n').filter(Boolean) : []
  const clientInteractionCount = state.interactions.filter((x) => x.clientId === client.id).length
  useEffect(() => { requestCaseSummary(client.id) }, [client.id, clientInteractionCount])

  const goalPct = goalProgress // currentAmount / targetAmount × 100, computed at read time

  const agentUser = state.users.find((u) => u.id === client.agentId)
  const agentLinked = isAdmin && !readOnlyView && Boolean(agentUser)
  if (showAgent && agentUser) return <AgentOverview agent={agentUser} backLabel={`${client.firstName} ${client.lastName}`} onBack={() => setShowAgent(false)} onViewChurnDetails={onViewChurnDetails} />

  return (
    <div className="enter min-w-0 space-y-4">
        <button onClick={onBack} className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim hover:text-fg cursor-pointer">← {backLabel}</button>

        {deactivated && <div role="status" className="border border-line bg-panel-2 px-4 py-2.5 font-mono text-[11px] text-fg-dim">This client has been <span className="text-fg">Deleted</span> — the profile is view-only and no actions can be taken on it.</div>}

        {/* Normal onboarding — identity verification happens after the profile exists: request → client submits document → verify */}
        {client.verificationStatus !== 'Verified' && !deactivated && (
          <div className={`flex flex-wrap items-center justify-between gap-3 border px-4 py-3 ${client.verificationStatus === 'Rejected' ? 'border-danger/40 bg-danger-dim/40' : 'border-amber/40 bg-amber-dim/40'}`}>
            <div className="font-mono text-[11px] leading-relaxed">
              <div className={`uppercase tracking-[0.12em] ${client.verificationStatus === 'Rejected' ? 'text-danger' : 'text-amber'}`}>Identity Verification: {verifying ? 'Verifying…' : client.verificationStatus}</div>
              <div className="mt-0.5 text-fg-dim">
                {verifying ? 'Checking the submitted document against the client profile…'
                  : client.verificationStatus === 'Rejected' ? `Rejected — ${client.verificationReason ?? 'verification failed'}. Request a new document from the client.`
                  : client.verificationRequestedAt ? `Requested ${fmtDate(client.verificationRequestedAt)} — awaiting the client's NRIC / passport.`
                  : 'Not yet requested. Accounts can be opened once the client is verified.'}
              </div>
            </div>
            {canEdit && !verifying && (
              <div className="flex gap-2">
                {client.verificationStatus === 'Pending' && client.verificationRequestedAt && <Button size="sm" variant="primary" onClick={() => setSubmitDoc({ docType: client.idType ?? 'NRIC', fileName: '' })}>Record Client Submission</Button>}
                {(client.verificationStatus === 'Rejected' || !client.verificationRequestedAt) && <Button size="sm" variant={client.verificationRequestedAt ? 'default' : 'primary'} onClick={() => requestIdentityVerification(client.id)}>{client.verificationStatus === 'Rejected' ? 'Request Again' : 'Request Identity Verification'}</Button>}
              </div>
            )}
          </div>
        )}
        {submitDoc && (
          <Modal title={`Client Document · ${client.id}`} onClose={() => setSubmitDoc(null)} centered>
            <div className="space-y-4">
              <div className="font-mono text-[10px] leading-relaxed text-fg-dim">Record the identity document the client submitted. Verification runs as soon as it is saved.</div>
              <DocumentUpload docType={submitDoc.docType} fileName={submitDoc.fileName} onDocType={(t) => setSubmitDoc({ docType: t, fileName: '' })} onUpload={(name) => setSubmitDoc((d) => (d ? { ...d, fileName: name } : d))} extraction={false} />
              <div className="flex justify-end gap-2">
                <Button onClick={() => setSubmitDoc(null)}>Cancel</Button>
                <Button variant="primary" disabled={!submitDoc.fileName} onClick={async () => {
                  submitIdentityDocument(client.id, submitDoc)
                  setSubmitDoc(null)
                  setVerifying(true)
                  await verifyClient(client.id)
                  setVerifying(false)
                }}>Submit &amp; Verify</Button>
              </div>
            </div>
          </Modal>
        )}

        {/* Header: avatar + personal details */}
        <Panel title={client.id} right={
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDetailsMode('view')}>View Full Details</Button>
            {canEdit && <Button size="sm" variant="ghost" onClick={() => setDetailsMode('edit')}>Edit</Button>}
            {canEdit && client.status !== 'Deactivated' && <Button size="sm" variant="danger" onClick={() => setConfirmDeleteClient(true)}>Delete</Button>}
          </div>
        }>
          <div className="p-5">
            <div className="flex items-start gap-4">
              <div className="w-16 h-16 shrink-0 border border-line bg-panel-2 flex items-center justify-center font-mono text-xl font-semibold text-signal">{initials}</div>
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h1 className="text-2xl font-mono font-semibold text-fg">{client.firstName} {client.lastName}</h1>
                    <div className="font-mono text-[11px] text-fg-dim mt-1">Relationship agent: {agentLinked ? <button onClick={() => setShowAgent(true)} className="cursor-pointer text-signal underline-offset-2 hover:underline">{userName(state.users, client.agentId)}</button> : userName(state.users, client.agentId)} · onboarded {fmtDate(client.createdAt)}</div>
                  </div>
                  {/* Sits on the right of the header; contents are left-aligned within it */}
                  <div className="flex flex-col items-start gap-1.5">
                    <Badge tone={client.status === 'Active' ? 'signal' : 'neutral'}>{client.status === 'Deactivated' ? 'Deleted' : client.status}</Badge>
                    {/* Churn risk summary — the full analysis lives on the Churn Risk page */}
                    {risk && !deactivated && (
                      <div className="mt-2 flex flex-col items-start gap-1 text-left">
                        <span className="font-mono text-[11px] uppercase tracking-[0.12em]">
                          <span className="text-fg-faint">Churn Risk · </span>
                          <span className={TEXT[riskTone(risk.riskLevel)]}>{riskLabel(risk.riskLevel)}</span>
                        </span>
                        {onViewChurnDetails && risk.riskLevel === 'High' && <button onClick={() => onViewChurnDetails(client.id)} className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg cursor-pointer">View details →</button>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Personal details only; the complete record opens from "View Full Details" */}
            <div className="mt-4"><ClientDetailSections client={client} only="Personal Details" /></div>
          </div>
        </Panel>

        {/* Client workspace cards */}
        {/* Read-only view (admin drill-down) shows the workspace cards without any edit controls */}
        {!isAdmin && <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* Goals */}
          <DashCard title="Goals" count={goals.length} tone="violet" onClick={() => setOpen('goals')}>
            {goals.length === 0 ? <div className="font-mono text-[11px] text-fg-faint">No goals tracked</div> : (
              <div className="space-y-3">
                {goals.slice(0, 2).map((g) => (
                  <div key={g.id}>
                    <div className="flex items-center justify-between text-[12px]"><span className="text-fg">{g.goalName}</span><span className="font-mono text-fg-dim tnum">{goalPct(g).toFixed(0)}%</span></div>
                    <div className="mt-1 h-1 bg-line-soft"><div className="h-full bg-violet" style={{ width: `${goalPct(g)}%` }} /></div>
                  </div>
                ))}
                {goals.length > 2 && <div className="font-mono text-[10px] text-fg-faint">+{goals.length - 2} more</div>}
              </div>
            )}
          </DashCard>

          {/* Interactions */}
          <DashCard title="Interactions" count={interactions.length} tone="cyan" onClick={() => setOpen('interactions')}>
            {interactions.length === 0 ? <div className="font-mono text-[11px] text-fg-faint">No interactions logged</div> : (
              <div className="space-y-2">
                {interactions.slice(0, 2).map((i) => (
                  <div key={i.id} className="flex items-start gap-2">
                    <Badge tone={iTone(i.type)}>{i.type}</Badge>
                    <span className="text-[12px] text-fg-dim line-clamp-1 flex-1 min-w-0">{i.notes}</span>
                  </div>
                ))}
                <div className="font-mono text-[10px] text-fg-faint">last {fmtDate(interactions[0].createdAt)}</div>
              </div>
            )}
          </DashCard>

          {/* Tasks */}
          <DashCard title="Tasks" count={`${openTasks.length} open`} tone={openTasks.some((t) => t.priority === 'High') ? 'danger' : 'signal'} onClick={() => setOpen('tasks')}>
            {tasks.length === 0 ? <div className="font-mono text-[11px] text-fg-faint">No tasks</div> : (
              <div className="space-y-2">
                {(openTasks.length ? openTasks : tasks).slice(0, 2).map((t) => (
                  <div key={t.id} className="flex items-start gap-2">
                    <Badge tone={pTone(t.priority)}>{t.priority}</Badge>
                    <span className="text-[12px] text-fg-dim line-clamp-1 flex-1 min-w-0">{t.notes}</span>
                  </div>
                ))}
                <div className="font-mono text-[10px] text-fg-faint">{openTasks.length} open · {tasks.length - openTasks.length} done</div>
              </div>
            )}
          </DashCard>

          {/* Accounts */}
          <DashCard title="Accounts" count={accounts.length} tone="cyan" onClick={() => setOpen('accounts')}>
            {accounts.length === 0 ? <div className="font-mono text-[11px] text-fg-faint">No accounts opened</div> : (
              <div className="space-y-2">
                {accounts.slice(0, 2).map((account) => (
                  <div key={account.id} className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-fg-dim">{account.id} · {account.type}</span>
                    <span className="flex items-center gap-2"><span className="tnum text-fg">{fmtMoney(account.currentBalance, account.currency)}</span><Badge tone={accountTone(account.status)}>{account.status}</Badge></span>
                  </div>
                ))}
              </div>
            )}
          </DashCard>

          {/* Transactions */}
          <DashCard title="Transactions" count={txns.length} tone="signal" onClick={() => setOpen('txns')}>
            {txns.length === 0 ? <div className="font-mono text-[11px] text-fg-faint">No transactions</div> : (
              <div className="space-y-2">
                <CashFlowChart txns={txns} compact />
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="text-fg-dim truncate">{txns[0].description}</span>
                  <span className={`tnum ${txns[0].type === 'Deposit' ? 'text-signal' : 'text-fg'}`}>{txns[0].type === 'Deposit' ? '+' : '−'}{fmtMoney(txns[0].amount, txns[0].currency)}</span>
                </div>
              </div>
            )}
          </DashCard>

          {/* Case summary */}
          <DashCard title="Case Summary" tone="amber" onClick={() => setOpen('summary')}>
            {summaryGenerating || !insight ? (
              <div className="flex items-center gap-2 font-mono text-[11px] text-violet"><span className="inline-block h-1.5 w-1.5 animate-pulse bg-violet" /> Generating AI case summary…</div>
            ) : (
              <div className="space-y-2">
                <p className="text-[13px] text-fg-dim leading-relaxed line-clamp-3">{summary.join(' ')}</p>
                <div className="font-mono text-[10px] text-fg-faint">Generated {fmtTime(insight.generatedAt)}</div>
              </div>
            )}
          </DashCard>
        </div>}

      {detailsMode && (
        <ClientFullDetailsModal
          client={client}
          mode={detailsMode}
          canEdit={canEdit}
          onModeChange={setDetailsMode}
          onClose={() => setDetailsMode(null)}
          onSave={(patch) => { const r = updateClient(client.id, patch); if (r.ok) setDetailsMode('view'); return r }}
        />
      )}

      {completingTask && (
        <CompleteTaskModal
          task={completingTask}
          clientName={`${client.firstName} ${client.lastName}`}
          onClose={() => setCompletingTask(null)}
          onComplete={(interaction) => { setTaskToast(completionMessage(completingTask.id, completeTask(completingTask.id, interaction))); setCompletingTask(null) }}
        />
      )}
      {taskToast && <Toast message={taskToast} onClose={() => setTaskToast('')} />}

      {/* ── Expanded card modals ── */}
      {open === 'goals' && (
        <Modal title={`Goals · ${client.firstName} ${client.lastName}`} onClose={() => setOpen(null)} wide centered viewport>
          {goals.length === 0 ? <Empty label="No goals tracked" /> : (
            <div className="space-y-5">
              {goals.map((g) => (
                <div key={g.id} role="button" tabIndex={0} onClick={() => setViewGoalId(g.id)} onKeyDown={(e) => { if (e.key === 'Enter') setViewGoalId(g.id) }} className="cursor-pointer border border-line-soft p-4 transition-colors hover:border-violet">
                  <div className="flex items-center justify-between"><div className="flex items-center gap-2"><Badge tone="violet">{g.goalType}</Badge><span className="text-[14px] text-fg">{g.goalName}</span></div><Badge tone={g.status === 'Active' ? 'signal' : 'neutral'}>{g.status}</Badge></div>
                  <div className="mt-3 h-1.5 bg-line-soft"><div className="h-full bg-violet" style={{ width: `${goalPct(g)}%` }} /></div>
                  <div className="flex items-center justify-between mt-2 font-mono text-[11px] text-fg-dim tnum"><span>{fmtMoney(g.currentAmount, 'SGD')} / {fmtMoney(g.targetAmount, 'SGD')}</span><span>{goalPct(g).toFixed(0)}% · target {fmtDate(g.targetDate)}</span></div>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {viewGoalId && (() => {
        const g = goals.find((x) => x.id === viewGoalId)
        if (!g) return null
        // Everything captured through Log Interaction → Goal Discussion for this goal
        const discussions = interactions.filter((i) => i.goalId === g.id)
        const account = g.accountId ? state.accounts.find((a) => a.id === g.accountId) : null
        const remaining = Math.max(0, g.targetAmount - g.currentAmount)
        const monthsLeft = Math.max(0, Math.ceil((+new Date(g.targetDate) - Date.now()) / (30.44 * DAY_MS)))
        const monthly = remaining > 0 && monthsLeft > 0 ? remaining / monthsLeft : 0
        return (
          <Modal title={`Goal Details · ${g.goalName}`} onClose={() => setViewGoalId(null)} wide centered>
            <div className="space-y-4">
              <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
                <KeyVal k="Goal Name" v={g.goalName} mono={false} />
                <KeyVal k="Goal Type" v={<Badge tone="violet">{g.goalType}</Badge>} />
                <KeyVal k="Status" v={<Badge tone={g.status === 'Active' ? 'cyan' : g.status === 'Completed' ? 'signal' : 'neutral'}>{g.status}</Badge>} />
                <KeyVal k="Current Amount" v={fmtMoney(g.currentAmount, 'SGD')} />
                <KeyVal k="Target Amount" v={fmtMoney(g.targetAmount, 'SGD')} />
                <KeyVal k="Remaining" v={fmtMoney(remaining, 'SGD')} />
                <KeyVal k="Target Date" v={`${fmtDate(g.targetDate)}${g.status === 'Active' ? ` · ${monthsLeft} mo left` : ''}`} />
                <KeyVal k="Required Monthly Saving" v={g.status === 'Active' && monthly > 0 ? fmtMoney(monthly, 'SGD') : '—'} />
                <KeyVal k="Created" v={fmtDate(g.createdAt)} />
                <div className="sm:col-span-3"><KeyVal k="Linked Account" v={account ? `${account.id} · ${account.type} · ${fmtMoney(account.currentBalance, account.currency)}` : 'Not linked'} /></div>
              </div>
              <div>
                <div className="h-1.5 bg-line-soft"><div className="h-full bg-violet" style={{ width: `${goalPct(g)}%` }} /></div>
                <div className="mt-1.5 font-mono text-[11px] text-fg-dim tnum">{goalPct(g).toFixed(0)}% of target</div>
              </div>
              <div>
                <h4 className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim mb-2">Goal Discussions · {discussions.length}</h4>
                {discussions.length === 0 ? <Empty label="No goal discussions logged for this goal" /> : (
                  <ul className="space-y-2">
                    {discussions.map((i) => (
                      <li key={i.id} className="border border-line-soft px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-fg-faint">
                          <span>{i.id} · {fmtDate(i.createdAt)} · {i.channel} · {userName(state.users, i.agentId)}</span>
                          <Badge tone={oTone(i.outcome)}>{i.outcome}</Badge>
                        </div>
                        <p className="mt-1.5 text-[13px] leading-relaxed text-fg-dim">{i.notes}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button onClick={() => setViewGoalId(null)}>Close</Button>
                {!readOnly && g.status === 'Active' && <Button variant="primary" onClick={() => { setLogGoalId(g.id); setViewGoalId(null); setOpen(null); setShowLog(true) }}>+ Log Goal Discussion</Button>}
              </div>
            </div>
          </Modal>
        )
      })()}

      {open === 'interactions' && (
        <Modal title={`Interaction History · ${interactions.length}`} onClose={() => setOpen(null)} wide centered viewport>
          {!readOnly && <div className="flex justify-end mb-3"><Button size="sm" variant="primary" onClick={() => { setOpen(null); setShowLog(true) }}>+ Log Interaction</Button></div>}
          {interactions.length === 0 ? <Empty label="No interactions logged" /> : (
            <ul className="space-y-3">
              {interactions.map((i) => <InteractionRow key={i.id} interaction={i} canManageComplaint={canEdit} highlighted={i.id === initialInteractionId} />)}
            </ul>
          )}
        </Modal>
      )}

      {open === 'tasks' && (
        <Modal title={`Tasks · ${openTasks.length} open`} onClose={() => setOpen(null)} wide centered viewport>
          {tasks.length === 0 ? <Empty label="No tasks" /> : (
            <ul className="space-y-2">
              {tasks.map((t) => (
                <li key={t.id} className={`flex items-start justify-between gap-3 border border-line-soft px-4 py-3 ${t.status === 'Done' ? 'opacity-50' : ''}`}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap"><span className="font-mono text-[11px] text-fg-dim">{t.id}</span><Badge tone={pTone(t.priority)}>{t.priority}</Badge><Badge tone={t.source === 'system' ? 'violet' : 'cyan'}>{t.source}</Badge></div>
                    <div className="text-[13px] text-fg-dim mt-1">{t.notes}</div>
                    <div className="font-mono text-[10px] text-fg-faint mt-0.5">due {fmtDate(t.dueDate)}</div>
                  </div>
                  {t.status === 'Done'
                    ? <Badge tone="signal">Completed</Badge>
                    : readOnly
                      ? <Badge tone={sTone(t.status)}>{t.status}</Badge>
                      : <Button size="sm" className="shrink-0" onClick={() => startCompleteTask(t)}>Complete Task</Button>}
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}

      {open === 'accounts' && (
        <Modal title={`Accounts · ${client.id}`} onClose={() => setOpen(null)} wide centered viewport>
          {!readOnly && (
            <div className="flex items-center justify-end gap-3 mb-3">
              <Button size="sm" variant="primary" onClick={() => { setOpen(null); setShowAcct(true) }}>+ Account</Button>
            </div>
          )}
          {accounts.length === 0 ? <Empty label="No accounts opened" /> : (
            <table className="w-full text-[13px]">
              <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-3 py-2">Account ID</th><th className="text-left font-normal px-3 py-2">Type</th><th className="text-left font-normal px-3 py-2">Opened</th><th className="text-right font-normal px-3 py-2">Balance</th><th className="text-left font-normal px-3 py-2 pl-5">Status</th><th className="text-right font-normal px-3 py-2">Actions</th></tr></thead>
              <tbody>{accounts.map((a) => (
                <tr key={a.id} className="border-b border-line-soft"><td className="px-3 py-2.5 font-mono text-fg">{a.id}</td><td className="px-3 py-2.5 text-fg-dim">{a.type}</td><td className="px-3 py-2.5 font-mono text-fg-faint">{fmtDate(a.openedAt)}</td><td className="px-3 py-2.5 text-right font-mono tnum text-fg">{fmtMoney(a.currentBalance, a.currency)}</td><td className="px-3 py-2.5 pl-5"><Badge tone={accountTone(a.status)}>{a.status}</Badge></td><td className="px-3 py-2.5 text-right"><div className="flex justify-end gap-1.5"><Button size="sm" variant="ghost" onClick={() => setViewAccountId(a.id)}>View</Button></div></td></tr>
              ))}</tbody>
            </table>
          )}
        </Modal>
      )}

      {open === 'txns' && (
        <Modal title={`Transactions · ${client.id}`} onClose={() => { setOpen(null); setTxnAccount(null) }} wide centered viewport>
          <TransactionsView accounts={accounts} initialAccountId={txnAccount} />
        </Modal>
      )}

      {open === 'summary' && (
        <Modal title={`Case Summary · ${client.firstName} ${client.lastName}`} onClose={() => setOpen(null)} wide centered viewport>
          <div className="space-y-4">
            {summaryGenerating || !insight ? (
              <div className="flex items-center gap-2 border border-violet/40 bg-violet/10 px-3 py-3 font-mono text-[11px] text-violet">
                <span className="inline-block h-2 w-2 animate-pulse bg-violet" /> Generating AI case summary… the latest client snapshot is being summarised.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.12em]">
                  <span className="flex items-center gap-2 text-violet"><span className="w-1.5 h-1.5 rounded-full bg-violet" /> AI-generated client insight</span>
                  <span className="normal-case tracking-normal text-fg-faint">{insight.insightId}</span>
                </div>
                <ul className="space-y-2.5">{summary.map((s, i) => <li key={i} className="text-[14px] text-fg leading-relaxed flex gap-2"><span className="text-fg-faint">▸</span>{s}</li>)}</ul>
                <div className="grid sm:grid-cols-2 gap-x-8 border-t border-line-soft pt-1">
                  <KeyVal k="Generated At" v={fmtTime(insight.generatedAt)} />
                  <KeyVal k="Model Version" v={insight.modelVersion} />
                </div>
              </>
            )}
            {risk && risk.riskLevel === 'High' && (
              <div className="border border-danger/40 bg-danger-dim/40 p-3">
                <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-danger mb-1.5">Suggested retention actions</div>
                <ul className="space-y-1">{risk.suggestedActions.map((a, i) => <li key={i} className="text-[13px] text-signal flex gap-2"><span>▸</span>{a}</li>)}</ul>
              </div>
            )}
          </div>
        </Modal>
      )}

      {showAcct && (
        <Modal title={`Add Account · ${client.id}`} onClose={() => { setShowAcct(false); setOpen('accounts') }} centered>
          <NewAccountForm
            client={client}
            onCancel={() => { setShowAcct(false); setOpen('accounts') }}
            onSubmit={(data) => { const r = createAccount({ ...data, clientId: client.id }); if (r.ok) { setShowAcct(false); setOpen('accounts') } return r }}
          />
        </Modal>
      )}
      {viewAccountId && (() => {
        const a = state.accounts.find((x) => x.id === viewAccountId)
        if (!a) return null
        return (
          <Modal title={`Account Details · ${a.id}`} onClose={() => setViewAccountId(null)} wide centered>
            <div className="space-y-4">
              <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
                <KeyVal k="Account ID" v={a.id} />
                <KeyVal k="Account Type" v={a.type} mono={false} />
                <KeyVal k="Status" v={<Badge tone={accountTone(a.status)}>{a.status}</Badge>} />
                <KeyVal k="Opening Date" v={fmtDate(a.openedAt)} />
                <KeyVal k="Initial Deposit" v={fmtMoney(a.initialDeposit, a.currency)} />
                <KeyVal k="Current Balance" v={fmtMoney(a.currentBalance, a.currency)} />
                <KeyVal k="Currency" v={a.currency} />
                <KeyVal k="Branch ID" v={a.branchId} />
                {a.status === 'Closed' && <KeyVal k="Closed" v={`${fmtDate(a.closedAt ?? a.openedAt)} · ${a.closureReason ?? '—'}`} mono={false} />}
              </div>
              <div className="border border-line-soft p-3">
                <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Balance Trend – Last 30 Days</div>
                <BalanceTrendChart account={a} txns={state.transactions} />
              </div>
              <div className="flex justify-end gap-2">
                {!readOnly && a.status !== 'Closed' && <Button variant="danger" onClick={() => { setViewAccountId(null); startCloseAccount(a) }}>Close Account</Button>}
                <Button variant="primary" onClick={() => { setTxnAccount(a.id); setViewAccountId(null); setOpen('txns') }}>View Transactions</Button>
              </div>
            </div>
          </Modal>
        )
      })()}
      {closeBlocked && (
        <Modal title={`Close Account · ${closeBlocked.id}`} onClose={() => setCloseBlocked(null)} centered>
          <div className="space-y-4">
            <div role="alert" className="border border-amber/40 bg-amber-dim/40 px-3 py-3 text-[13px] leading-relaxed text-fg">
              This account can't be closed yet. Its current balance is <span className="font-mono text-amber">{fmtMoney(closeBlocked.currentBalance, closeBlocked.currency)}</span> — the balance must be zero before the account can be closed.
            </div>
            <div className="flex justify-end"><Button onClick={() => setCloseBlocked(null)}>OK</Button></div>
          </div>
        </Modal>
      )}
      {showLog && <Modal title={`Log Interaction · ${client.id}`} onClose={() => { setShowLog(false); setLogGoalId(null) }} wide centered><LogInteractionForm clients={[client]} presetGoalId={logGoalId} onSubmit={(d, goal) => { logInteraction(d, goal); setShowLog(false); setLogGoalId(null) }} /></Modal>}
      {confirmDeleteClient && (
        <ConfirmDialog
          title="Delete Client"
          message={`Delete ${client.firstName} ${client.lastName}? This cannot be undone. The profile, accounts and history are retained for audit purposes.`}
          confirmLabel="Delete Client"
          destructive
          onClose={() => setConfirmDeleteClient(false)}
          onConfirm={() => { setConfirmDeleteClient(false); deleteClient(client.id) }}
        />
      )}
      {accountToClose && (
        <Modal title={`Close Account · ${accountToClose}`} onClose={() => setAccountToClose(null)} centered>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (closeReason.trim() && closeAccount(accountToClose, closeReason).ok) setAccountToClose(null) }}>
            <p className="text-[13px] leading-relaxed text-fg-dim">The balance is zero. Closing marks the account as <span className="text-fg">Closed</span>; it stays in the account history for recordkeeping.</p>
            <Field label="Closure Reason *"><Textarea rows={3} value={closeReason} onChange={(e) => setCloseReason(e.target.value)} placeholder="e.g. Client requested closure; funds moved to ACC-…" autoFocus /></Field>
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setAccountToClose(null)}>Cancel</Button>
              <Button variant="danger" type="submit" disabled={!closeReason.trim()}>Close Account</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}

/* Appendix 2 rules shown inline while typing (empty fields are reported on submit, not while the form is fresh) */
const liveError = (field: ClientFieldKey, value: string | undefined, ctx: { country?: string } = {}) => (String(value ?? '').trim() ? validateClientField(field, value, ctx) : null)
const fieldErrorCls = (error: string | null | undefined) => (error ? 'border-danger' : '')
function FieldError({ error }: { error?: string | null }) {
  return error ? <div role="alert" className="mt-1 font-mono text-[10px] leading-snug text-danger">✕ {error}</div> : null
}

/* Option lists shared by client onboarding and the Full Details edit form */
const ID_TYPE_OPTIONS = ['NRIC', 'Passport']
const EMPLOYMENT_STATUS_OPTIONS = ['Employed', 'Self-Employed', 'Unemployed', 'Retired', 'Student']
const INCOME_SOURCE_OPTIONS = ['Salary', 'Business Income', 'Investments', 'Pension', 'Family Support']
const INCOME_BRACKET_OPTIONS = ['Below SGD 30,000', 'SGD 30,000–49,999', 'SGD 50,000–74,999', 'SGD 75,000–99,999', 'SGD 100,000–149,999', 'SGD 150,000 and above']

type ClientDetailKey = 'lastName' | 'firstName' | 'gender' | 'dob' | 'nationality' | 'email' | 'phone' | 'address' | 'city' | 'state' | 'country' | 'postalCode' | 'idType' | 'nric' | 'employmentStatus' | 'occupation' | 'employerName' | 'sourceOfIncome' | 'annualIncomeBracket'
type ClientDetailField = { key: ClientDetailKey; label: string; type?: 'text' | 'email' | 'date'; options?: string[]; mono?: boolean; wide?: boolean }

// Single source for both the read-only view and the edit form, so the sections always match
// Same sections and order as the onboarding Review step, so a created client reads the way it was checked
const CLIENT_DETAIL_SECTIONS: { title: string; fields: ClientDetailField[] }[] = [
  { title: 'Personal Details', fields: [
    { key: 'lastName', label: 'Last Name' },
    { key: 'firstName', label: 'First Name' },
    { key: 'dob', label: 'Date of Birth', type: 'date' },
    { key: 'gender', label: 'Gender', options: GENDER_OPTIONS },
    { key: 'nationality', label: 'Nationality' },
  ] },
  { title: 'Contact Information', fields: [
    { key: 'email', label: 'Email Address', type: 'email', mono: true },
    { key: 'phone', label: 'Mobile Number', mono: true },
  ] },
  { title: 'Residential Address', fields: [
    { key: 'address', label: 'Address', wide: true },
    { key: 'city', label: 'City' },
    { key: 'state', label: 'State' },
    { key: 'country', label: 'Country' },
    { key: 'postalCode', label: 'Postal Code', mono: true },
  ] },
  { title: 'Employment & Income Information', fields: [
    { key: 'employmentStatus', label: 'Employment Status', options: EMPLOYMENT_STATUS_OPTIONS },
    { key: 'occupation', label: 'Occupation' },
    { key: 'employerName', label: 'Employer Name' },
    { key: 'sourceOfIncome', label: 'Source of Income', options: INCOME_SOURCE_OPTIONS },
    { key: 'annualIncomeBracket', label: 'Annual Income Bracket', options: INCOME_BRACKET_OPTIONS },
  ] },
  { title: 'Identity Document', fields: [
    { key: 'idType', label: 'Document Type', options: ID_TYPE_OPTIONS },
    { key: 'nric', label: 'NRIC / Passport Number', mono: true },
  ] },
]
// Passport-only details come from the identity document on file (read-only)
const PASSPORT_DOC_FIELDS: [string, string][] = [['countryOfIssue', 'Country of Issue'], ['dateOfIssue', 'Date of Issue'], ['expiryDate', 'Expiry Date']]
const RULE_KEYS: ClientDetailKey[] = ['lastName', 'firstName', 'gender', 'dob', 'email', 'phone', 'address', 'city', 'state', 'country', 'postalCode', 'occupation', 'employerName']

function ClientDetailSections({ client, only }: { client: Client; only?: string }) {
  const { state } = useStore()
  const doc = [...state.docs].reverse().find((d) => d.clientId === client.id)
  const docFields = client.idType === 'Passport' ? PASSPORT_DOC_FIELDS.map(([k, label]) => [label, doc?.extractedData[k] ? (k === 'countryOfIssue' ? doc.extractedData[k] : fmtDate(doc.extractedData[k])) : '—']) : []
  const display = (key: ClientDetailKey) => {
    const value = client[key]
    if (!value) return '—'
    return key === 'dob' ? fmtDate(String(value)) : String(value)
  }
  return (
    <div className="space-y-4">
      {CLIENT_DETAIL_SECTIONS.filter((section) => !only || section.title === only).map((section) => (
        <section key={section.title} className="border border-line-soft">
          <h4 className="border-b border-line-soft bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">{section.title}</h4>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8 px-4 py-1">
            {section.fields.map((field) => (
              <div key={field.key} className={field.wide ? 'sm:col-span-2 lg:col-span-3' : ''}><KeyVal k={field.label} v={display(field.key)} mono={Boolean(field.mono)} /></div>
            ))}
            {section.title === 'Identity Document' && docFields.map(([label, value]) => <div key={label}><KeyVal k={label} v={value} /></div>)}
          </div>
        </section>
      ))}
    </div>
  )
}

function ClientFullDetailsModal({ client, mode, canEdit, onModeChange, onClose, onSave }: { client: Client; mode: 'view' | 'edit'; canEdit: boolean; onModeChange: (mode: 'view' | 'edit') => void; onClose: () => void; onSave: (patch: Partial<Client>) => UpdateClientResult }) {
  const [saveError, setSaveError] = useState<{ message: string; field?: string } | null>(null)
  const initial = () => {
    const values = {} as Record<ClientDetailKey, string>
    CLIENT_DETAIL_SECTIONS.forEach((section) => section.fields.forEach((field) => { values[field.key] = String(client[field.key] ?? '') }))
    return { ...values, status: client.status }
  }
  const [f, setF] = useState(initial)
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }))
  // Appendix 2 rules while editing (postal code is checked against the country being entered)
  const editRuleError = (key: ClientDetailKey) => (RULE_KEYS.includes(key) ? liveError(key as ClientFieldKey, f[key], { country: f.country }) : null)
  const cancelEdit = () => { setF(initial()); onModeChange('view') }
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    const patch: Partial<Client> = { status: f.status as Client['status'] }
    ;(Object.keys(f) as (ClientDetailKey | 'status')[]).forEach((k) => { if (k !== 'status') (patch as Record<string, string>)[k] = f[k].trim() })
    const result = onSave(patch)
    setSaveError(result.ok ? null : { message: result.error, field: result.field })
  }
  const name = `${client.firstName} ${client.lastName}`

  if (mode === 'view') {
    return (
      <Modal title={`Client Details · ${name}`} onClose={onClose} wide centered viewport hideClose>
        <div className="space-y-4">
          <ClientDetailSections client={client} />
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Close</Button>
            {canEdit && <Button variant="primary" onClick={() => onModeChange('edit')}>Edit</Button>}
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={`Edit Client · ${name}`} onClose={onClose} wide centered viewport hideClose>
      <form className="space-y-4" onSubmit={save}>
        {saveError && <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2 font-mono text-[11px] text-danger">✕ Changes not saved — {saveError.message}</div>}
        {CLIENT_DETAIL_SECTIONS.map((section) => (
          <section key={section.title} className="border border-line-soft">
            <h4 className="border-b border-line-soft bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">{section.title}</h4>
            <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {section.fields.map((field) => (
                <div key={field.key} className={field.wide ? 'sm:col-span-2 lg:col-span-3' : ''}>
                  <Field label={field.label}>
                    {field.options ? (
                      <Select value={f[field.key]} onChange={(e) => set(field.key, e.target.value)}>
                        <option value="" disabled>Select</option>
                        {!field.options.includes(f[field.key]) && f[field.key] && <option>{f[field.key]}</option>}
                        {field.options.map((option) => <option key={option}>{option}</option>)}
                      </Select>
                    ) : (
                      <Input type={field.type ?? 'text'} value={f[field.key]} onChange={(e) => { set(field.key, field.key === 'nric' ? e.target.value.toUpperCase() : e.target.value); if (saveError?.field === field.key) setSaveError(null) }} className={saveError?.field === field.key || editRuleError(field.key) ? 'border-danger' : ''} />
                    )}
                  </Field>
                  <FieldError error={editRuleError(field.key)} />
                </div>
              ))}
            </div>
          </section>
        ))}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="w-44">
            <Field label="Client Status">
              <Select value={f.status} onChange={(e) => set('status', e.target.value)}>
                <option>Active</option><option value="Deactivated">Deleted</option>
              </Select>
            </Field>
          </div>
          <div className="flex gap-2">
            <Button type="button" onClick={cancelEdit}>Cancel</Button>
            <Button variant="primary" type="submit">Save</Button>
          </div>
        </div>
      </form>
    </Modal>
  )
}

// Manual entry uses the same sections, order and address format as the onboarding Review step
function NewClientForm({ defaultAgent, agents, canPickAgent, onSubmit, documentType = 'NRIC', onDocumentType, initialData, formId, hideActions = false, footer }: { defaultAgent: string; agents: { id: string; name: string }[]; canPickAgent: boolean; onSubmit: (d: any) => void; documentType?: 'NRIC' | 'Passport'; onDocumentType?: (t: 'NRIC' | 'Passport') => void; initialData?: Record<string, string>; formId?: string; hideActions?: boolean; footer?: React.ReactNode }) {
  const [f, setF] = useState({
    firstName: '',
    lastName: '',
    nric: '',
    dob: '',
    gender: '',
    nationality: 'Singaporean',
    countryOfIssue: '',
    dateOfIssue: '',
    expiryDate: '',
    email: '',
    phone: '',
    addressLine1: '',
    addressLine2: '',
    city: documentType === 'NRIC' ? 'Singapore' : '',
    state: '',
    country: documentType === 'NRIC' ? 'Singapore' : '',
    postalCode: '',
    employmentStatus: '',
    occupation: '',
    employerName: '',
    sourceOfIncome: '',
    annualIncomeBracket: '',
    ...initialData,
    agentId: defaultAgent,
  })
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }))
  const title = (t: string) => <div className="mb-4 font-mono text-[11px] uppercase tracking-[0.14em] text-fg">{t}</div>
  const text = (k: keyof typeof f, label: string, rule?: ClientFieldKey, extra: Partial<React.ComponentProps<typeof Input>> = {}, ctx: { country?: string } = {}) => {
    const error = rule ? liveError(rule, f[k], ctx) : null
    return <div><Field label={label}><Input value={f[k]} onChange={(e) => set(k, k === 'nric' ? e.target.value.toUpperCase() : e.target.value)} className={fieldErrorCls(error)} {...extra} /></Field><FieldError error={error} /></div>
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    // address = street lines; city / state / country / postal code are stored as their own fields
    onSubmit({ ...f, address: [f.addressLine1, f.addressLine2].map((v) => v.trim()).filter(Boolean).join(', ') })
  }
  return (
    <form id={formId} className="space-y-4" onSubmit={submit}>
      <div className="rounded-lg border border-line p-4">
        {title('Contact Information')}
        <div className="grid sm:grid-cols-2 gap-4">
          {text('phone', 'Mobile Number *', 'phone', { required: true, placeholder: 'e.g. +65 9123 4567' })}
          {text('email', 'Email Address *', 'email', { required: true, type: 'email', placeholder: 'e.g. name@email.com' })}
        </div>
      </div>

      <div className="rounded-lg border border-line p-4">
        {title('Employment & Income Information')}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <Field label="Employment Status *">
            <Select value={f.employmentStatus} onChange={(e) => set('employmentStatus', e.target.value)} required>
              <option value="" disabled>Select</option><option>Employed</option><option>Self-Employed</option><option>Unemployed</option><option>Retired</option><option>Student</option>
            </Select>
          </Field>
          {text('occupation', 'Occupation *', 'occupation', { required: true, placeholder: 'e.g. Operations Manager' })}
          {text('employerName', 'Employer Name *', 'employerName', { required: true, placeholder: 'e.g. Employer or business name' })}
          <Field label="Source of Income *">
            <Select value={f.sourceOfIncome} onChange={(e) => set('sourceOfIncome', e.target.value)} required>
              <option value="" disabled>Select</option><option>Salary</option><option>Business Income</option><option>Investments</option><option>Pension</option><option>Family Support</option>
            </Select>
          </Field>
          <Field label="Annual Income Bracket *">
            <Select value={f.annualIncomeBracket} onChange={(e) => set('annualIncomeBracket', e.target.value)} required>
              <option value="" disabled>Select</option><option>Below SGD 30,000</option><option>SGD 30,000–49,999</option><option>SGD 50,000–74,999</option><option>SGD 75,000–99,999</option><option>SGD 100,000–149,999</option><option>SGD 150,000 and above</option>
            </Select>
          </Field>
        </div>
      </div>

      <div className="rounded-lg border border-line p-4">
        {title('Identity Document')}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <Field label="Document Type *">
            <Select value={documentType} onChange={(e) => onDocumentType?.(e.target.value as 'NRIC' | 'Passport')} disabled={!onDocumentType} required>
              <option>NRIC</option><option>Passport</option>
            </Select>
          </Field>
          {text('firstName', 'First Name *', 'firstName', { required: true })}
          {text('lastName', 'Last Name *', 'lastName', { required: true })}
          {text('nric', `${documentType === 'NRIC' ? 'NRIC' : 'Passport'} Number *`, undefined, { required: true, placeholder: documentType === 'NRIC' ? 'S1234567A' : 'E1234567N' })}
          {text('dob', 'Date of Birth *', 'dob', { required: true, type: 'date' })}
          <Field label="Gender *"><Select value={f.gender} onChange={(e) => set('gender', e.target.value)} required><option value="" disabled>Select</option>{GENDER_OPTIONS.map((g) => <option key={g}>{g}</option>)}</Select></Field>
          {text('nationality', 'Nationality *', undefined, { required: true })}
          {documentType === 'Passport' && (
            <>
              {text('countryOfIssue', 'Country of Issue *', undefined, { required: true })}
              {text('dateOfIssue', 'Date of Issue *', undefined, { required: true, type: 'date' })}
              {text('expiryDate', 'Expiry Date *', undefined, { required: true, type: 'date' })}
            </>
          )}
          {canPickAgent && (
            <Field label="Assign Agent">
              <Select value={f.agentId} onChange={(e) => set('agentId', e.target.value)}>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
            </Field>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-line p-4">
        {title('Residential Address')}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {text('addressLine1', 'Address Line 1 *', 'address', { required: true, placeholder: 'e.g. 7 Tampines St 32' })}
          <Field label="Address Line 2" hint="optional"><Input value={f.addressLine2} onChange={(e) => set('addressLine2', e.target.value)} placeholder="e.g. #05-14" /></Field>
          {text('city', 'City *', 'city', { required: true })}
          {text('state', 'State *', 'state', { required: true })}
          {text('country', 'Country *', 'country', { required: true })}
          {text('postalCode', 'Postal Code *', 'postalCode', { required: true }, { country: f.country })}
        </div>
      </div>

      {footer}
      {!hideActions && (
        <div className="flex items-center justify-between pt-1">
          <Button variant="primary" type="submit">Create Profile</Button>
        </div>
      )}
    </form>
  )
}

function NewAccountForm({ client, onCancel, onSubmit }: { client: Client; onCancel: () => void; onSubmit: (d: { type: Account['type']; initialDeposit: number; currency: string; branchId: string }) => { ok: boolean; error?: string } }) {
  const [f, setF] = useState({ type: 'Savings' as Account['type'], initialDeposit: '', currency: 'SGD', branchId: 'BR-012' })
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }))
  const verified = client.verificationStatus === 'Verified'
  const deposit = Number(f.initialDeposit)
  const valid = f.initialDeposit.trim() !== '' && deposit >= 0 && Boolean(f.branchId.trim())
  const header = (
    <div className="grid grid-cols-2 gap-x-6 border border-line-soft bg-panel-2 px-4 py-1">
      <KeyVal k="Client Name" v={`${client.firstName} ${client.lastName}`} mono={false} />
      <KeyVal k="Client ID" v={client.id} />
    </div>
  )
  if (!verified) {
    return (
      <div className="space-y-4">
        {header}
        <div role="alert" className="border border-amber/40 bg-amber-dim/40 px-3 py-3 text-[13px] leading-relaxed text-fg">
          Accounts can only be opened for a <span className="text-signal">Verified</span> client. This client is <span className="font-mono text-amber">{client.verificationStatus}</span> — account creation is unavailable until identity verification is successfully completed.
        </div>
        <div className="flex justify-end"><Button onClick={onCancel}>Back to Accounts</Button></div>
      </div>
    )
  }
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!valid) return; const r = onSubmit({ type: f.type, initialDeposit: deposit, currency: f.currency, branchId: f.branchId }); if (!r.ok) setError(r.error ?? 'Account could not be opened.') }}>
      {header}
      {error && <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2 font-mono text-[11px] text-danger">✕ {error}</div>}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Account Type *"><Select value={f.type} onChange={(e) => set('type', e.target.value)}><option>Savings</option><option>Checking</option><option>Business</option></Select></Field>
        <Field label="Currency *"><Select value={f.currency} onChange={(e) => set('currency', e.target.value)}><option>SGD</option><option>USD</option><option>EUR</option><option>GBP</option></Select></Field>
        <Field label="Initial Deposit *"><Input type="number" min={0} step="0.01" value={f.initialDeposit} onChange={(e) => set('initialDeposit', e.target.value)} placeholder="0.00" /></Field>
        <Field label="Branch ID *"><Input value={f.branchId} onChange={(e) => set('branchId', e.target.value.toUpperCase())} placeholder="e.g. BR-012" /></Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={!valid}>Open Account</Button>
      </div>
    </form>
  )
}

/* ================================================================== *
 * FEATURE 3 — TRANSACTIONS (external core-banking ingestion)
 * ================================================================== */

/* ================================================================== *
 * FEATURE 4 — CHURN RISK PREDICTION & ACTION ENGINE
 * ================================================================== */
export function RiskPage({ onViewClient, initialAgentId = null, onInitialAgentConsumed, focusClientId = null, onFocusConsumed }: { onViewClient?: (clientId: string) => void; initialAgentId?: string | null; onInitialAgentConsumed?: () => void; focusClientId?: string | null; onFocusConsumed?: () => void }) {
  const { state, currentUser, recalculateClientRisk, acknowledgeClientRecalc, startRiskAnalysis } = useStore()
  const clients = useVisibleClients().filter((c) => c.status !== 'Deactivated') // deactivated clients are not scored or shown
  const isAdmin = currentUser?.role !== 'agent'
  const analysing = state.riskJob?.status === 'running'
  const [toast, setToast] = useState('')
  // Surface single-client results as a toast once their simulated run finishes
  useEffect(() => {
    const done = Object.values(state.riskRecalcs).find((r) => r.status === 'complete' && r.startedBy === currentUser?.id)
    if (!done) return
    const c = state.clients.find((x) => x.id === done.clientId)
    const from = done.prevLevel ? riskLabel(done.prevLevel) : 'Not scored'
    const to = riskLabel(done.newLevel!)
    setToast(`${c ? `${c.firstName} ${c.lastName}` : done.clientId}: ${from === to ? `${to} (unchanged)` : `${from} → ${to}`}${done.taskId ? ` · System task ${done.taskId} created` : ''}`)
    acknowledgeClientRecalc(done.clientId)
  }, [state.riskRecalcs])
  const [filter, setFilter] = useState<'all' | RiskLevel>('all')
  const [agentFilter, setAgentFilter] = useState(initialAgentId ?? 'all')
  useEffect(() => { if (initialAgentId) onInitialAgentConsumed?.() }, [])
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  // "View Churn Details" from a client profile: scroll to that client's card and highlight it briefly
  const [highlightId, setHighlightId] = useState<string | null>(focusClientId)
  useEffect(() => {
    if (!focusClientId) return
    onFocusConsumed?.()
    requestAnimationFrame(() => document.getElementById(`risk-card-${focusClientId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    const timer = setTimeout(() => setHighlightId(null), 2500)
    return () => clearTimeout(timer)
  }, [])

  const selectedRisks = state.risk
    .filter((r) => clients.some((c) => c.id === r.clientId))
    .filter((r) => agentFilter === 'all' || state.clients.find((client) => client.id === r.clientId)?.agentId === agentFilter)
  const countAt = (level: RiskLevel) => selectedRisks.filter((risk) => risk.riskLevel === level).length
  const rows = selectedRisks
    .filter((r) => filter === 'all' || r.riskLevel === filter)
    .sort((a, b) => (b.riskScore ?? -1) - (a.riskScore ?? -1))

  return (
    <div className="enter space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-mono text-[13px] uppercase tracking-[0.16em] text-fg-dim">Churn Risk</h1>
        {/* Demo trigger for the automated scoring run — admins re-score every client, agents only their own book */}
        <Button size="sm" disabled={analysing} onClick={() => startRiskAnalysis(isAdmin ? undefined : clients.map((c) => c.id))}>
          {analysing ? <><span className="inline-block h-2 w-2 animate-pulse bg-signal" /> Analysing…</> : '↻ Recalculate Churn Risk'}
        </Button>
      </div>

      {analysing && (
        <div className="flex items-center gap-3 border border-signal/40 bg-signal-dim/40 px-3 py-2">
          <span className="inline-block h-2 w-2 animate-pulse bg-signal" />
          <span className="font-mono text-[11px] text-signal">Analysing client churn risk… You can keep working — you'll be notified when the analysis is complete.</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1.5">
          {([
            ['all', 'All', selectedRisks.length, 'fg'],
            ['High', 'High', countAt('High'), 'danger'],
            ['Med', 'Medium', countAt('Med'), 'amber'],
            ['Low', 'Low', countAt('Low'), 'signal'],
            ['Unscored', 'Unscored', countAt('Unscored'), 'neutral'],
          ] as const).map(([value, label, count, tone]) => (
            <Button key={value} size="sm" aria-pressed={filter === value} className={filter === value ? 'border-fg-dim bg-panel-2 font-semibold' : ''} onClick={() => setFilter(value)}>
              <span className={TEXT[tone]}>{filter === value && '● '}{label} · {count}</span>
            </Button>
          ))}
        </div>
        {isAdmin && (
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Agent</span>
            <Select value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} className="w-52 h-7 text-[11px]">
              <option value="all">All Agents</option>
              {state.users.filter((user) => user.role === 'agent').map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </Select>
          </div>
        )}
      </div>

      <div className="grid gap-4">
        {rows.length === 0 && <Panel title="Risk Scores"><Empty label="No clients at this level" /></Panel>}
        {rows.map((r) => {
          const c = state.clients.find((x) => x.id === r.clientId)!
          const high = r.riskLevel === 'High'
          const unscored = r.riskLevel === 'Unscored'
          const recalculating = state.riskRecalcs[r.clientId]?.status === 'running'
          return (
            <div key={r.clientId} id={`risk-card-${r.clientId}`} className={`transition-shadow duration-500 ${highlightId === r.clientId ? 'shadow-[0_0_0_1px_var(--color-signal)]' : ''}`}>
            <Panel
              title={`${c.firstName} ${c.lastName} · ${c.id}`}
              right={(
                <div className="flex items-center gap-2">
                  {isAdmin && (
                    <span className="flex items-center gap-2 border border-cyan/40 bg-cyan/10 px-2.5 py-1 font-mono text-[11px] normal-case tracking-normal">
                      <span className="text-[10px] uppercase tracking-[0.12em] text-cyan">Assigned Agent:</span>
                      <span className="font-semibold text-fg">{userName(state.users, c.agentId)}</span>
                    </span>
                  )}
                  <div className="relative">
                    <Button size="sm" variant="ghost" aria-label={`Actions for ${c.firstName} ${c.lastName}`} onClick={() => setOpenMenu((current) => current === r.clientId ? null : r.clientId)}>⋯</Button>
                    {openMenu === r.clientId && (
                      <div className="absolute right-0 top-8 z-10 w-44 border border-line bg-panel p-1 shadow-2xl">
                        <Button size="sm" variant="ghost" className="w-full justify-start" disabled={recalculating || analysing} onClick={() => { recalculateClientRisk(r.clientId); setOpenMenu(null) }}>Recalculate Risk</Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            >
              {recalculating && (
                <div className="flex items-center gap-2 border-b border-signal/40 bg-signal-dim/40 px-4 py-2">
                  <span className="inline-block h-2 w-2 animate-pulse bg-signal" />
                  <span className="font-mono text-[11px] text-signal">Recalculating churn risk… scoring signals and generating reasoning</span>
                </div>
              )}
              <div className={`grid gap-3 p-4 lg:grid-cols-[180px_1fr_1fr] transition-opacity ${recalculating ? 'opacity-40' : ''}`}>
                <div className="border border-line-soft bg-panel-2 p-4 text-center">
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Risk Score</div>
                  <div className={`mt-2 text-4xl font-mono font-bold leading-none tnum ${TEXT[riskTone(r.riskLevel)]}`}>{riskScoreText(r.riskScore)}</div>
                  <div className="mt-2"><Badge tone={riskTone(r.riskLevel)} dot>{unscored ? 'Unscored' : `${r.riskLevel} Risk`}</Badge></div>
                  <div className="mt-3 h-1 w-full bg-line-soft"><div className={`h-full ${BG[riskTone(r.riskLevel)] ?? ''}`} style={{ width: `${(r.riskScore ?? 0) * 100}%` }} /></div>
                  <div className="mt-2 font-mono text-[10px] text-fg-faint">{basedOnText(r.basedOnAccountCount)}</div>
                </div>
                <div className="border border-line-soft bg-panel-2 p-4">
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Reasons (LLM-Generated)</div>
                  {high ? <ul className="space-y-1.5">{r.reasons.map((x, i) => <li key={i} className="text-[13px] text-fg flex gap-2"><span className="text-danger">▸</span>{x}</li>)}</ul> : <p className="font-mono text-[11px] text-fg-faint">{unscored ? 'Not scored — client has no active accounts.' : '—'}</p>}
                </div>
                <div className="border border-line-soft bg-panel-2 p-4">
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Suggested Actions · Advisory</div>
                  {high ? <ul className="space-y-1.5">{r.suggestedActions.map((x, i) => <li key={i} className="text-[13px] text-signal flex gap-2"><span>▸</span>{x}</li>)}</ul> : <p className="font-mono text-[11px] text-fg-faint">—</p>}
                </div>
              </div>
              <div className="flex items-center justify-between border-t border-line-soft px-4 py-2">
                <span className="font-mono text-[10px] text-fg-faint">Last calculated: {fmtDate(r.calculatedAt)}</span>
                <Button size="sm" variant="ghost" onClick={() => onViewClient?.(r.clientId)}>View Client →</Button>
              </div>
            </Panel>
            </div>
          )
        })}
      </div>
      {toast && <Toast message={toast} onClose={() => setToast('')} duration={6000} />}
    </div>
  )
}

/* Floating progress panel for the simulated background churn-risk analysis — visible on every page */
const RISK_ANALYSIS_STEPS = ['Collecting transaction and balance activity', 'Scoring clients with churn-v3.2', 'Generating AI reasoning and suggested actions', 'Creating follow-up tasks for High-risk clients']

export function RiskAnalysisIndicator() {
  const { state, currentUser } = useStore()
  const job = state.riskJob
  const [now, setNow] = useState(() => Date.now())
  const running = job?.status === 'running' && job.startedBy === currentUser?.id
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [running])
  if (!running || !job) return null
  const progress = Math.min(0.97, (now - +new Date(job.startedAt)) / RISK_ANALYSIS_DURATION_MS)
  const step = RISK_ANALYSIS_STEPS[Math.min(RISK_ANALYSIS_STEPS.length - 1, Math.floor(progress * RISK_ANALYSIS_STEPS.length))]
  return (
    <div role="status" className="enter fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-[60] w-80 border border-signal/40 bg-panel px-4 py-3 shadow-2xl">
      <div className="flex items-center gap-2">
        <span className="inline-block h-2 w-2 animate-pulse bg-signal" />
        <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-signal">Analysing client churn risk…</span>
      </div>
      <div className="mt-1.5 font-mono text-[10px] text-fg-dim">{step}</div>
      <div className="mt-2 h-1 bg-line-soft"><div className="h-full bg-signal transition-all duration-200" style={{ width: `${progress * 100}%` }} /></div>
      <div className="mt-1.5 font-mono text-[10px] text-fg-faint">{job.clientIds.length} clients · you can keep working</div>
    </div>
  )
}

/* Non-blocking completion notice — the agent chooses when to review results */
export function RiskAnalysisNotification({ onViewResults, onViewTasks }: { onViewResults: () => void; onViewTasks: () => void }) {
  const { state, currentUser, acknowledgeRiskJob } = useStore()
  const job = state.riskJob
  if (!job || job.status !== 'complete' || job.acknowledged || job.startedBy !== currentUser?.id || !job.result) return null
  const result = job.result
  const isAgent = currentUser.role === 'agent'
  const go = (fn: () => void) => { acknowledgeRiskJob(); fn() }
  const stats: [string, number, string][] = [
    ['Clients analysed', result.analysed, 'text-fg'],
    ['Risk changes detected', result.changed, 'text-amber'],
    ['High Risk clients', result.high, 'text-danger'],
    ['Unscored clients', result.unscored, 'text-fg-dim'],
    ['System tasks created', result.tasks.length, 'text-violet'],
  ]
  return (
    <div role="status" aria-live="polite" className="enter fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-[60] w-80 border border-signal/40 bg-panel shadow-2xl">
      <div className="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 bg-signal" />
          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-signal">Churn risk analysis complete</span>
        </div>
        <button onClick={acknowledgeRiskJob} className="font-mono text-[11px] text-fg-faint hover:text-fg cursor-pointer" aria-label="Dismiss">✕</button>
      </div>
      <dl className="space-y-1.5 px-4 py-3">
        {stats.map(([label, value, tone]) => (
          <div key={label} className="flex items-center justify-between font-mono text-[11px]">
            <dt className="text-fg-dim">{label}</dt>
            <dd className={`font-semibold tnum ${tone}`}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex justify-end gap-2 border-t border-line-soft px-4 py-2.5">
        <Button size="sm" onClick={() => go(onViewResults)}>View Results</Button>
        {isAgent && <Button size="sm" variant="primary" onClick={() => go(onViewTasks)}>View Tasks</Button>}
      </div>
    </div>
  )
}

/* ================================================================== *
 * FEATURE 5 — INTERACTIONS, TASKS
 * ================================================================== */

/* Shared rows — used by the Task Queue, Client Profile and Agent Details drill-downs.
 * readOnly swaps the status control for a badge; onViewClient adds a "View Client" link. */
function TaskRow({ task: t, readOnly = false, onViewClient }: { task: Task; readOnly?: boolean; onViewClient?: (clientId: string) => void }) {
  const { state, setTaskStatus } = useStore()
  const overdue = t.status !== 'Done' && new Date(t.dueDate) < new Date()
  const c = state.clients.find((x) => x.id === t.clientId)
  return (
    <li className={`px-4 py-3 border-b border-line-soft last:border-0 ${t.status === 'Done' ? 'opacity-50' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono text-[11px] text-fg-dim">{t.id}</span>
            <Badge tone={pTone(t.priority)}>{t.priority}</Badge>
            <Badge tone={t.source === 'system' ? 'violet' : 'cyan'}>{t.source}</Badge>
            {overdue && <Badge tone="danger" dot>overdue</Badge>}
          </div>
          <div className="text-[13px] text-fg mt-1">{c ? `${c.firstName} ${c.lastName}` : t.clientId} <span className="font-mono text-[11px] text-fg-faint">· {t.clientId}</span></div>
          <div className="font-mono text-[11px] text-fg-faint mt-0.5">{t.notes}</div>
          <div className="font-mono text-[10px] text-fg-faint mt-1">due {fmtDate(t.dueDate)} · assigned {userName(state.users, t.assignedAgentId)}</div>
        </div>
        {readOnly ? (
          <div className="flex flex-col items-end gap-2 shrink-0">
            <Badge tone={sTone(t.status)}>{t.status}</Badge>
            {onViewClient && <Button size="sm" variant="ghost" onClick={() => onViewClient(t.clientId)}>View Client →</Button>}
          </div>
        ) : (
          <div className="w-32 shrink-0">
            <Select value={t.status} onChange={(e) => setTaskStatus(t.id, e.target.value as any)} className="h-8 text-[11px]">
              <option>Open</option><option>In-Progress</option><option>Done</option>
            </Select>
          </div>
        )}
      </div>
    </li>
  )
}

function InteractionRow({ interaction: i, showClient = false, onViewClient, canManageComplaint = false, highlighted = false }: { interaction: Interaction; showClient?: boolean; onViewClient?: (clientId: string) => void; canManageComplaint?: boolean; highlighted?: boolean }) {
  const { state } = useStore()
  const [expanded, setExpanded] = useState(false)
  const c = showClient ? state.clients.find((x) => x.id === i.clientId) : null
  const complaintStatus = i.type === 'Complaint' ? i.complaintStatus ?? 'Open' : null
  const linkedGoal = i.goalId ? state.goals.find((g) => g.id === i.goalId) ?? null : null
  const truncated = i.notes.length > 120 ? i.notes.slice(0, 117).trimEnd() + '…' : i.notes
  const needsTruncate = i.notes.length > 120
  return (
    <>
      <li
        className={`border px-4 py-2.5 cursor-pointer hover:bg-panel-2 transition-colors ${highlighted ? 'border-signal' : 'border-line-soft'}`}
        onClick={() => setExpanded(true)}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2"><Badge tone={iTone(i.type)}>{i.type}</Badge><span className="font-mono text-[11px] text-fg-faint">{i.channel}</span></div>
          <Badge tone={oTone(i.outcome)}>{i.outcome}</Badge>
        </div>
        {showClient && <div className="text-[12px] text-fg mt-1.5">{c ? `${c.firstName} ${c.lastName}` : i.clientId} <span className="font-mono text-[11px] text-fg-faint">· {i.clientId}</span></div>}
        <div className="text-[12px] text-fg-dim mt-1 leading-snug">{truncated}</div>
        {linkedGoal && (
          <div className="mt-1.5 flex items-center gap-2 font-mono text-[10px] text-fg-dim">
            <Badge tone="violet">Goal</Badge>
            <span className="text-fg">{linkedGoal.goalName}</span>
            <span className="tnum">· {goalProgress(linkedGoal).toFixed(0)}%</span>
          </div>
        )}
        {complaintStatus && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em]">
            <span className="text-fg-faint mr-0.5">Complaint</span>
            {COMPLAINT_STATUSES.map((step, idx) => (
              <React.Fragment key={step}>
                {idx > 0 && <span className="text-fg-faint">›</span>}
                {step === complaintStatus
                  ? <Badge tone={complaintTone(step)} dot>{step}</Badge>
                  : <span className={COMPLAINT_STATUSES.indexOf(step) < COMPLAINT_STATUSES.indexOf(complaintStatus) ? 'text-fg-dim' : 'text-fg-faint'}>{step}</span>}
              </React.Fragment>
            ))}
          </div>
        )}
        <div className="flex items-end justify-between gap-3 mt-1.5">
          <div className="font-mono text-[10px] text-fg-faint">{i.id} · {fmtTime(i.createdAt)} · {userName(state.users, i.agentId)}</div>
          {onViewClient && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); onViewClient(i.clientId) }}>View Client →</Button>}
        </div>
      </li>
      {expanded && <InteractionDetailModal interaction={i} canManageComplaint={canManageComplaint} onClose={() => setExpanded(false)} />}
    </>
  )
}

function InteractionDetailModal({ interaction: i, canManageComplaint, onClose }: { interaction: Interaction; canManageComplaint: boolean; onClose: () => void }) {
  const { state, advanceComplaintStatus } = useStore()
  const [confirmStep, setConfirmStep] = useState(false)
  const [toast, setToast] = useState('')
  const complaintStatus = i.type === 'Complaint' ? i.complaintStatus ?? 'Open' : null
  const linkedGoal = i.goalId ? state.goals.find((g) => g.id === i.goalId) ?? null : null
  const nextStatus = complaintStatus ? COMPLAINT_STATUSES[COMPLAINT_STATUSES.indexOf(complaintStatus) + 1] : undefined
  const nextAction = complaintStatus ? COMPLAINT_NEXT_ACTION[complaintStatus] : null
  return (
    <>
      <Modal title={`${i.type} · ${i.id}`} onClose={onClose} wide centered viewport>
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Badge tone={iTone(i.type)}>{i.type}</Badge>
            <span className="font-mono text-[11px] text-fg-faint">{i.channel}</span>
            <span className="ml-auto"><Badge tone={oTone(i.outcome)}>{i.outcome}</Badge></span>
          </div>
          <p className="text-[13px] text-fg-dim leading-relaxed whitespace-pre-line">{i.notes}</p>
          {linkedGoal && (
            <div className="flex items-center gap-2 font-mono text-[11px] text-fg-dim border border-line-soft px-3 py-2">
              <Badge tone="violet">Goal</Badge>
              <span className="text-fg">{linkedGoal.goalName}</span>
              <span className="tnum text-fg-faint">· {goalProgress(linkedGoal).toFixed(0)}%</span>
            </div>
          )}
          {complaintStatus && (
            <div className="border border-line-soft px-4 py-3 space-y-3">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em]">
                <span className="text-fg-faint mr-0.5">Complaint Status</span>
                {COMPLAINT_STATUSES.map((step, idx) => (
                  <React.Fragment key={step}>
                    {idx > 0 && <span className="text-fg-faint">›</span>}
                    {step === complaintStatus
                      ? <Badge tone={complaintTone(step)} dot>{step}</Badge>
                      : <span className={COMPLAINT_STATUSES.indexOf(step) < COMPLAINT_STATUSES.indexOf(complaintStatus) ? 'text-fg-dim' : 'text-fg-faint'}>{step}</span>}
                  </React.Fragment>
                ))}
              </div>
              {canManageComplaint && nextAction && (
                <div className="flex justify-end">
                  <Button size="sm" onClick={() => setConfirmStep(true)}>{nextAction} →</Button>
                </div>
              )}
            </div>
          )}
          <div className="font-mono text-[10px] text-fg-faint">{i.id} · {fmtTime(i.createdAt)} · {userName(state.users, i.agentId)}</div>
        </div>
      </Modal>
      {confirmStep && complaintStatus && nextStatus && (
        <ConfirmDialog
          title={`${nextAction} · ${i.id}`}
          message={<>Move this complaint from <strong>{complaintStatus}</strong> to <strong>{nextStatus}</strong>? Complaint status changes are regulator-facing and recorded in the audit trail.</>}
          confirmLabel={nextAction!}
          onClose={() => setConfirmStep(false)}
          onConfirm={() => { const next = advanceComplaintStatus(i.id); setConfirmStep(false); if (next) setToast(`Complaint ${i.id} moved to ${next}.`) }}
        />
      )}
      {toast && <Toast message={toast} onClose={() => setToast('')} />}
    </>
  )
}
type TaskFilter = 'open' | 'completed' | 'all'

const completionMessage = (taskId: string, r: TaskCompletionResult | null) => [
  `${taskId} marked as completed.`,
  r?.loggedInteractionId ? `Interaction ${r.loggedInteractionId} logged and linked.` : '',
  r?.cascadedInteractionId ? `Linked interaction ${r.cascadedInteractionId} auto-resolved.` : '',
  r?.complaintNotCascaded ? `Complaint ${r.complaintNotCascaded} still needs explicit resolution.` : '',
].filter(Boolean).join(' ')
type TaskSourceFilter = 'all' | Task['source']

export function TasksPage({ initialSource = null, onInitialSourceConsumed, onViewInteraction, onViewChurnRisk }: { initialSource?: TaskSourceFilter | null; onInitialSourceConsumed?: () => void; onViewInteraction?: (clientId: string, interactionId: string) => void; onViewChurnRisk?: (clientId: string) => void }) {
  const { state, currentUser, completeTask } = useStore()
  const clients = useVisibleClients()
  const isAgent = currentUser?.role === 'agent'
  const [filter, setFilter] = useState<TaskFilter>('open')
  const [completing, setCompleting] = useState<Task | null>(null)
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null)
  const detailTask = detailTaskId ? state.tasks.find((t) => t.id === detailTaskId) ?? null : null
  const [clientFilter, setClientFilter] = useState('all')
  const [priorityFilter, setPriorityFilter] = useState<'all' | Task['priority']>('all')
  const [sourceFilter, setSourceFilter] = useState<TaskSourceFilter>(initialSource ?? 'all')
  const [dueFilter, setDueFilter] = useState<'all' | 'overdue' | 'today' | 'week' | 'by'>('all')
  const [dueBy, setDueBy] = useState(() => new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10))
  const [toast, setToast] = useState('')
  useEffect(() => { if (initialSource) onInitialSourceConsumed?.() }, [])

  const scoped = state.tasks.filter((t) => (isAgent ? t.assignedAgentId === currentUser?.id : clients.some((c) => c.id === t.clientId)))
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0)
  const endOfDay = (d: Date) => { const e = new Date(d); e.setHours(23, 59, 59, 999); return e }
  const matchesDue = (t: Task) => {
    const due = new Date(t.dueDate)
    if (dueFilter === 'overdue') return t.status !== 'Done' && due < new Date()
    if (dueFilter === 'today') return due >= startOfToday && due <= endOfDay(startOfToday)
    if (dueFilter === 'week') return due >= startOfToday && due <= endOfDay(new Date(startOfToday.getTime() + 6 * 864e5))
    if (dueFilter === 'by') return !dueBy || due <= endOfDay(new Date(`${dueBy}T00:00:00`))
    return true
  }
  const filtersActive = clientFilter !== 'all' || priorityFilter !== 'all' || sourceFilter !== 'all' || dueFilter !== 'all'
  const clearFilters = () => { setClientFilter('all'); setPriorityFilter('all'); setSourceFilter('all'); setDueFilter('all') }
  const clientOptions = clients.filter((c) => scoped.some((t) => t.clientId === c.id))
  const matchesTab = (t: Task) => filter === 'all' || (filter === 'open' ? t.status !== 'Done' : t.status === 'Done')
  // Client / Priority / Source / Due filters apply first, so the tab counts reflect them
  const filterMatched = scoped
    .filter((t) => clientFilter === 'all' || t.clientId === clientFilter)
    .filter((t) => priorityFilter === 'all' || t.priority === priorityFilter)
    .filter((t) => sourceFilter === 'all' || t.source === sourceFilter)
    .filter(matchesDue)
  const openCount = filterMatched.filter((t) => t.status !== 'Done').length
  const completedCount = filterMatched.length - openCount
  const statusMatched = scoped.filter(matchesTab)
  const tasks = filterMatched
    .filter(matchesTab)
    .sort((a, b) => (a.status === 'Done' ? 1 : 0) - (b.status === 'Done' ? 1 : 0) || +new Date(a.dueDate) - +new Date(b.dueDate))
  const clientOf = (id: string) => state.clients.find((c) => c.id === id)
  // Tasks from the most recent analysis run are flagged as new
  const newTaskIds = new Set(state.riskJob?.result?.tasks.map((t) => t.taskId) ?? [])
  const newForMe = scoped.filter((t) => newTaskIds.has(t.id) && t.status !== 'Done').length

  // Agent tasks created from an interaction reference it; system tasks have no source interaction
  const sourceInteraction = (t: Task) => (t.source === 'agent' && t.interactionId ? state.interactions.find((i) => i.id === t.interactionId) ?? null : null)

  const startComplete = (t: Task) => {
    // Tasks without a linked interaction (e.g. churn-risk tasks) ask whether the client was contacted
    if (t.interactionId === null) setCompleting(t)
    else setToast(completionMessage(t.id, completeTask(t.id)))
  }

  return (
    <div className="enter space-y-4">
      {sourceFilter === 'system' && newForMe > 0 && (
        <div className="flex items-center gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
          <span className="w-1.5 h-1.5 bg-danger" />
          <span className="font-mono text-[11px] text-fg">{newForMe} new follow-up task{newForMe === 1 ? '' : 's'} auto-generated from High Churn Risk{state.riskJob?.result ? ` · ${fmtTime(state.riskJob.result.completedAt)}` : ''}</span>
        </div>
      )}
      <Panel title={`Task Queue · ${openCount} open`} right={
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Segmented status tabs — selected state is a tinted outline */}
          <div className="flex border border-line" role="group" aria-label="Task status">
            {([['open', `Open · ${openCount}`], ['completed', `Completed · ${completedCount}`], ['all', `All · ${filterMatched.length}`]] as const).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={`h-7 px-2.5 border-r border-line last:border-r-0 font-mono text-[10px] uppercase tracking-[0.1em] transition-colors cursor-pointer ${filter === value ? 'bg-signal-dim/60 text-signal font-semibold' : 'bg-panel-2 text-fg-dim hover:text-fg'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      }>
        <FilterBar active={filtersActive} onClear={clearFilters} shown={tasks.length} total={statusMatched.length}>
          <FilterSelect label="Client" width="w-60" value={clientFilter} onChange={setClientFilter}>
            <option value="all">All clients</option>
            {clientOptions.map((c) => <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>)}
          </FilterSelect>
          <FilterSelect label="Priority" width="w-36" value={priorityFilter} onChange={(v) => setPriorityFilter(v as 'all' | Task['priority'])}>
            <option value="all">All</option><option value="High">High</option><option value="Med">Medium</option><option value="Low">Low</option>
          </FilterSelect>
          <FilterSelect label="Source" width="w-36" value={sourceFilter} onChange={(v) => setSourceFilter(v as TaskSourceFilter)}>
            <option value="all">All</option><option value="agent">Agent</option><option value="system">System</option>
          </FilterSelect>
          <FilterSelect label="Due" width="w-44" value={dueFilter} onChange={(v) => setDueFilter(v as typeof dueFilter)}>
            <option value="all">Any time</option>
            <option value="overdue">Overdue</option>
            <option value="today">Due today</option>
            <option value="week">Next 7 days</option>
            <option value="by">Due by…</option>
          </FilterSelect>
          {dueFilter === 'by' && (
            <div className="w-44">
              <Field label="On or Before"><Input type="date" value={dueBy} onChange={(e) => setDueBy(e.target.value)} className="text-[12px]" /></Field>
            </div>
          )}
        </FilterBar>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] table-fixed text-[13px]">
            <colgroup><col /><col className="w-52" /><col className="w-24" /><col className="w-36" /><col className="w-40" /></colgroup>
            <thead>
              <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
                <th className="text-left font-normal px-4 py-2.5">Task</th>
                <th className="text-left font-normal px-4 py-2.5">Client</th>
                <th className="text-left font-normal px-4 py-2.5">Priority</th>
                <th className="text-left font-normal px-4 py-2.5">Due</th>
                <th className="text-left font-normal px-4 py-2.5">Action</th>
              </tr>
            </thead>
            <tbody>
              {tasks.length === 0 && <tr><td colSpan={6}><Empty label={filtersActive ? 'No tasks match these filters' : filter === 'open' ? 'No open tasks' : filter === 'completed' ? 'No completed tasks' : 'No tasks'} /></td></tr>}
              {tasks.map((t) => {
                const done = t.status === 'Done'
                const overdue = !done && new Date(t.dueDate) < new Date()
                const c = clientOf(t.clientId)
                return (
                  <tr key={t.id} onClick={() => setDetailTaskId(t.id)} className={`border-b border-line-soft last:border-0 align-top cursor-pointer hover:bg-panel-2 ${done ? 'opacity-50' : ''}`}>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] text-fg-dim">{t.id}</span>
                        <Badge tone={t.source === 'system' ? 'violet' : 'cyan'}>{t.source}</Badge>
                        {newTaskIds.has(t.id) && !done && <Badge tone="signal">New</Badge>}
                      </div>
                      {t.origin === 'churn-risk' ? (
                        <div className="mt-1">
                          <div className="text-[13px] text-fg leading-snug">Churn Risk Follow-up · Score {t.churnScore}</div>
                          <div className="text-[13px] text-fg-dim leading-snug mt-0.5">Review high-risk client and take appropriate follow-up action</div>
                          <div className="font-mono text-[10px] text-fg-faint mt-1">View risk signals & suggested actions →</div>
                        </div>
                      ) : (
                        <>
                          <div className="mt-1 text-fg leading-snug">{t.notes}</div>
                          {sourceInteraction(t) && (
                            <div className="mt-1 font-mono text-[10px] text-fg-faint">
                              Generated from interaction {sourceInteraction(t)!.id}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-fg truncate">{c ? `${c.firstName} ${c.lastName}` : t.clientId}</div>
                      <div className="font-mono text-[11px] text-fg-faint">{t.clientId}</div>
                    </td>
                    <td className="px-4 py-3"><Badge tone={pTone(t.priority)}>{t.priority}</Badge></td>
                    <td className="px-4 py-3">
                      <div className={`font-mono text-[12px] ${overdue ? 'text-danger' : 'text-fg-dim'}`}>{fmtDate(t.dueDate)}</div>
                      {overdue && <div className="mt-1"><Badge tone="danger" dot>overdue</Badge></div>}
                    </td>
                    <td className="px-4 py-3">
                      {done ? (
                        <div className="space-y-1">
                          <Badge tone="signal">Completed</Badge>
                          <div className="font-mono text-[10px] text-fg-faint">{t.interactionId ? <>Linked <span className="text-fg-dim">{t.interactionId}</span></> : 'No interaction'}</div>
                        </div>
                      ) : (
                        <Button size="sm" onClick={(e) => { e.stopPropagation(); startComplete(t) }}>Complete Task</Button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {detailTask && (
        <TaskDetailsModal
          task={detailTask}
          onClose={() => setDetailTaskId(null)}
          onComplete={() => { setDetailTaskId(null); startComplete(detailTask) }}
          onViewInteraction={onViewInteraction}
          onViewChurnRisk={onViewChurnRisk}
        />
      )}

      {completing && (
        <CompleteTaskModal
          task={completing}
          clientName={(() => { const c = clientOf(completing.clientId); return c ? `${c.firstName} ${c.lastName}` : completing.clientId })()}
          onClose={() => setCompleting(null)}
          onComplete={(interaction) => {
            setToast(completionMessage(completing.id, completeTask(completing.id, interaction)))
            setCompleting(null)
          }}
        />
      )}
      {toast && <Toast message={toast} onClose={() => setToast('')} />}
    </div>
  )
}

function TaskDetailsModal({ task: t, onClose, onComplete, onViewInteraction, onViewChurnRisk }: { task: Task; onClose: () => void; onComplete: () => void; onViewInteraction?: (clientId: string, interactionId: string) => void; onViewChurnRisk?: (clientId: string) => void }) {
  const { state } = useStore()
  const c = state.clients.find((x) => x.id === t.clientId)
  const interaction = t.interactionId ? state.interactions.find((i) => i.id === t.interactionId) ?? null : null
  const done = t.status === 'Done'
  const overdue = !done && new Date(t.dueDate) < new Date()
  const isChurn = t.origin === 'churn-risk'
  return (
    <Modal title={`Task Details · ${t.id}`} onClose={onClose} wide centered viewport>
      <div className="space-y-4">
        {isChurn ? (
          <div className="space-y-0.5">
            <div className="text-[15px] font-medium text-fg">Churn Risk Follow-up · Score {t.churnScore}</div>
            <div className="text-[13px] text-fg-dim leading-relaxed">Review high-risk client and take appropriate follow-up action</div>
          </div>
        ) : (
          <p className="text-[14px] leading-relaxed text-fg">{t.notes}</p>
        )}
        <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
          <KeyVal k="Task ID" v={t.id} />
          <KeyVal k="Client" v={<>{c ? `${c.firstName} ${c.lastName}` : t.clientId} <span className="font-mono text-[11px] text-fg-faint">· {t.clientId}</span></>} mono={false} />
          <KeyVal k="Priority" v={<Badge tone={pTone(t.priority)}>{t.priority}</Badge>} />
          <KeyVal k="Due Date" v={<span className={overdue ? 'text-danger' : ''}>{fmtDate(t.dueDate)}{overdue && ' · overdue'}</span>} />
          <KeyVal k="Source" v={<Badge tone={t.source === 'system' ? 'violet' : 'cyan'}>{t.source}</Badge>} />
          <KeyVal k="Status" v={<Badge tone={done ? 'signal' : t.status === 'In-Progress' ? 'cyan' : 'amber'}>{done ? 'Completed' : t.status}</Badge>} />
        </div>
        {isChurn && (
          <section className="border border-line-soft">
            <h4 className="flex items-center justify-between border-b border-line-soft bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">
              Churn Risk Detail
              {onViewChurnRisk && <Button size="sm" variant="ghost" onClick={() => { onClose(); onViewChurnRisk(t.clientId) }}>View Churn Risk →</Button>}
            </h4>
            <div className="px-4 py-3 space-y-3">
              {(t.churnReasons ?? (t.churnTrigger ? [t.churnTrigger] : [])).length > 0 && (
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-fg-faint mb-1.5">Risk Signals</div>
                  <ul className="space-y-1">
                    {(t.churnReasons ?? [t.churnTrigger!]).map((reason, i) => (
                      <li key={i} className="flex items-start gap-2 text-[13px] text-fg-dim">
                        <span className="text-danger shrink-0 mt-px">▸</span>
                        <span>{reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {t.churnActions && t.churnActions.length > 0 && (
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-fg-faint mb-1.5">AI-Suggested Actions</div>
                  <ul className="space-y-1">
                    {t.churnActions.map((action, i) => (
                      <li key={i} className="flex items-start gap-2 text-[13px] text-fg-dim">
                        <span className="font-mono text-[10px] text-fg-faint mt-0.5 shrink-0">{i + 1}.</span>
                        <span>{action}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>
        )}
        {interaction && (
          <section className="border border-line-soft">
            <h4 className="flex items-center justify-between border-b border-line-soft bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">
              {t.source === 'agent' ? 'Source Interaction' : 'Linked Interaction'}
              {onViewInteraction && <Button size="sm" variant="ghost" onClick={() => onViewInteraction(interaction.clientId, interaction.id)}>View Interaction →</Button>}
            </h4>
            <div className="px-4 py-1">
              <div className="grid sm:grid-cols-4 gap-x-8">
                <KeyVal k="Interaction ID" v={interaction.id} />
                <KeyVal k="Type" v={<Badge tone={iTone(interaction.type)}>{interaction.type}</Badge>} />
                <KeyVal k="Channel" v={interaction.channel} mono={false} />
                <KeyVal k="Outcome" v={<Badge tone={oTone(interaction.outcome)}>{interaction.outcome}</Badge>} />
              </div>
              <KeyVal k="Interaction Notes" v={<span className="whitespace-pre-line leading-relaxed">{interaction.notes}</span>} mono={false} />
            </div>
          </section>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Close</Button>
          {!done && <Button variant="primary" onClick={onComplete}>Complete Task</Button>}
        </div>
      </div>
    </Modal>
  )
}

/* Two-step completion for tasks without a linked interaction */
function CompleteTaskModal({ task, clientName, onClose, onComplete }: { task: Task; clientName: string; onClose: () => void; onComplete: (interaction?: InteractionInput) => void }) {
  const [step, setStep] = useState<'ask' | 'log'>('ask')
  const [f, setF] = useState<InteractionInput>({ type: 'Call', channel: 'Phone', outcome: 'Resolved', notes: '' })
  const set = <K extends keyof InteractionInput>(k: K, v: InteractionInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const willTask = needsFollowUpTask(f as Pick<Interaction, 'type' | 'outcome'>)
  const summary = (
    <div className="border border-line bg-panel-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] text-fg-dim">{task.id}</span>
        <Badge tone={task.source === 'system' ? 'violet' : 'cyan'}>{task.source}</Badge>
      </div>
      <div className="mt-1 text-[13px] text-fg">{clientName} <span className="font-mono text-[11px] text-fg-faint">· {task.clientId}</span></div>
      <div className="mt-1 text-[12px] leading-relaxed text-fg-dim">{task.notes}</div>
    </div>
  )

  if (step === 'ask') {
    return (
      <Modal title={`Complete Task · ${task.id}`} onClose={onClose} centered>
        <div className="space-y-5">
          {summary}
          <p className="text-[14px] text-fg">Did completing this task involve a client interaction?</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button onClick={() => onComplete()}>No, Complete Task</Button>
            <Button variant="primary" onClick={() => setStep('log')}>Yes, Log Interaction</Button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={`Log Interaction · ${task.id}`} onClose={onClose} centered>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (f.notes.trim()) onComplete({ ...f, notes: f.notes.trim() }) }}>
        {summary}
        <div className="grid grid-cols-3 gap-4">
          <Field label="Type"><Select value={f.type} onChange={(e) => set('type', e.target.value as InteractionInput['type'])}><option>Call</option><option>Meeting</option><option>Email</option><option>Complaint</option><option>Goal Discussion</option></Select></Field>
          <Field label="Channel"><Select value={f.channel} onChange={(e) => set('channel', e.target.value as InteractionInput['channel'])}><option>Phone</option><option>Email</option><option>In-Person</option><option>Chat</option></Select></Field>
          <Field label="Outcome"><Select value={f.outcome} onChange={(e) => set('outcome', e.target.value as InteractionInput['outcome'])}><option>Resolved</option><option>Follow-up Required</option><option>Escalated</option></Select></Field>
        </div>
        <Field label="Notes"><Textarea rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} required autoFocus placeholder="Summary of the interaction…" /></Field>
        {willTask && <div className="font-mono text-[11px] text-amber border border-amber/40 bg-amber-dim/40 px-3 py-2">⚡ A follow-up Task will be auto-created and assigned to you.</div>}
        <div className="flex justify-between gap-2">
          <Button type="button" onClick={() => setStep('ask')}>Back</Button>
          <Button variant="primary" type="submit" disabled={!f.notes.trim()}>Log & Complete</Button>
        </div>
      </form>
    </Modal>
  )
}

function LogInteractionForm({ clients, onSubmit, presetGoalId }: { clients: Client[]; onSubmit: (d: any, goal?: GoalDiscussionInput) => void; presetGoalId?: string | null }) {
  const { state } = useStore()
  const [f, setF] = useState({ clientId: clients[0]?.id ?? '', type: presetGoalId ? 'Goal Discussion' : 'Call', channel: 'Phone', outcome: 'Resolved', notes: '' })
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }))
  const willTask = needsFollowUpTask(f as Pick<Interaction, 'type' | 'outcome'>)

  // Goal Discussion: link an existing goal (optionally updating currentAmount) or create a new one
  const clientGoals = state.goals.filter((g) => g.clientId === f.clientId && g.status !== 'Cancelled')
  const clientAccounts = state.accounts.filter((a) => a.clientId === f.clientId && a.status === 'Active')
  const [goalMode, setGoalMode] = useState<'existing' | 'new'>(clientGoals.length ? 'existing' : 'new')
  const [goalId, setGoalId] = useState(presetGoalId ?? clientGoals[0]?.id ?? '')
  const [updatedAmount, setUpdatedAmount] = useState('') // blank = leave currentAmount unchanged
  const inTwoYears = new Date(Date.now() + 730 * 864e5).toISOString().slice(0, 10)
  const [newGoal, setNewGoal] = useState({ goalType: 'Property' as ClientGoal['goalType'], goalName: '', targetAmount: '', currentAmount: '0', targetDate: inTwoYears, accountId: '' })
  const setNG = (k: keyof typeof newGoal, v: string) => setNewGoal((p) => ({ ...p, [k]: v }))
  const isGoal = f.type === 'Goal Discussion'
  const linked = clientGoals.find((g) => g.id === goalId)
  const amount = (v: string) => (v.trim() === '' ? NaN : Number(v))
  const previewGoal = isGoal
    ? goalMode === 'existing'
      ? linked && { currentAmount: Number.isFinite(amount(updatedAmount)) ? amount(updatedAmount) : linked.currentAmount, targetAmount: linked.targetAmount }
      : Number.isFinite(amount(newGoal.targetAmount)) && amount(newGoal.targetAmount) > 0 ? { currentAmount: amount(newGoal.currentAmount) || 0, targetAmount: amount(newGoal.targetAmount) } : null
    : null
  const goalValid = !isGoal || (goalMode === 'existing'
    ? Boolean(linked) && (updatedAmount.trim() === '' || amount(updatedAmount) >= 0)
    : Boolean(newGoal.goalName.trim()) && amount(newGoal.targetAmount) > 0 && amount(newGoal.currentAmount) >= 0 && Boolean(newGoal.targetDate))

  const canSubmit = goalValid && Boolean(f.notes.trim())
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    let goal: GoalDiscussionInput | undefined
    if (isGoal && goalMode === 'existing' && linked) goal = { mode: 'existing', goalId: linked.id, currentAmount: updatedAmount.trim() === '' ? undefined : amount(updatedAmount) }
    if (isGoal && goalMode === 'new') goal = { mode: 'new', goalType: newGoal.goalType, goalName: newGoal.goalName.trim(), targetAmount: amount(newGoal.targetAmount), currentAmount: amount(newGoal.currentAmount) || 0, targetDate: new Date(`${newGoal.targetDate}T00:00:00`).toISOString(), accountId: newGoal.accountId || null }
    onSubmit(f, goal)
  }

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <Field label="Client"><Select value={f.clientId} onChange={(e) => set('clientId', e.target.value)}>{clients.map((c) => <option key={c.id} value={c.id}>{c.firstName} {c.lastName} · {c.id}</option>)}</Select></Field>
      <div className="grid grid-cols-3 gap-4">
        <Field label="Type"><Select value={f.type} onChange={(e) => set('type', e.target.value)}><option>Call</option><option>Meeting</option><option>Email</option><option>Complaint</option><option>Goal Discussion</option></Select></Field>
        <Field label="Channel"><Select value={f.channel} onChange={(e) => set('channel', e.target.value)}><option>Phone</option><option>Email</option><option>In-Person</option><option>Chat</option></Select></Field>
        <Field label="Outcome"><Select value={f.outcome} onChange={(e) => set('outcome', e.target.value)}><option>Resolved</option><option>Follow-up Required</option><option>Escalated</option></Select></Field>
      </div>
      {isGoal && (
        <section className="border border-line-soft">
          <div className="flex items-center justify-between gap-3 border-b border-line-soft bg-panel-2 px-4 py-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">Goal</span>
            <div className="flex border border-line" role="group" aria-label="Goal option">
              {([['existing', 'Link Existing Goal'], ['new', 'Create New Goal']] as const).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={goalMode === value} disabled={value === 'existing' && clientGoals.length === 0} onClick={() => setGoalMode(value)}
                  className={`h-7 px-2.5 border-r border-line last:border-r-0 font-mono text-[10px] uppercase tracking-[0.1em] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${goalMode === value ? 'bg-signal-dim/60 text-signal font-semibold' : 'bg-panel-2 text-fg-dim hover:text-fg'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-4 p-4">
            {goalMode === 'existing' ? (
              clientGoals.length === 0 ? <p className="font-mono text-[11px] text-fg-faint">This client has no goals yet — create one instead.</p> : (
                <div className="space-y-4">
                  <Select aria-label="Goal" value={goalId} onChange={(e) => { setGoalId(e.target.value); setUpdatedAmount('') }}>
                    {clientGoals.map((g) => <option key={g.id} value={g.id}>{g.goalName} · {g.status}</option>)}
                  </Select>
                  {linked && (
                    <div className="grid grid-cols-3 gap-x-6 border border-line-soft bg-panel-2 px-4 py-1">
                      <KeyVal k="Allocated to Goal" v={<span className="whitespace-nowrap">{fmtMoney(linked.currentAmount, 'SGD')}</span>} />
                      <KeyVal k="Target Amount" v={<span className="whitespace-nowrap">{fmtMoney(linked.targetAmount, 'SGD')}</span>} />
                      <KeyVal k="Progress" v={<span className="text-violet">{goalProgress(previewGoal ?? linked).toFixed(0)}%</span>} />
                      <KeyVal k="Target Date" v={fmtDate(linked.targetDate)} />
                      <div className="col-span-2"><KeyVal k="Funding Account" v={linked.accountId ? `${linked.accountId} · ${state.accounts.find((a) => a.id === linked.accountId)?.type ?? '—'}` : 'Not designated'} /></div>
                    </div>
                  )}
                  <div>
                    <Field label="Update Amount Allocated to Goal (SGD)" hint="optional">
                      <Input type="number" min={0} step={1000} value={updatedAmount} onChange={(e) => setUpdatedAmount(e.target.value)} />
                    </Field>
                    {linked && (
                      <div className="mt-1.5 font-mono text-[10px] text-fg-faint">Enter the client's latest total allocated amount.</div>
                    )}
                  </div>
                </div>
              )
            ) : (
              <div className="grid grid-cols-2 items-end gap-4">
                <Field label="Goal Type">
                  <Select value={newGoal.goalType} onChange={(e) => setNG('goalType', e.target.value)}><option>Property</option><option>Retirement</option><option>Education</option><option>Other</option></Select>
                </Field>
                <Field label="Goal Name"><Input value={newGoal.goalName} onChange={(e) => setNG('goalName', e.target.value)} placeholder="e.g. HDB downpayment" /></Field>
                <Field label="Funding Account" hint="optional">
                  <Select value={newGoal.accountId} onChange={(e) => setNG('accountId', e.target.value)}>
                    <option value="">Not designated</option>
                    {clientAccounts.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.type}</option>)}
                  </Select>
                </Field>
                <Field label="Amount Allocated to Goal (SGD)"><Input type="number" min={0} step={1000} value={newGoal.currentAmount} onChange={(e) => setNG('currentAmount', e.target.value)} /></Field>
                <Field label="Target Amount (SGD)"><Input type="number" min={1} step={1000} value={newGoal.targetAmount} onChange={(e) => setNG('targetAmount', e.target.value)} /></Field>
                <Field label="Target Date"><Input type="date" value={newGoal.targetDate} onChange={(e) => setNG('targetDate', e.target.value)} /></Field>
              </div>
            )}
            {goalMode === 'new' && previewGoal && (
              <div className="flex items-center justify-between font-mono text-[11px] tnum">
                <span className="uppercase tracking-[0.12em] text-fg-faint">Progress</span>
                <span className="text-violet">{goalProgress(previewGoal).toFixed(0)}%</span>
              </div>
            )}
          </div>
        </section>
      )}
      <Field label="Notes"><Textarea rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} required placeholder="Summary of the interaction…" /></Field>
      {willTask && <div className="font-mono text-[11px] text-amber border border-amber/40 bg-amber-dim/40 px-3 py-2">⚡ A follow-up Task will be auto-created and assigned to you.</div>}
      <div className="flex justify-end"><Button variant="primary" type="submit" disabled={!canSubmit}>Log Interaction</Button></div>
    </form>
  )
}

/* ================================================================== *
 * FEATURE 6 — AUTOMATED CLIENT ONBOARDING (folded into "New Client")
 * ================================================================== *
 * Drop a document → OCR extracts identity fields + confidence score.
 *   ≥ 90%  → profile auto-created (Verified), no manual gate.
 *   < 90%  → agent must review/correct fields, then Accept & Create.
 * A manual-entry path is always available as a fallback.
 * ================================================================== */

// Simulated document-extraction candidates — cycles so the demo shows both paths

const IDENTITY_FIELD_LABELS: Record<string, string> = {
  firstName: 'First Name', lastName: 'Last Name', nric: 'NRIC Number', passportNumber: 'Passport Number', dob: 'Date of Birth', gender: 'Gender',
  nationality: 'Nationality', address: 'Residential Address', countryOfIssue: 'Country of Issue', dateOfIssue: 'Date of Issue', expiryDate: 'Expiry Date',
}
const ONBOARDING_STATUS_LABEL: Record<OnboardingJobStatus, string> = {
  Open: 'Uploading', ExtractionPending: 'Processing', ManualReview: 'Manual Review', ExtractionReady: 'Extraction Ready', Confirmed: 'Confirmed', Discarded: 'Discarded',
}
const onboardingTone = (s: OnboardingJobStatus): Tone => (s === 'ExtractionReady' ? 'signal' : s === 'ManualReview' ? 'amber' : s === 'Discarded' ? 'neutral' : s === 'Confirmed' ? 'signal' : 'cyan')
const jobDisplayName = (job: OnboardingJob) => {
  const name = [job.extractedFields.firstName?.value, job.extractedFields.lastName?.value].filter(Boolean).join(' ')
  return name || `Draft · ${job.jobId}`
}

/* Document type + identity document upload — shared by AI-assisted capture and manual entry */
function DocumentUpload({ docType, fileName, onDocType, onUpload, manual = false, extraction = true }: { docType: 'NRIC' | 'Passport'; fileName: string; manual?: boolean; extraction?: boolean; onDocType: (t: 'NRIC' | 'Passport') => void; onUpload: (name: string) => void }) {
  const setDocType = onDocType
  const uploadedFileName = fileName
  const setUploadedFileName = (name: string) => onUpload(name)
  return (
    <>
      {!manual && <Field label="Document Type *">
        <Select value={docType} onChange={(e) => setDocType(e.target.value as 'NRIC' | 'Passport')} required>
          <option>NRIC</option><option>Passport</option>
        </Select>
      </Field>}
      {docType && !manual && extraction && (
        <div className="mt-3 border border-line bg-panel-2 px-3 py-2">
          <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-dim">Information extracted from {docType}</div>
          <div className="mt-1 font-mono text-[10px] leading-relaxed text-fg-faint">
            {docType === 'NRIC'
              ? 'Full Name · NRIC Number · Date of Birth · Gender · Nationality · Residential Address'
              : 'Full Name · Passport Number · Date of Birth · Gender · Nationality · Country of Issue · Date of Issue · Expiry Date'}
          </div>
        </div>
      )}
      <div
        role="button"
        tabIndex={0}
        className={`mt-4 block cursor-pointer border border-dashed transition-colors bg-ink py-10 text-center hover:border-signal ${uploadedFileName ? 'border-signal' : 'border-fg-faint'}`}
        onClick={() => setUploadedFileName(docType === 'NRIC' ? 'NRIC_S1234567A.pdf' : 'Passport_E1234567N.pdf')}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          setUploadedFileName(docType === 'NRIC' ? 'NRIC_S1234567A.pdf' : 'Passport_E1234567N.pdf')
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          if (!e.dataTransfer.files.length) return
          setUploadedFileName(docType === 'NRIC' ? 'NRIC_S1234567A.pdf' : 'Passport_E1234567N.pdf')
        }}
      >
        {uploadedFileName ? (
          <>
            <span className="mx-auto block h-3 w-3 rounded-full bg-signal" />
            <div className="mt-2 font-mono text-[12px] text-fg">{uploadedFileName}</div>
            <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-signal">Upload complete</div>
          </>
        ) : (
          <>
            <div className="font-mono text-xl text-fg-dim">▤</div>
            <div className="mt-2 font-mono text-[12px] text-fg">Drop {docType} scan here or click to upload</div>
            <div className="font-mono text-[10px] text-fg-faint mt-1">PNG / JPG / PDF · Max 10MB</div>
          </>
        )}
      </div>
    </>
  )
}

function NewClientModal({ jobId: resumedJobId, onClose, onDone }: { jobId: string | null; onClose: () => void; onDone: (clientId: string) => void }) {
  const { state, currentUser, createClientRecord, createOnboardingJob, confirmOnboardingJob, discardOnboardingJob, verifyClient, requestIdentityVerification } = useStore()
  // POST /api/clients created the client as Pending; POST /api/clients/{id}/verify runs next as its own step
  // Rejection alerts sit at the top of a long form, so they scroll themselves into view when shown
  const revealRef = React.useCallback((el: HTMLElement | null) => el?.scrollIntoView({ behavior: 'smooth', block: 'center' }), [])
  const [verification, setVerification] = useState<{ clientId: string; phase: 'created' | 'requested' | 'verifying' | 'Verified' | 'Rejected'; reason?: string } | null>(null)
  const [jobId, setJobId] = useState<string | null>(resumedJobId)
  const job = jobId ? state.onboardingJobs.find((j) => j.jobId === jobId) ?? null : null
  const [mode, setMode] = useState<'choose' | 'manual'>('choose')
  // Capture → Extract (Open / ExtractionPending) → Review (ManualReview / ExtractionReady) → Create Client (Confirmed)
  const stage: 'idle' | 'processing' | 'review' = !job ? 'idle' : job.status === 'Open' || job.status === 'ExtractionPending' ? 'processing' : 'review'
  const [docType, setDocType] = useState<'NRIC' | 'Passport'>(job?.docType ?? 'NRIC')
  const [uploadedFileName, setUploadedFileName] = useState(job?.uploadedFileName ?? '')
  const [contact, setContact] = useState({ email: '', phone: '', address: '', ...job?.manualFields.contact })
  const [profile, setProfile] = useState({
    employmentStatus: '',
    occupation: '',
    employerName: '',
    sourceOfIncome: '',
    annualIncomeBracket: '',
    ...job?.manualFields.profile,
  })
  const [passportAddress, setPassportAddress] = useState({
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    country: '',
    postalCode: '',
    ...job?.manualFields.passportAddress,
  })
  const setProfileField = (key: keyof typeof profile, value: string) => setProfile((previous) => ({ ...previous, [key]: value }))
  // Review draft: extracted identity values the agent may correct
  const [fields, setFields] = useState<Record<string, string>>({})
  const [corrected, setCorrected] = useState<Set<string>>(new Set())
  const [confirmError, setConfirmError] = useState<{ message: string; field?: string } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const confirmingRef = React.useRef(false) // blocks a second click before the disabled state renders
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  // Path A (waiting) and Path B (returning later) both land here once the job has a draft: populate the form in place
  const draftReady = stage === 'review' && job ? job.jobId : null
  useEffect(() => {
    if (!draftReady || !job) return
    setFields(Object.fromEntries(Object.entries(job.extractedFields).map(([k, f]) => [k, f.value])))
    if (job.docType === 'NRIC') {
      const loc = singaporeLocation(job.extractedFields.address?.value ?? '')
      setPassportAddress((previous) => ({ ...previous, addressLine1: previous.addressLine1 || (job.extractedFields.address?.value ?? '').replace(/,?\s*Singapore\s*\d{6}\s*$/i, ''), city: previous.city || loc.city, state: previous.state || loc.state, country: previous.country || loc.country, postalCode: previous.postalCode || loc.postalCode }))
    }
    setCorrected(new Set())
    if (job.rejectionReason) setConfirmError({ message: job.rejectionReason })
  }, [draftReady])

  const confidence = job?.overallConfidence ?? 0
  const passes = confidence >= EXTRACTION_THRESHOLD
  const lowConfidenceFields = job ? Object.entries(job.extractedFields).filter(([k, f]) => f.confidence < EXTRACTION_THRESHOLD && !corrected.has(k)).map(([k]) => k) : []
  const requiredProfileComplete = Boolean(
    contact.phone.trim()
    && contact.email.trim()
    && profile.employmentStatus
    && profile.occupation.trim()
    && profile.employerName.trim()
    && profile.sourceOfIncome
    && profile.annualIncomeBracket,
  )
  const requiredPassportAddressComplete = docType === 'NRIC' || Boolean(
    passportAddress.addressLine1.trim()
    && passportAddress.city.trim()
    && passportAddress.state.trim()
    && passportAddress.country.trim()
    && passportAddress.postalCode.trim(),
  )
  // Live duplicate check at capture — same rule the client service applies on confirmation
  const phoneDigits = (v: string) => v.replace(/\D/g, '').slice(-8)
  const emailTaken = Boolean(contact.email.trim()) && state.clients.some((c) => c.email.toLowerCase() === contact.email.trim().toLowerCase())
  const phoneTaken = phoneDigits(contact.phone).length === 8 && state.clients.some((c) => phoneDigits(c.phone) === phoneDigits(contact.phone))
  const phoneFormatError = liveError('phone', contact.phone)
  const emailFormatError = liveError('email', contact.email)
  const passportAddressErrors = docType === 'Passport'
    ? { addressLine1: liveError('address', passportAddress.addressLine1), city: liveError('city', passportAddress.city), state: liveError('state', passportAddress.state), country: liveError('country', passportAddress.country), postalCode: liveError('postalCode', passportAddress.postalCode, { country: passportAddress.country }) }
    : { addressLine1: null, city: null, state: null, country: null, postalCode: null }
  const captureValid = !phoneFormatError && !emailFormatError && !liveError('occupation', profile.occupation) && !liveError('employerName', profile.employerName) && Object.values(passportAddressErrors).every((e) => !e)
  const readyForExtraction = requiredProfileComplete && requiredPassportAddressComplete && Boolean(uploadedFileName) && !emailTaken && !phoneTaken && captureValid
  const manualFields = () => ({ contact: { ...contact, address: docType === 'Passport' || passportAddress.addressLine1?.trim() ? Object.values(passportAddress).filter(Boolean).join(', ') : contact.address }, profile, passportAddress })

  const submitForExtraction = () => {
    if (!readyForExtraction) return
    setJobId(createOnboardingJob({ docType, uploadedFileName, manualFields: manualFields() }))
  }

  const confirmJob = () => {
    if (!job || confirmingRef.current) return
    confirmingRef.current = true
    setConfirming(true) // disables the button; the store is also idempotent per job
    setConfirmError(null)
    const result = confirmOnboardingJob(job.jobId, { identity: fields, manualFields: manualFields() })
    if (result.ok) { verifyClient(result.clientId, { immediate: true }); onDone(result.clientId); return }
    confirmingRef.current = false
    setConfirming(false)
    setConfirmError({ message: result.error, field: result.field })
  }

  const discardJob = () => {
    if (job) discardOnboardingJob(job.jobId)
    setConfirmDiscard(false)
    onClose()
  }

  // Feature 2 path: same createClientRecord() as onboarding confirmation (validation, uniqueness, idempotency, document, audit)
  const [manualError, setManualError] = useState<string | null>(null)
  const manualSubmitting = React.useRef(false)
  const createManual = (d: any) => {
    if (manualSubmitting.current) return
    manualSubmitting.current = true
    setManualError(null)
    const result = createClientRecord(
      {
        ...d,
        city: d.city, state: d.state, country: d.country, postalCode: d.postalCode,
        idType: docType, status: 'Active',
      },
      { source: 'ManualUpload' },
    )
    // Normal onboarding: the profile is created first; identity verification is requested from the client next
    if (result.ok) { setVerification({ clientId: result.clientId, phase: 'created' }); return }
    manualSubmitting.current = false
    setManualError(result.error)
  }

  const steps: [string, boolean, boolean][] = [
    ['Capture', stage === 'idle', stage !== 'idle'],
    ['Extract', stage === 'processing', stage === 'review'],
    ['Review', stage === 'review', false],
    ['Create Client', false, false],
  ]
  const manualFormId = 'new-client-manual-form'
  const progress = (
    <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em]">
      {steps.map(([label, active, done], i) => (
        <React.Fragment key={label}>
          <span className={`flex items-center gap-2 ${active ? 'text-signal' : done ? 'text-fg-dim' : 'text-fg-faint'}`}>
            <span className={`h-4 w-4 rounded-full border ${active || done ? 'border-signal bg-signal' : 'border-fg-faint'}`} />
            {`0${i + 1}`} {label}
          </span>
          {i < steps.length - 1 && <span className="flex-1 border-t border-line" />}
        </React.Fragment>
      ))}
    </div>
  )
  const footerMessage = mode === 'manual'
    ? ''
    : stage === 'processing'
      ? 'Extraction continues in the background — you can close this and return from Pending Verification'
    : stage === 'review'
      ? 'Review every field — confirming creates the client profile'
      : ''
  const footer = verification ? (
    <div className="flex items-center justify-between gap-4">
      <span className="font-mono text-[10px] text-fg-faint">{verification.phase === 'created' ? 'You can also request verification later from the client profile' : 'Client created · identity verification is audit logged separately'}</span>
      <Button variant="primary" disabled={verification.phase === 'verifying'} onClick={() => onDone(verification.clientId)}>View Client Profile</Button>
    </div>
  ) : (
    <div className="flex items-center justify-between gap-4">
      <span className="font-mono text-[10px] text-fg-faint">{footerMessage}</span>
      <div className="flex shrink-0 gap-2">
        {job && mode !== 'manual' && <Button variant="danger" onClick={() => setConfirmDiscard(true)}>Discard Onboarding</Button>}
        {/* Once a job exists the agent either discards or confirms it; closing the drawer keeps the job for later */}
        {!(job && mode !== 'manual') && <Button onClick={onClose}>Cancel</Button>}
        {mode === 'manual' ? (
          <Button variant="primary" type="submit" form={manualFormId}>Create Profile</Button>
        ) : stage === 'idle' ? (
          <Button variant="primary" onClick={submitForExtraction} disabled={!readyForExtraction}>Submit for Extraction</Button>
        ) : stage === 'processing' ? (
          <Button variant="primary" disabled>Extracting…</Button>
        ) : (
          <Button variant="primary" onClick={confirmJob} disabled={confirming}>{confirming ? 'Creating…' : 'Confirm & Create Client'}</Button>
        )}
      </div>
    </div>
  )

  return (
    // The Capture → Extract → Review stepper only describes the AI-assisted path; manual entry is a single form
    <Drawer title={mode === 'manual' ? 'New Client · Manual Entry' : 'New Client · AI-Assisted Onboarding'} onClose={onClose} subheader={mode === 'manual' ? undefined : progress} footer={footer}>
      {confirmDiscard && job && (
        <ConfirmDialog
          title={`Discard Onboarding · ${jobDisplayName(job)}`}
          message="Discard this onboarding job? No client will be created and it will be removed from Pending Verification."
          confirmLabel="Discard Onboarding"
          destructive
          onClose={() => setConfirmDiscard(false)}
          onConfirm={discardJob}
        />
      )}
      {verification ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-line p-5 font-mono text-[12px]">
            <div className="text-[11px] uppercase tracking-[0.14em] text-fg-dim">Client {verification.clientId} created · Verification: Pending</div>
            {verification.phase === 'created' ? (
              <div className="mt-4 space-y-3">
                <div className="text-fg-dim leading-relaxed">Next, request identity verification. The client will be asked to submit their NRIC or passport; verification runs once the document is received.</div>
                <Button variant="primary" onClick={() => { requestIdentityVerification(verification.clientId); setVerification({ clientId: verification.clientId, phase: 'requested' }) }}>Request Identity Verification</Button>
              </div>
            ) : verification.phase === 'requested' ? (
              <div className="mt-4 text-cyan">✓ Verification requested — awaiting the client's identity document. Track it from the client profile.</div>
            ) : verification.phase === 'verifying' ? (
              <div className="mt-4 flex items-center gap-3 text-cyan"><span className="h-3 w-3 animate-pulse rounded-full bg-cyan" />Verifying Identity…</div>
            ) : verification.phase === 'Verified' ? (
              <div className="mt-4 text-signal">✓ Verification: Verified — the client's identity was confirmed against the submitted document.</div>
            ) : (
              <div role="alert" className="mt-4 border border-danger/40 bg-danger-dim/40 px-3 py-2 text-danger">✕ Verification: Rejected — {verification.reason}<div className="mt-1 text-[11px] text-fg-dim">The client was kept with status Rejected. Accounts cannot be opened for this client.</div></div>
            )}
          </div>
        </div>
      ) : mode === 'manual' ? (
        <div className="space-y-4">
          <button onClick={() => setMode('choose')} className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim hover:text-fg cursor-pointer">← back to document capture</button>
          {manualError && <div key={manualError} ref={revealRef} role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2 font-mono text-[11px] text-danger">✕ Client creation rejected — {manualError}</div>}
          <NewClientForm
            defaultAgent={currentUser!.id}
            agents={[]}
            canPickAgent={false}
            onSubmit={createManual}
            documentType={docType || 'NRIC'}
            onDocumentType={(t) => { setDocType(t); setUploadedFileName('') }}
            initialData={{
              phone: contact.phone,
              email: contact.email,
              ...profile,
              ...Object.fromEntries(Object.entries(passportAddress).filter(([, v]) => v)),
            }}
            formId={manualFormId}
            hideActions
          />
        </div>
      ) : (
        <div>
          {stage === 'idle' && (
            <div className="space-y-4">
              <p className="font-mono text-[11px] text-fg-dim leading-relaxed">Enter the client's contact, employment and income details, then upload their identity document.<br />The document will be securely processed to extract the client's information for review in the next step.</p>

              <div className="rounded-lg border border-line p-4">
                <div className="mb-4 flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-signal font-mono text-[12px] font-semibold text-ink">1</span>
                  <div>
                    <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Contact Information</div>
                    <div className="mt-0.5 font-mono text-[10px] text-fg-dim">Capture the client's primary contact details.</div>
                  </div>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <Field label="Mobile Number *"><Input value={contact.phone} onChange={(e) => setContact((previous) => ({ ...previous, phone: e.target.value }))} placeholder="e.g. +65 9123 4567" required className={phoneTaken || phoneFormatError ? 'border-danger' : ''} /></Field>
                    <FieldError error={phoneFormatError ?? (phoneTaken ? 'A client with this mobile number already exists.' : null)} />
                  </div>
                  <div>
                    <Field label="Email Address *"><Input type="email" value={contact.email} onChange={(e) => setContact((previous) => ({ ...previous, email: e.target.value }))} placeholder="e.g. name@email.com" required className={emailTaken || emailFormatError ? 'border-danger' : ''} /></Field>
                    <FieldError error={emailFormatError ?? (emailTaken ? 'A client with this email address already exists.' : null)} />
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-line p-4">
                <div className="mb-4 flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-signal font-mono text-[12px] font-semibold text-ink">2</span>
                  <div>
                    <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Employment & Income Information</div>
                    <div className="mt-0.5 font-mono text-[10px] text-fg-dim">Help us understand the client's employment and income profile.</div>
                  </div>
                </div>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <Field label="Employment Status *">
                    <Select value={profile.employmentStatus} onChange={(e) => setProfileField('employmentStatus', e.target.value)} required>
                      <option value="" disabled>Select</option><option>Employed</option><option>Self-Employed</option><option>Unemployed</option><option>Retired</option><option>Student</option>
                    </Select>
                  </Field>
                  <div><Field label="Occupation *"><Input value={profile.occupation} onChange={(e) => setProfileField('occupation', e.target.value)} placeholder="e.g. Operations Manager" required className={fieldErrorCls(liveError('occupation', profile.occupation))} /></Field><FieldError error={liveError('occupation', profile.occupation)} /></div>
                  <div><Field label="Employer Name *"><Input value={profile.employerName} onChange={(e) => setProfileField('employerName', e.target.value)} placeholder="e.g. Employer or business name" required className={fieldErrorCls(liveError('employerName', profile.employerName))} /></Field><FieldError error={liveError('employerName', profile.employerName)} /></div>
                  <Field label="Source of Income *">
                    <Select value={profile.sourceOfIncome} onChange={(e) => setProfileField('sourceOfIncome', e.target.value)} required>
                      <option value="" disabled>Select</option><option>Salary</option><option>Business Income</option><option>Investments</option><option>Pension</option><option>Family Support</option>
                    </Select>
                  </Field>
                  <Field label="Annual Income Bracket *">
                    <Select value={profile.annualIncomeBracket} onChange={(e) => setProfileField('annualIncomeBracket', e.target.value)} required>
                      <option value="" disabled>Select</option><option>Below SGD 30,000</option><option>SGD 30,000–49,999</option><option>SGD 50,000–74,999</option><option>SGD 75,000–99,999</option><option>SGD 100,000–149,999</option><option>SGD 150,000 and above</option>
                    </Select>
                  </Field>
                </div>
              </div>

              <div className="rounded-lg border border-line p-4">
                <div className="mb-4 flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-signal font-mono text-[12px] font-semibold text-ink">3</span>
                  <div>
                    <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Identity Document</div>
                    <div className="mt-0.5 font-mono text-[10px] text-fg-dim">Upload an identity document to automatically extract the client's details.</div>
                  </div>
                </div>
                <DocumentUpload docType={docType} fileName={uploadedFileName} onDocType={(t) => { setDocType(t); setUploadedFileName('') }} onUpload={setUploadedFileName} />
                {docType === 'Passport' && (
                  <div className="mt-4 border-t border-line pt-4">
                    <div className="mb-3">
                      <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Residential Address</div>
                      <div className="mt-0.5 font-mono text-[10px] text-fg-dim">Enter the client's address because it is not provided by the passport.</div>
                    </div>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <div><Field label="Address Line 1 *"><Input value={passportAddress.addressLine1} onChange={(e) => setPassportAddress((previous) => ({ ...previous, addressLine1: e.target.value }))} required className={fieldErrorCls(passportAddressErrors.addressLine1)} /></Field><FieldError error={passportAddressErrors.addressLine1} /></div>
                      <Field label="Address Line 2" hint="optional"><Input value={passportAddress.addressLine2} onChange={(e) => setPassportAddress((previous) => ({ ...previous, addressLine2: e.target.value }))} /></Field>
                      <div><Field label="City *"><Input value={passportAddress.city} onChange={(e) => setPassportAddress((previous) => ({ ...previous, city: e.target.value }))} required className={fieldErrorCls(passportAddressErrors.city)} /></Field><FieldError error={passportAddressErrors.city} /></div>
                      <div><Field label="State *"><Input value={passportAddress.state} onChange={(e) => setPassportAddress((previous) => ({ ...previous, state: e.target.value }))} required className={fieldErrorCls(passportAddressErrors.state)} /></Field><FieldError error={passportAddressErrors.state} /></div>
                      <div><Field label="Country *"><Input value={passportAddress.country} onChange={(e) => setPassportAddress((previous) => ({ ...previous, country: e.target.value }))} required className={fieldErrorCls(passportAddressErrors.country)} /></Field><FieldError error={passportAddressErrors.country} /></div>
                      <div><Field label="Postal Code *"><Input value={passportAddress.postalCode} onChange={(e) => setPassportAddress((previous) => ({ ...previous, postalCode: e.target.value }))} required className={fieldErrorCls(passportAddressErrors.postalCode)} /></Field><FieldError error={passportAddressErrors.postalCode} /></div>
                    </div>
                  </div>
                )}
                <div className="mt-3 border border-line bg-panel-2 px-3 py-2 font-mono text-[10px] text-fg-dim">ⓘ The document will be securely processed and used to extract the client's information for review in the next step.</div>
                <button onClick={() => setMode('manual')} className="mt-4 w-full border border-line bg-panel-2 px-3 py-3 text-left font-mono text-[10px] uppercase tracking-[0.14em] text-signal hover:border-signal cursor-pointer">Enter details manually →</button>
              </div>
            </div>
          )}

          {stage === 'processing' && job && (
            <div className="border border-signal/40 bg-signal-dim/20 p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="font-mono text-[12px] uppercase tracking-[0.14em] text-signal">✓ Document Uploaded</div>
                <Badge tone="cyan" dot>{ONBOARDING_STATUS_LABEL[job.status]}</Badge>
              </div>
              <div className="py-10 text-center">
                <div className="font-mono text-signal text-sm cursor-blink">Extracting client information</div>
                <div className="font-mono text-[11px] text-fg-faint mt-3">{job.uploadedFileName} · {job.docType}</div>
                <p className="mt-4 font-mono text-[11px] leading-relaxed text-fg-dim">You can stay on this page — the form will populate automatically —<br />or leave and continue later from <span className="text-fg">Pending Verification</span> on your dashboard.</p>
              </div>
              <div className="flex justify-start">
                <Button onClick={onClose}>← Back to Clients</Button>
              </div>
            </div>
          )}

          {stage === 'review' && (
            <div className="space-y-4">
              <div className={`flex items-center justify-between border px-3 py-2.5 ${passes ? 'border-signal/40 bg-signal-dim/40' : 'border-amber/40 bg-amber-dim/40'}`}>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim">Extraction Confidence</span>
                  {job && <Badge tone={onboardingTone(job.status)} dot>{ONBOARDING_STATUS_LABEL[job.status]}</Badge>}
                </div>
                <span className={`font-mono text-lg tnum ${passes ? 'text-signal' : 'text-amber'}`}>{(confidence * 100).toFixed(1)}%</span>
              </div>
              {lowConfidenceFields.length > 0 && (
                <div className="border border-amber/40 bg-amber-dim/40 px-3 py-2 font-mono text-[11px] text-amber">
                  ⚠ {lowConfidenceFields.length} field{lowConfidenceFields.length === 1 ? '' : 's'} below {(EXTRACTION_THRESHOLD * 100).toFixed(0)}% confidence need{lowConfidenceFields.length === 1 ? 's' : ''} attention: {lowConfidenceFields.map((k) => IDENTITY_FIELD_LABELS[k] ?? k).join(', ')}.
                </div>
              )}
              {confirmError && (
                <div key={confirmError.message} ref={revealRef} role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2 font-mono text-[11px] text-danger">✕ Client creation rejected — {confirmError.message}</div>
              )}
              <p className="font-mono text-[11px] text-fg-dim leading-relaxed">Review and correct the populated fields. Confirming is the verification step — the client is only created when you confirm.</p>
              <div className="rounded-lg border border-line p-4">
                <div className="mb-4 font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Contact Information</div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div><Field label="Mobile Number"><Input value={contact.phone} onChange={(e) => { setContact((previous) => ({ ...previous, phone: e.target.value })); if (confirmError?.field === 'phone') setConfirmError(null) }} className={confirmError?.field === 'phone' || liveError('phone', contact.phone) ? 'border-danger' : ''} /></Field><FieldError error={liveError('phone', contact.phone)} /></div>
                  <div><Field label="Email Address"><Input type="email" value={contact.email} onChange={(e) => { setContact((previous) => ({ ...previous, email: e.target.value })); if (confirmError?.field === 'email') setConfirmError(null) }} className={confirmError?.field === 'email' || liveError('email', contact.email) ? 'border-danger' : ''} /></Field><FieldError error={liveError('email', contact.email)} /></div>
                </div>
              </div>

              <div className="rounded-lg border border-line p-4">
                <div className="mb-4 font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Employment & Income Information</div>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <Field label="Employment Status"><Input value={profile.employmentStatus} onChange={(e) => setProfileField('employmentStatus', e.target.value)} /></Field>
                  <Field label="Occupation"><Input value={profile.occupation} onChange={(e) => setProfileField('occupation', e.target.value)} /></Field>
                  <Field label="Employer Name"><Input value={profile.employerName} onChange={(e) => setProfileField('employerName', e.target.value)} /></Field>
                  <Field label="Source of Income"><Input value={profile.sourceOfIncome} onChange={(e) => setProfileField('sourceOfIncome', e.target.value)} /></Field>
                  <Field label="Annual Income Bracket"><Input value={profile.annualIncomeBracket} onChange={(e) => setProfileField('annualIncomeBracket', e.target.value)} /></Field>
                </div>
              </div>

              <div className="rounded-lg border border-line p-4">
                <div className="mb-4 font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Identity Document</div>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <Field label="Document Type"><Input value={docType} readOnly /></Field>
                  {Object.entries(fields).filter(([k]) => k !== 'address').map(([k, v]) => {
                    const fieldConfidence = job?.extractedFields[k]?.confidence ?? 1
                    const edited = corrected.has(k)
                    const low = !edited && fieldConfidence < EXTRACTION_THRESHOLD
                    const ruleError = ['firstName', 'lastName', 'dob', 'gender', 'address'].includes(k) ? validateClientField(k as ClientFieldKey, v) : null
                    const rejected = confirmError?.field === k
                    return (
                      <div key={k}>
                        <Field label={IDENTITY_FIELD_LABELS[k] ?? k} hint={edited ? '✎ edited' : `${Math.round(fieldConfidence * 100)}%`}>
                          <Input value={v} onChange={(e) => { const next = e.target.value; setFields((previous) => ({ ...previous, [k]: next })); setCorrected((previous) => { const set = new Set(previous); if (next === job?.extractedFields[k]?.value) set.delete(k); else set.add(k); return set }) }} className={ruleError || rejected ? 'border-danger' : edited ? 'border-signal' : low ? 'border-amber' : ''} />
                        </Field>
                        <FieldError error={ruleError} />
                        {low && <div className="mt-1 font-mono text-[10px] text-amber">⚠ Low confidence — check against the document</div>}
                        {edited && <div className="mt-1 font-mono text-[10px] text-signal">Corrected by you · was "{job?.extractedFields[k]?.value}"</div>}
                      </div>
                    )
                  })}
                </div>
              </div>

              {(
                <div className="rounded-lg border border-line p-4">
                  <div className="mb-4 font-mono text-[11px] uppercase tracking-[0.14em] text-fg">Residential Address</div>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <Field label="Address Line 1"><Input value={passportAddress.addressLine1} onChange={(e) => setPassportAddress((previous) => ({ ...previous, addressLine1: e.target.value }))} /></Field>
                    <Field label="Address Line 2"><Input value={passportAddress.addressLine2} onChange={(e) => setPassportAddress((previous) => ({ ...previous, addressLine2: e.target.value }))} /></Field>
                    <Field label="City"><Input value={passportAddress.city} onChange={(e) => setPassportAddress((previous) => ({ ...previous, city: e.target.value }))} /></Field>
                    <Field label="State"><Input value={passportAddress.state} onChange={(e) => setPassportAddress((previous) => ({ ...previous, state: e.target.value }))} /></Field>
                    <Field label="Country"><Input value={passportAddress.country} onChange={(e) => setPassportAddress((previous) => ({ ...previous, country: e.target.value }))} /></Field>
                    <Field label="Postal Code"><Input value={passportAddress.postalCode} onChange={(e) => setPassportAddress((previous) => ({ ...previous, postalCode: e.target.value }))} /></Field>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Drawer>
  )
}

/* ================================================================== *
 * AUDIT LOG (cross-feature)
 * ================================================================== */
const catTone = { AUTH: 'cyan', USER: 'violet', CLIENT: 'signal', ACCOUNT: 'signal', TXN: 'amber', RISK: 'danger', INTERACTION: 'cyan', TASK: 'amber', COMPLAINT: 'danger', GOAL: 'violet', CASE_SUMMARY: 'violet', ONBOARDING: 'violet' } as const
const auditActionLabels: Record<string, string> = {
  USER_LOGIN: 'Signed In',
  USER_LOGOUT: 'Signed Out',
  USER_CREATED: 'User Created',
  USER_UPDATED: 'User Details Updated',
  USER_DEACTIVATED: 'Account Disabled',
  USER_DELETED: 'User Deleted',
  ROLE_CHANGED: 'Role Changed',
  PASSWORD_RESET_SENT: 'Password Reset Sent',
  SETUP_INVITATION_RESENT: 'Setup Invitation Resent',
  CLIENT_CREATED: 'Client Created',
  IDENTITY_VERIFICATION: 'Identity Verification',
  VERIFICATION_REQUESTED: 'Identity Verification Requested',
  DOCUMENT_SUBMITTED: 'Identity Document Submitted',
  CLIENT_UPDATED: 'Client Updated',
  CLIENT_VERIFIED: 'Client Verified',
  CLIENT_DELETED: 'Client Deleted',
  CLIENT_VIEWED: 'Client Profile Viewed',
  AUTH_LOGIN_FAILED: 'Sign-in Failed',
  INGESTION_STARTED: 'Ingestion Started',
  INGESTION_RECORD_REJECTED: 'Ingestion Record Rejected',
  INGESTION_FAILED: 'Ingestion Failed',
  INGESTION_RETRY_REQUESTED: 'Ingestion Retry Requested',
  ACCOUNT_CREATED: 'Account Opened',
  ACCOUNT_DELETED: 'Account Closed',
  TXN_FILE_INGESTED: 'Ingestion Completed',
  RISK_RECALC_SINGLE: 'Churn Risk Recalculated',
  BATCH_SCORING_RUN: 'Churn Risk Batch Completed',
  RISK_ANALYSIS_STARTED: 'Churn Risk Analysis Started',
  RISK_LEVEL_CHANGED: 'Churn Risk Level Changed',
  RISK_UNSCORED: 'Churn Risk Unscored',
  AI_REASONING_GENERATED: 'Churn Risk Reasoning Generated',
  CHURN_TASK_AUTO_CREATED: 'Churn Follow-up Task Auto-created',
  TASK_COMPLETED: 'Task Completed',
  INTERACTION_LOGGED: 'Interaction Created',
  COMPLAINT_STATUS_CHANGED: 'Complaint Status Changed',
  GOAL_CREATED: 'Goal Created',
  GOAL_UPDATED: 'Goal Updated',
  CASCADE_RESOLUTION: 'Cascade Resolution',
  CASE_SUMMARY_GENERATED: 'Case Summary Generated',
  TASK_STATUS_CHANGED: 'Task Status Changed',
  DOCUMENT_CONFIRMED: 'Identity Document Confirmed',
  EXTRACTION_SUBMITTED: 'Document Extraction Submitted',
  ONBOARDING_JOB_CREATED: 'Onboarding Job Created',
  DOCUMENT_EXTRACTION_COMPLETED: 'Document Extraction Completed',
  ONBOARDING_CONFIRMED: 'Onboarding Confirmed',
  CLIENT_CREATED_VIA_ONBOARDING: 'Client Created via Onboarding',
  CLIENT_CREATION_REJECTED: 'Client Creation Rejected',
  ONBOARDING_DISCARDED: 'Onboarding Discarded',
  ONBOARD_AUTO: 'Client Onboarding Completed',
  ONBOARD_MANUAL_REVIEW: 'Client Onboarding Reviewed',
}
const auditCategoryLabels: Record<string, string> = {
  all: 'All',
  AUTH: 'Authentication',
  USER: 'User Management',
  CLIENT: 'Client',
  ACCOUNT: 'Account',
  TXN: 'Transaction Ingestion',
  RISK: 'Churn Risk',
  INTERACTION: 'Interaction',
  TASK: 'Task',
  COMPLAINT: 'Complaint',
  GOAL: 'Goal',
  CASE_SUMMARY: 'AI Case Summary',
  ONBOARDING: 'Onboarding',
}
const auditFieldLabels: Record<string, string> = {
  agentId: 'Assigned Agent',
  status: 'Status',
  role: 'Role',
  verificationStatus: 'Verification Status',
  email: 'Email',
  phone: 'Phone',
  address: 'Address',
  nric: 'NRIC / Passport',
}

/* Audit display formatting — reads only what each stored record already holds (action, target, before/after, detail)
   and turns raw key=value text into readable labels. Nothing is inferred beyond the record; values stay masked. */
const AUDIT_KEY_LABELS: Record<string, string> = {
  status: 'Status', complaintStatus: 'Complaint Status', outcome: 'Outcome', riskLevel: 'Risk Level', level: 'Risk Level', currentAmount: 'Current Amount',
  role: 'Role', verificationStatus: 'Verification', agentId: 'Assigned Agent', name: 'Name', firstName: 'First Name', lastName: 'Last Name', nationality: 'Nationality',
  gender: 'Gender', passportNumber: 'Passport Number', nric: 'NRIC / Passport', email: 'Email', phone: 'Phone', address: 'Address', dob: 'Date of Birth',
  client: 'Client', clientId: 'Client', agent: 'Agent', type: 'Type', goal: 'Goal', target: 'Target Amount', via: 'Via Interaction', reason: 'Reason', source: 'Source',
  mfa: 'MFA', processed: 'Processed', accepted: 'Accepted', rejected: 'Rejected', trigger: 'Trigger', triggeredBy: 'Triggered By', model: 'Model', scoringModel: 'Scoring Model',
  generatedAt: 'Generated At', insight: 'Insight ID', startedAt: 'Started At', endedAt: 'Ended At', extractedAt: 'Extracted At', confirmedAt: 'Confirmed At', at: 'Recorded At',
  levelChanges: 'Level Changes', high: 'High', med: 'Medium', low: 'Low', unscored: 'Unscored', tasksCreated: 'Tasks Created', basedOnAccountCount: 'Active Accounts',
  confidence: 'Confidence', overallConfidence: 'Confidence', threshold: 'Threshold', lowConfidence: 'Low-confidence Fields', docType: 'Document Type', file: 'File',
  uploadedBy: 'Uploaded By', createdBy: 'Created By', previousStatus: 'Previous Status', discardedBy: 'Discarded By', corrections: 'Corrections', record: 'Record',
  account: 'Account', error: 'Error', retryOf: 'Retry Of', initialDeposit: 'Initial Deposit', branch: 'Branch', idempotencyKey: 'Idempotency Key', username: 'Username',
  regulatorFacing: 'Regulator-facing', completedBy: 'Completed By', reasons: 'Reasons', interactionId: 'Interaction', fields: 'Fields Changed', autoTask: 'Auto-created Task',
  attempt: 'Attempt', occupation: 'Occupation', employerName: 'Employer Name', employmentStatus: 'Employment Status', sourceOfIncome: 'Source of Income',
  annualIncomeBracket: 'Annual Income Bracket', city: 'City', state: 'State', country: 'Country', postalCode: 'Postal Code', idType: 'Document Type',
}
const AUDIT_VALUE_LABELS: Record<string, string> = {
  ManualUpload: 'Manual entry', AutofillExtraction: 'AI-assisted onboarding', ExtractionReady: 'Extraction Ready', ManualReview: 'Manual Review', ExtractionPending: 'Processing',
  'In-Progress': 'In Progress', 'not-enrolled': 'Not enrolled', passed: 'Passed', Simulated: 'Scheduled (demo run)', Retry: 'Admin retry', true: 'Yes', false: 'No', Med: 'Medium',
  root_admin: 'Root Admin', admin: 'Admin', agent: 'Agent', pending_setup: 'Pending Setup', active: 'Active', disabled: 'Disabled', none: 'Not scored',
}
// Technical fields stay in the record-details popup only
const AUDIT_TECHNICAL_KEYS = new Set(['model', 'scoringModel', 'generatedAt', 'idempotencyKey', 'startedAt', 'endedAt', 'extractedAt', 'confirmedAt', 'at', 'insight', 'interactionId', 'threshold', 'uploadedBy', 'createdBy', 'username', 'clientId', 'retryOf', 'completedBy', 'discardedBy', 'trigger'])
const auditKeyLabel = (key: string) => AUDIT_KEY_LABELS[key] ?? key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())

type AuditPair = [string, string]
// "a=1 b=two words · note · c=3" → pairs + free-text notes (values may contain spaces)
function parseAuditDetail(detail?: string): { pairs: AuditPair[]; notes: string[] } {
  const pairs: AuditPair[] = [], notes: string[] = []
  if (!detail) return { pairs, notes }
  detail.split(' · ').map((part) => part.trim()).filter(Boolean).forEach((segment) => {
    const keys = [...segment.matchAll(/(?:^|\s)([A-Za-z][A-Za-z]*)=/g)]
    if (!keys.length) { notes.push(segment); return }
    const lead = segment.slice(0, keys[0].index).trim()
    if (lead) notes.push(lead)
    keys.forEach((m, i) => {
      const start = m.index! + m[0].length
      const end = i + 1 < keys.length ? keys[i + 1].index! : segment.length
      let value = segment.slice(start, end).trim().replace(/^"(.*)"$/, '$1')
      const auto = value.match(/\s*→ auto-created (\S+)\s*$/)
      if (auto) { value = value.slice(0, auto.index).trim(); pairs.push([m[1], value]); pairs.push(['autoTask', auto[1]]); return }
      pairs.push([m[1], value])
    })
  })
  return { pairs, notes }
}
function parseAuditSide(value?: string): AuditPair[] {
  if (!value) return []
  return value.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const i = part.indexOf('=')
    return i === -1 ? ['value', part] : [part.slice(0, i).trim(), part.slice(i + 1).trim()]
  })
}

function readableAuditAction(action: string) {
  return auditActionLabels[action] ?? action.toLowerCase().split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

function parseAuditPairs(value?: string) {
  if (!value) return new Map<string, string>()
  const pairs = new Map<string, string>()
  value.split(';').map((part) => part.trim()).filter(Boolean).forEach((part) => {
    const separator = part.indexOf('=')
    if (separator === -1) pairs.set('value', part)
    else pairs.set(part.slice(0, separator).trim().split(' ').at(-1)!, part.slice(separator + 1).trim())
  })
  return pairs
}

function auditChanges(entry: AuditEntry) {
  if (entry.before === undefined && entry.after === undefined) return []
  const before = parseAuditPairs(entry.before)
  const after = parseAuditPairs(entry.after)
  const detailFields = entry.detail?.match(/fields=([^ ·]+)/)?.[1]?.split(',').filter(Boolean) ?? []
  const inferredField = entry.action === 'ROLE_CHANGED'
    ? 'role'
    : entry.action === 'TASK_STATUS_CHANGED' || entry.action === 'USER_DEACTIVATED'
      ? 'status'
      : entry.action === 'CLIENT_VERIFIED' || entry.action === 'IDENTITY_VERIFICATION'
        ? 'verificationStatus'
        : undefined
  const keys = [...new Set([...before.keys(), ...after.keys(), ...detailFields, ...(inferredField ? [inferredField] : [])])]
  return keys.map((key) => ({
    attribute: auditFieldLabels[key] ?? (key === 'value' ? 'Changed Value' : key.replace(/([A-Z])/g, ' $1').replace(/^./, (character) => character.toUpperCase())),
    before: before.get(key) ?? before.get('value'),
    after: after.get(key) ?? after.get('value'),
  }))
}

function parseIngestionAudit(entry: AuditEntry) {
  const detail = entry.detail ?? ''
  return {
    batchId: entry.target.startsWith('ING-') ? entry.target : entry.id,
    sourceFile: entry.target,
    startTime: entry.timestamp,
    endTime: entry.timestamp,
    status: detail.match(/status=(.*?) processed=/)?.[1] ?? 'Unknown',
    processed: detail.match(/processed=(\d+)/)?.[1] ?? '0',
    accepted: detail.match(/accepted=(\d+)/)?.[1] ?? '0',
    rejected: detail.match(/rejected=(\d+)/)?.[1] ?? '0',
    errors: detail.split(' · ')[1]?.split(' | ') ?? [],
  }
}

/* ================================================================== *
 * FEATURE 3 — TRANSACTION INGESTION (admin monitoring; ingestion itself runs on a schedule)
 * ================================================================== */
const ingestionTone = (s: IngestionBatch['status']): Tone => (s === 'Successful' ? 'signal' : s === 'Failed' ? 'danger' : 'amber')

function IngestionPage() {
  const { state, runIngestion } = useStore()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [running, setRunning] = useState<string | null>(null) // 'simulate' | batchId being retried
  const [toast, setToast] = useState('')
  const batches = state.ingestionBatches
  const latest = batches[0]
  const selected = batches.find((b) => b.batchId === selectedId) ?? null
  const needsRetry = (b: IngestionBatch) => b.status === 'Failed' && !b.retriedBy

  const run = (trigger: 'Simulated' | 'Retry', retryOf?: string) => {
    setRunning(retryOf ?? 'simulate')
    setTimeout(() => {
      const b = runIngestion(trigger, retryOf)
      setRunning(null)
      setToast(`${b.batchId} · ${b.status} — ${b.accepted} accepted, ${b.rejected} rejected`)
      if (retryOf) setSelectedId(b.batchId)
    }, 900)
  }

  return (
    <div className="enter space-y-4">
      <Panel title="Ingestion Status">
        <div className="grid sm:grid-cols-2 gap-x-8 px-5 py-2">
          <KeyVal k="Automatic Ingestion" v={<Badge tone="signal" dot>Active</Badge>} />
          <KeyVal k="Latest Run" v={latest ? <span className="flex items-center gap-2"><Badge tone={ingestionTone(latest.status)}>{latest.status}</Badge><span className="text-fg-dim">{fmtTime(latest.completedAt)}</span></span> : '—'} />
        </div>
      </Panel>

      <Panel title={`Ingestion History · ${batches.length}`}>
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
              <th className="text-left font-normal px-2 py-2">Batch ID</th><th className="text-left font-normal px-2 py-2">Date / Time</th><th className="text-left font-normal px-2 py-2">Triggered By</th><th className="text-left font-normal px-2 py-2">Status</th>
              <th className="text-right font-normal px-2 py-2">Processed</th><th className="text-right font-normal px-2 py-2">Accepted</th><th className="text-right font-normal px-2 py-2">Rejected</th>
            </tr></thead>
            <tbody>{batches.map((b) => (
              <tr key={b.batchId} onClick={() => setSelectedId(b.batchId)} className="cursor-pointer border-b border-line-soft hover:bg-panel-2">
                <td className="whitespace-nowrap px-2 py-2.5 font-mono text-fg">{b.batchId}</td>
                <td className="whitespace-nowrap px-2 py-2.5 font-mono text-fg-dim">{fmtTime(b.startedAt)}</td>
                <td className="px-2 py-2.5 text-[12px] text-fg-dim">{b.triggeredBy}{b.trigger !== 'Scheduled' && <div className="font-mono text-[10px] text-fg-faint">{b.trigger === 'Retry' ? 'retry' : 'demo run'}</div>}</td>
                <td className="whitespace-nowrap px-2 py-2.5"><Badge tone={ingestionTone(b.status)}>{b.status}</Badge>{b.retriedBy && <div className="mt-1 font-mono text-[10px] text-fg-faint">retried → {b.retriedBy}</div>}
                  {needsRetry(b) && <div className="mt-1.5" onClick={(e) => e.stopPropagation()}><Button size="sm" variant="danger" disabled={running !== null} onClick={() => run('Retry', b.batchId)}>{running === b.batchId ? 'Retrying…' : 'Retry Ingestion'}</Button></div>}</td>
                <td className="px-2 py-2.5 text-right font-mono tnum text-fg-dim">{b.processed}</td>
                <td className="px-2 py-2.5 text-right font-mono tnum text-signal">{b.accepted}</td>
                <td className={`px-2 py-2.5 text-right font-mono tnum ${b.rejected ? 'text-danger' : 'text-fg-faint'}`}>{b.rejected}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Panel>

      {selected && (
        <Modal title={`Ingestion Batch · ${selected.batchId}`} onClose={() => setSelectedId(null)} wide centered>
          <div className="space-y-4">
            <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
              <KeyVal k="Status" v={<Badge tone={ingestionTone(selected.status)}>{selected.status}</Badge>} />
              <KeyVal k="Started" v={fmtTime(selected.startedAt)} />
              <KeyVal k="Triggered By" v={`${selected.triggeredBy}${selected.trigger === 'Retry' ? ` · retry of ${selected.retryOf}` : selected.trigger === 'Simulated' ? ' · demo run' : ''}`} mono={false} />
              <KeyVal k="Processed" v={String(selected.processed)} />
              <KeyVal k="Accepted" v={String(selected.accepted)} />
              <KeyVal k="Rejected" v={String(selected.rejected)} />
              <div className="sm:col-span-3"><KeyVal k="Source File" v={selected.sourceFile} /></div>
            </div>
            {selected.errorMessage && (
              <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2">
                <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-danger">Error Message</div>
                <div className="mt-1 text-[13px] text-fg">{selected.errorMessage}</div>
              </div>
            )}
            {(selected.rejectionDetails.length > 0 || !selected.errorMessage) && <div>
              <h4 className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim mb-2">Rejection Details · {selected.rejectionDetails.length}</h4>
              {selected.rejectionDetails.length === 0 ? <Empty label="No rejected records — every record was accepted" /> : (
                <table className="w-full text-[13px]">
                  <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-3 py-2">Record ID</th><th className="text-left font-normal px-3 py-2">Account</th><th className="text-left font-normal px-3 py-2">Reason</th></tr></thead>
                  <tbody>{selected.rejectionDetails.map((r, i) => (
                    <tr key={i} className="border-b border-line-soft"><td className="px-3 py-2.5 font-mono text-fg-dim">{r.recordId}</td><td className="px-3 py-2.5 font-mono text-fg-dim">{r.accountId}</td><td className="px-3 py-2.5 text-danger">{r.reason}</td></tr>
                  ))}</tbody>
                </table>
              )}
            </div>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setSelectedId(null)}>Close</Button>
              {needsRetry(selected) && <Button variant="danger" disabled={running !== null} onClick={() => run('Retry', selected.batchId)}>{running === selected.batchId ? 'Retrying…' : 'Retry Ingestion'}</Button>}
            </div>
          </div>
        </Modal>
      )}
      {toast && <Toast message={toast} onClose={() => setToast('')} />}
    </div>
  )
}

export function AuditPage() {
  const { state } = useStore()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [action, setAction] = useState('all')
  const [actor, setActor] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [selected, setSelected] = useState<AuditEntry | null>(null)
  const actions = [...new Set(state.audit.map((entry) => entry.action))].sort((left, right) => readableAuditAction(left).localeCompare(readableAuditAction(right)))
  const actors = [...new Map(state.audit.map((entry) => [entry.actorId, { id: entry.actorId, name: entry.actorName }])).values()].sort((left, right) => left.name.localeCompare(right.name))

  const targetDisplay = (entry: AuditEntry) => {
    const client = state.clients.find((item) => item.id === entry.target)
    if (client) return { name: `${client.firstName} ${client.lastName}`, id: client.id }
    const user = state.users.find((item) => item.id === entry.target)
    if (user) return { name: user.name, id: user.id }
    const account = state.accounts.find((item) => item.id === entry.target)
    if (account) {
      const owner = state.clients.find((item) => item.id === account.clientId)
      return { name: owner ? `${owner.firstName} ${owner.lastName} · ${account.type}` : account.type, id: account.id }
    }
    return { name: entry.target === 'all clients' ? 'All Clients' : entry.target, id: entry.target }
  }
  const nameOf = (id: string) => {
    const user = state.users.find((item) => item.id === id)
    if (user) return user.name
    const client = state.clients.find((item) => item.id === id)
    if (client) return `${client.firstName} ${client.lastName}`
    return null
  }
  // One value, made readable: IDs → names, ISO times → dates, enums → labels, amounts → SGD, ratios → %
  const fmtValue = (key: string, raw?: string): string => {
    if (raw === undefined || raw === '') return '—'
    const v = raw.trim()
    if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/.test(v)) return fmtTime(v)
    const named = nameOf(v)
    if (named) return named
    if (v.includes('→')) return v.split('→').map((part) => fmtValue(key, part.trim())).join(' → ')
    if (AUDIT_VALUE_LABELS[v]) return AUDIT_VALUE_LABELS[v]
    if (['currentAmount', 'target', 'targetAmount'].includes(key) && /^-?\d+(\.\d+)?$/.test(v)) return fmtMoney(Number(v), 'SGD')
    if (['overallConfidence', 'threshold'].includes(key) && /^0?\.\d+$|^1(\.0+)?$/.test(v)) return `${Math.round(Number(v) * 100)}%`
    if (['fields', 'lowConfidence'].includes(key)) return v.split(',').filter(Boolean).map(auditKeyLabel).join(', ')
    if (key === 'reasons') return v.split(' | ').join('; ')
    return v
  }
  const readableValue = (value?: string) => fmtValue('value', value)
  // Free text keeps its wording; only system enum tokens inside it are relabelled
  const cap = (text: string) => { const t = text.replace(/\b(ManualReview|ExtractionReady|ExtractionPending|ManualUpload|AutofillExtraction)\b/g, (m) => AUDIT_VALUE_LABELS[m] ?? m); return t.charAt(0).toUpperCase() + t.slice(1) }

  type SummaryLine = { label?: string; before?: string; after?: string; text?: string }
  // Concise, human-readable summary for the table column
  const auditSummary = (entry: AuditEntry): SummaryLine[] => {
    const { pairs, notes } = parseAuditDetail(entry.detail)
    const get = (key: string) => pairs.find(([k]) => k === key)?.[1]
    const show = (key: string) => (get(key) === undefined ? '' : fmtValue(key, get(key)))
    const join = (...parts: string[]) => parts.filter(Boolean).join(' · ')
    const target = targetDisplay(entry).name

    // Before → after values recorded on the entry
    const before = parseAuditSide(entry.before), after = parseAuditSide(entry.after)
    const inferred = entry.action === 'ROLE_CHANGED' ? 'role' : entry.action === 'IDENTITY_VERIFICATION' || entry.action === 'CLIENT_VERIFIED' ? 'verificationStatus' : null
    const keys = [...new Set([...before.map(([k]) => k), ...after.map(([k]) => k)])]
    const changes: SummaryLine[] = keys.filter((k) => before.find(([x]) => x === k)?.[1] !== after.find(([x]) => x === k)?.[1]).map((k) => {
      const key = k === 'value' && inferred ? inferred : k
      const b = before.find(([x]) => x === k)?.[1], a = after.find(([x]) => x === k)?.[1]
      return b === undefined ? { text: `${auditKeyLabel(key)}: ${fmtValue(key, a)}` } : { label: auditKeyLabel(key), before: fmtValue(key, b), after: fmtValue(key, a) }
    })

    const text = (t: string): SummaryLine[] => (t ? [{ text: t }] : [])
    switch (entry.action) {
      case 'USER_LOGIN': return text(join('Signed in', get('mfa') ? `MFA ${show('mfa').toLowerCase()}` : ''))
      case 'USER_LOGOUT': return text('Signed out')
      case 'AUTH_LOGIN_FAILED': return text(join(`Sign-in failed${get('reason') ? ` — ${get('reason')}` : ''}`, get('attempt') ? `attempt ${get('attempt')}` : ''))
      case 'PASSWORD_RESET_SENT': case 'SETUP_INVITATION_RESENT': return text(cap(notes[0] ?? readableAuditAction(entry.action)))
      case 'USER_CREATED': {
        const role = get('role') ?? after.find(([k]) => k === 'role')?.[1]
        const status = after.find(([k]) => k === 'status')?.[1]
        return text(join(`Created ${role ? fmtValue('role', role) + ' ' : ''}account`, status ? `Status: ${fmtValue('status', status)}` : ''))
      }
      case 'USER_UPDATED': return changes.length ? changes : text(notes[0] ? `Updated: ${notes[0].split(',').map(auditKeyLabel).join(', ')}` : 'User details updated')
      case 'USER_DEACTIVATED': return changes.length ? changes : text('CRM access disabled')
      case 'USER_DELETED': return text('User account deleted')
      case 'CLIENT_CREATED': return text(join('Client profile created', get('source') ? `via ${show('source').toLowerCase()}` : '', get('verificationStatus') ? `Verification: ${show('verificationStatus')}` : ''))
      case 'CLIENT_VIEWED': return text(cap(notes[0] ?? 'Profile opened'))
      case 'VERIFICATION_REQUESTED': return [...text(cap(notes[0] ?? 'Identity document requested from client')), ...changes]
      case 'DOCUMENT_SUBMITTED': return text(join(`${get('docType') ?? 'Document'} submitted by client`, get('file') ?? ''))
      case 'CLIENT_UPDATED': return changes.length ? changes : text(get('fields') ? `Updated: ${show('fields')}` : 'Profile updated')
      case 'CLIENT_DELETED': return [...changes, ...text(changes.length ? '' : 'Client deleted')]
      case 'IDENTITY_VERIFICATION': return [...changes, ...text(get('reason') ? `Reason: ${get('reason')}` : '')]
      case 'ACCOUNT_CREATED': return text(join(`Opened ${get('type') ? get('type') + ' ' : ''}account`, get('initialDeposit') ? `Initial deposit ${get('initialDeposit')}` : '', get('branch') ? `Branch ${get('branch')}` : ''))
      case 'ACCOUNT_DELETED': return [...changes, ...text(get('reason') ? `Reason: ${get('reason')}` : '')]
      case 'INGESTION_STARTED': return text(join('Batch started', get('trigger') ? show('trigger') : ''))
      case 'INGESTION_RECORD_REJECTED': return text(`${get('record') ?? 'Record'}${get('account') ? ` (${get('account')})` : ''} rejected${get('reason') ? ` — ${get('reason')}` : ''}`)
      case 'INGESTION_FAILED': return text(`Batch failed${get('error') ? ` — ${get('error')}` : ''}`)
      case 'INGESTION_RETRY_REQUESTED': return text(cap(notes[0] ?? 'Retry requested'))
      case 'TXN_FILE_INGESTED': return text(join(show('status'), get('processed') ? `${get('processed')} processed` : '', get('accepted') ? `${get('accepted')} accepted` : '', get('rejected') ? `${get('rejected')} rejected` : ''))
      case 'RISK_ANALYSIS_STARTED': return text(join('Churn analysis started', get('triggeredBy') ? `Triggered by ${show('triggeredBy').toLowerCase()}` : ''))
      case 'BATCH_SCORING_RUN': return text(join(get('processed') ? `${get('processed')} clients scored` : 'Scoring run completed', get('levelChanges') ? `${get('levelChanges')} level changes` : '', get('tasksCreated') ? `${get('tasksCreated')} tasks created` : ''))
      case 'RISK_LEVEL_CHANGED': return [...changes, ...text(get('triggeredBy') ? `Triggered by ${show('triggeredBy').toLowerCase()}` : '')]
      case 'RISK_RECALC_SINGLE': {
        const [b, a] = (get('level') ?? '').split('→')
        return [...(a ? [{ label: 'Risk Level', before: fmtValue('level', b), after: fmtValue('level', a) }] : []), ...text(get('triggeredBy') ? `Triggered by ${show('triggeredBy').toLowerCase()}` : '')]
      }
      case 'RISK_UNSCORED': return text(`Not scored${get('reason') ? ` — ${get('reason')}` : ''}`)
      case 'AI_REASONING_GENERATED': {
        const reasons = (get('reasons') ?? '').split(' | ').filter(Boolean)
        return text(reasons.length ? `Top reason: ${reasons[0]}${reasons.length > 1 ? ` (+${reasons.length - 1} more)` : ''}` : 'AI reasoning generated')
      }
      case 'CHURN_TASK_AUTO_CREATED': return text(join('Follow-up task created', get('client') ? `for ${show('client')}` : '', get('agent') ? `assigned to ${show('agent')}` : ''))
      case 'INTERACTION_LOGGED': return text(join(show('type') !== '—' ? show('type') : 'Interaction', get('outcome') ? `Outcome: ${get('outcome')}` : '', get('autoTask') ? `Task ${get('autoTask')} created` : ''))
      case 'CASCADE_RESOLUTION': return [...changes, ...text(get('triggeredBy') ? `Triggered by ${get('triggeredBy')!.charAt(0).toLowerCase()}${get('triggeredBy')!.slice(1)}` : '')]
      case 'COMPLAINT_STATUS_CHANGED': case 'TASK_STATUS_CHANGED': case 'GOAL_UPDATED': case 'GOAL_CREATED': return changes.length ? [...(entry.action === 'GOAL_CREATED' && get('goal') ? text(`Created goal "${get('goal')}"`) : []), ...changes] : text(notes[0] ? cap(notes[0]) : readableAuditAction(entry.action))
      case 'CASE_SUMMARY_GENERATED': return text(join('AI case summary generated', get('triggeredBy') ? `Trigger: ${show('triggeredBy')}` : ''))
      case 'ONBOARDING_JOB_CREATED': return text(join(`${get('docType') ?? 'Document'} uploaded for extraction`, get('file') ?? ''))
      case 'DOCUMENT_EXTRACTION_COMPLETED': {
        const status = after.find(([k]) => k === 'status')?.[1] ?? get('status')
        const conf = get('confidence') ?? (get('overallConfidence') ? show('overallConfidence') : undefined)
        return text(join('Extraction completed', conf ? `${conf} confidence` : '', status ? `→ ${fmtValue('status', status)}` : ''))
      }
      case 'ONBOARDING_CONFIRMED': return [...text(get('corrections') !== undefined ? `Confirmed with ${get('corrections')} correction${get('corrections') === '1' ? '' : 's'}` : 'Confirmed'), ...changes]
      case 'CLIENT_CREATED_VIA_ONBOARDING': return text(join(get('clientId') ? `Created ${show('clientId')}` : 'Client created', get('verificationStatus') ? `Verification: ${get('verificationStatus')}` : ''))
      case 'CLIENT_CREATION_REJECTED': return text(`Rejected${get('reason') ? ` — ${cap(get('reason')!)}` : ''}`)
      case 'ONBOARDING_DISCARDED': return text(join('Discarded', get('previousStatus') ? `from ${show('previousStatus')}` : '', 'no client created'))
      case 'DOCUMENT_CONFIRMED': return text(cap(notes[0] ?? 'Document confirmed'))
    }
    if (changes.length) return changes
    const readable = pairs.filter(([k]) => !AUDIT_TECHNICAL_KEYS.has(k)).slice(0, 3).map(([k, v]) => `${auditKeyLabel(k)}: ${fmtValue(k, v)}`)
    return text(join(...notes.map(cap), ...readable) || `${readableAuditAction(entry.action)} · ${target}`)
  }
  const description = (entry: AuditEntry) => auditSummary(entry).map((l) => l.text ?? `${l.label}: ${l.before} → ${l.after}`).join(' · ')
  // Every stored detail, labelled, for the popup
  const auditDetailRows = (entry: AuditEntry): [string, string][] => {
    const { pairs, notes } = parseAuditDetail(entry.detail)
    return [...notes.map((n): [string, string] => ['Note', cap(n)]), ...pairs.map(([k, v]): [string, string] => [auditKeyLabel(k), fmtValue(k, v)])]
  }

  const rows = state.audit.filter((entry) => {
    const target = targetDisplay(entry)
    const matchesSearch = `${entry.actorName} ${readableAuditAction(entry.action)} ${target.name} ${target.id} ${entry.detail ?? ''}`.toLowerCase().includes(search.toLowerCase())
    const matchesCategory = category === 'all' || entry.category === category
    const matchesAction = action === 'all' || entry.action === action
    const matchesActor = actor === 'all' || entry.actorId === actor
    const timestamp = new Date(entry.timestamp)
    const matchesFrom = !dateFrom || timestamp >= new Date(`${dateFrom}T00:00:00`)
    const matchesTo = !dateTo || timestamp <= new Date(`${dateTo}T23:59:59`)
    return matchesSearch && matchesCategory && matchesAction && matchesActor && matchesFrom && matchesTo
  })

  return (
    <div className="enter">
      {/* Read-only: entries are append-only, hash-chained and masked before storage — there are no edit or delete controls */}
      <Panel title={`Audit Trail · ${rows.length} entries`}>
        <FilterBar
          active={Boolean(search || dateFrom || dateTo) || category !== 'all' || action !== 'all' || actor !== 'all'}
          onClear={() => { setSearch(''); setCategory('all'); setAction('all'); setActor('all'); setDateFrom(''); setDateTo('') }}
          shown={rows.length}
          total={state.audit.length}
        >
          <div className="min-w-56 flex-1 max-w-sm">
            <Field label="Search"><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search audit logs…" /></Field>
          </div>
          <FilterSelect label="Category" width="w-40" value={category} onChange={setCategory}>
            {Object.entries(auditCategoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </FilterSelect>
          <FilterSelect label="Action" width="w-56" value={action} onChange={setAction}>
            <option value="all">All</option>
            {actions.map((value) => <option key={value} value={value}>{readableAuditAction(value)}</option>)}
          </FilterSelect>
          <FilterSelect label="Actor" width="w-44" value={actor} onChange={setActor}>
            <option value="all">All</option>
            {actors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </FilterSelect>
          {/* Both dates live inside one bordered box so the range reads as a single filter */}
          <div className="w-80">
            <Field label="Date Range">
              <div className="flex h-9 items-center gap-2 border border-line bg-ink px-3 focus-within:border-signal transition-colors">
                <input aria-label="Date range start" type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none" />
                <span className="font-mono text-[11px] text-fg-faint">→</span>
                <input aria-label="Date range end" type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none" />
              </div>
            </Field>
          </div>
        </FilterBar>
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
                <th className="text-left font-normal px-4 py-2.5">Timestamp</th>
                <th className="text-left font-normal px-4 py-2.5">Actor</th>
                <th className="text-left font-normal px-4 py-2.5">Action</th>
                <th className="text-left font-normal px-4 py-2.5">Target</th>
                <th className="text-left font-normal px-4 py-2.5">Detail / Before → After</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5}><Empty label="No audit records match these filters" /></td></tr>}
              {rows.map((entry) => {
                const target = targetDisplay(entry)
                const changes = auditChanges(entry)
                return (
                  <tr key={entry.id} onClick={() => setSelected(entry)} className="border-b border-line-soft hover:bg-panel-2 align-top cursor-pointer">
                    <td className="px-4 py-3 font-mono text-fg-faint whitespace-nowrap">{fmtTime(entry.timestamp)}</td>
                    <td className="px-4 py-3 whitespace-nowrap"><div className="text-fg">{entry.actorName}</div><div className="font-mono text-[10px] text-fg-faint">{entry.actorId}</div></td>
                    <td className="px-4 py-3"><div className="flex items-center gap-2 whitespace-nowrap"><Badge tone={catTone[entry.category]}>{(auditCategoryLabels[entry.category] ?? entry.category).toUpperCase()}</Badge><span className="font-mono text-fg">{readableAuditAction(entry.action)}</span></div></td>
                    <td className="px-4 py-3"><div className="text-fg">{target.name}</div>{target.id !== target.name && <div className="font-mono text-[10px] text-fg-faint">{target.id}</div>}</td>
                    <td className="px-4 py-3 text-fg-dim max-w-lg">
                      {auditSummary(entry).map((line, i) => line.text !== undefined
                        ? <div key={i} className="mb-0.5 last:mb-0">{line.text}</div>
                        : <div key={i} className="mb-0.5 last:mb-0"><span className="text-fg-faint">{line.label}:</span> <span className="text-danger">{line.before}</span><span className="mx-1.5 text-fg-faint">→</span><span className="text-signal">{line.after}</span></div>)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {selected && (() => {
        const target = targetDisplay(selected)
        const changes = auditChanges(selected)
        const ingestion = selected.action === 'TXN_FILE_INGESTED' ? parseIngestionAudit(selected) : null
        return (
          <Modal title={`Audit Record · ${selected.id}`} onClose={() => setSelected(null)} wide centered viewport>
            {ingestion ? (
              <div className="space-y-4">
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8">
                  <KeyVal k="Batch ID" v={ingestion.batchId} />
                  <KeyVal k="Source File" v={ingestion.sourceFile} />
                  <KeyVal k="Processing Status" v={ingestion.status} mono={false} />
                  <KeyVal k="Start Time" v={fmtTime(ingestion.startTime)} />
                  <KeyVal k="End Time" v={fmtTime(ingestion.endTime)} />
                  <KeyVal k="Triggered By" v={`${selected.actorName} · ${selected.actorId}`} />
                  <KeyVal k="Records Processed" v={ingestion.processed} />
                  <KeyVal k="Records Accepted" v={ingestion.accepted} />
                  <KeyVal k="Records Rejected" v={ingestion.rejected} />
                </div>
                {ingestion.errors.length > 0 && <div className="border border-danger/40 bg-danger-dim/40 p-3"><div className="font-mono text-[10px] uppercase tracking-[0.12em] text-danger">Rejection Details</div>{ingestion.errors.map((error, index) => <div key={index} className="mt-2 font-mono text-[11px] text-fg">{error}</div>)}</div>}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8">
                  <KeyVal k="Timestamp" v={fmtTime(selected.timestamp)} />
                  <KeyVal k="Actor" v={`${selected.actorName} · ${selected.actorId}`} />
                  <KeyVal k="Action" v={readableAuditAction(selected.action)} mono={false} />
                  <KeyVal k="Target" v={`${target.name}${target.id !== target.name ? ` · ${target.id}` : ''}`} mono={false} />
                  <KeyVal k="Category" v={auditCategoryLabels[selected.category] ?? selected.category} mono={false} />
                  <KeyVal k="Description" v={description(selected)} mono={false} />
                </div>
                {changes.length > 0 && <div className="border border-line"><div className="border-b border-line bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Changed Data</div>{changes.map((change) => <div key={change.attribute} className="grid sm:grid-cols-3 gap-3 border-b border-line-soft px-4 py-3 last:border-0"><span className="font-mono text-[11px] text-fg">{change.attribute}</span><span className="text-[12px] text-danger">{readableValue(change.before)}</span><span className="text-[12px] text-signal">{readableValue(change.after)}</span></div>)}</div>}
              </div>
            )}
            {auditDetailRows(selected).length > 0 && (
              <div className="mt-4 border border-line">
                <div className="border-b border-line bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Recorded Details</div>
                {auditDetailRows(selected).map(([label, value], i) => (
                  <div key={i} className="grid sm:grid-cols-3 gap-3 border-b border-line-soft px-4 py-2.5 last:border-0">
                    <span className="font-mono text-[11px] text-fg-dim">{label}</span>
                    <span className="sm:col-span-2 text-[12px] text-fg break-words">{value}</span>
                  </div>
                ))}
              </div>
            )}
          </Modal>
        )
      })()}
    </div>
  )
}
