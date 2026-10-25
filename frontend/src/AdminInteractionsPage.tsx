import { useEffect, useState } from 'react'
import { Panel, Button, Field, Select, Badge, Empty, Modal, KeyVal } from './ui'
import { fmtTime } from './store'
import { listAdminInteractions } from './api/interactions.js'
import { listUsers } from './api/users.js'
import { getClient } from './api/clients.js'

/* Admin Interaction Oversight — GET /api/admin/interactions
   Unresolved complaints (complaintStatus Open/Investigating) and Follow-up Required
   interactions are visually distinguished via a coloured left border on each row. */

type Tone = NonNullable<React.ComponentProps<typeof Badge>['tone']>

const iTone = (t: string): Tone => (t === 'Complaint' ? 'danger' : t === 'Goal Discussion' ? 'violet' : 'cyan')
const oTone = (o: string): Tone => (o === 'Resolved' ? 'signal' : o === 'Escalated' ? 'danger' : 'amber')
const csTone = (s: string): Tone => (s === 'Open' ? 'danger' : s === 'Investigating' ? 'amber' : s === 'Resolved' ? 'signal' : 'neutral')

function rowAttention(row: any): 'danger' | 'amber' | null {
  if (row.type === 'Complaint' && row.complaintStatus && row.complaintStatus !== 'Closed') return 'danger'
  if (row.outcome === 'Follow-up Required') return 'amber'
  return null
}

function FilterSelect({ label, width, value, onChange, children }: { label: string; width: string; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <div className={width}>
      <Field label={label}>
        <Select value={value} onChange={(e) => onChange(e.target.value)} className="text-[12px]">{children}</Select>
      </Field>
    </div>
  )
}

const PAGE_SIZE = 20

const loadError = (error: any) =>
  error?.status === 401 ? 'Your session ended. Sign in again.'
    : error?.status === 403 ? 'You do not have permission to view interactions.'
      : 'Unable to load interactions. Please retry.'

export function AdminInteractionsPage() {
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    listUsers('role=Agent&pageSize=100')
      .then((res: any) => setAgents((res.items ?? []).map((u: any) => ({ id: u.userId, name: `${u.firstName} ${u.lastName}` }))))
      .catch(() => {})
  }, [])

  const [agentId, setAgentId] = useState('all')
  const [type, setType] = useState('all')
  const [status, setStatus] = useState('all')
  const [complaintStatus, setComplaintStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<{ items: any[]; totalItems: number; pageSize: number } | null>(null)
  const [error, setError] = useState('')

  // clientId → "First Last" name map, populated after each page loads
  const [clientNames, setClientNames] = useState<Record<string, string>>({})

  const filter = (set: (v: string) => void) => (v: string) => { set(v); setPage(1) }
  const filtered = agentId !== 'all' || type !== 'all' || status !== 'all' || complaintStatus !== 'all'

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    listAdminInteractions(
      {
        agentId: agentId !== 'all' ? agentId : undefined,
        type: type !== 'all' ? type : undefined,
        status: status !== 'all' ? status : undefined,
        complaintStatus: complaintStatus !== 'all' ? complaintStatus : undefined,
        page,
        pageSize: PAGE_SIZE,
      },
      { signal: controller.signal },
    )
      .then((result: any) => {
        setList(result)
        // Resolve client names for IDs we haven't seen yet
        const newIds: string[] = (result.items ?? [])
          .map((r: any) => r.clientId)
          .filter((id: string) => id && !clientNames[id])
        const unique = [...new Set<string>(newIds)]
        if (unique.length > 0) {
          Promise.allSettled(unique.map((id) => getClient(id, { signal: controller.signal }))).then((results) => {
            const updates: Record<string, string> = {}
            results.forEach((r, i) => {
              if (r.status === 'fulfilled') {
                const c = (r.value as any)?.client ?? r.value
                updates[unique[i]] = `${c.firstName} ${c.lastName}`
              }
            })
            if (Object.keys(updates).length > 0) setClientNames((prev) => ({ ...prev, ...updates }))
          })
        }
      })
      .catch((e: any) => { if (!controller.signal.aborted) { setList(null); setError(loadError(e)) } })
    return () => controller.abort()
  }, [agentId, type, status, complaintStatus, page, reload])

  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  const clientName = (id: string) => clientNames[id] ?? '…'

  const knownAgentIds = new Set(agents.map((a) => a.id))
  // Once the agents list has loaded, hide interactions from unknown/mock agent IDs
  const allRows = list?.items ?? []
  const rows = agents.length > 0 ? allRows.filter((r: any) => knownAgentIds.has(r.agentId)) : allRows
  const totalPages = Math.max(1, Math.ceil((list?.totalItems ?? 0) / (list?.pageSize ?? PAGE_SIZE)))

  // Detail modal
  const [detail, setDetail] = useState<any | null>(null)

  return (
    <div className="enter space-y-4">
      {/* Legend */}
      <div className="flex items-center gap-6 font-mono text-[12px] text-fg-dim">
        <span className="flex items-center gap-2"><span className="inline-block w-3 h-4 border-l-2 border-danger bg-danger/5" /> Unresolved complaint</span>
        <span className="flex items-center gap-2"><span className="inline-block w-3 h-4 border-l-2 border-amber bg-amber/5" /> Follow-up required</span>
      </div>

      <Panel>
        <div className="flex flex-wrap gap-3 px-4 py-4">
          <FilterSelect label="Type" width="w-52" value={type} onChange={filter(setType)}>
            <option value="all">All Types</option>
            <option>Complaint</option>
            <option>Goal Discussion</option>
            <option>Account Servicing</option>
            <option>Financial Planning/Product Review</option>
            <option>General Enquiry</option>
          </FilterSelect>
          <FilterSelect label="Outcome" width="w-44" value={status} onChange={filter(setStatus)}>
            <option value="all">All Outcomes</option>
            <option value="Resolved">Resolved</option>
            <option value="Follow-up Required">Follow-up Required</option>
            <option value="Escalated">Escalated</option>
          </FilterSelect>
          <FilterSelect label="Complaint Status" width="w-44" value={complaintStatus} onChange={filter(setComplaintStatus)}>
            <option value="all">All</option>
            <option>Open</option>
            <option>Investigating</option>
            <option>Resolved</option>
            <option>Closed</option>
          </FilterSelect>
          <FilterSelect label="Agent" width="w-52" value={agentId} onChange={filter(setAgentId)}>
            <option value="all">All Agents</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </FilterSelect>
        </div>

        {error ? (
          <div role="alert" className="m-4 flex items-center justify-between gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
            <span className="text-[13px] text-fg">{error}</span>
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>Retry</Button>
          </div>
        ) : !list ? (
          <Empty label="Loading interactions…" />
        ) : rows.length === 0 ? (
          <Empty label={filtered ? 'No interactions match these filters' : 'No interactions yet'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line">
                  <th className="text-left font-normal px-4 py-2.5">Date / Time</th>
                  <th className="text-left font-normal px-4 py-2.5">Client</th>
                  <th className="text-left font-normal px-4 py-2.5">Agent</th>
                  <th className="text-left font-normal px-4 py-2.5">Type</th>
                  <th className="text-left font-normal px-4 py-2.5">Outcome</th>
                  <th className="text-left font-normal px-4 py-2.5">Complaint Status</th>
                  <th className="text-left font-normal px-4 py-2.5">Notes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row: any) => {
                  const attn = rowAttention(row)
                  return (
                    <tr
                      key={row.interactionId}
                      onClick={() => setDetail(row)}
                      className={`border-b border-line-soft last:border-0 cursor-pointer hover:bg-panel-2 transition-colors ${attn === 'danger' ? 'border-l-2 border-l-danger bg-danger/[0.03]' : attn === 'amber' ? 'border-l-2 border-l-amber bg-amber/[0.03]' : 'border-l-2 border-l-transparent'}`}
                    >
                      <td className="px-4 py-3 font-mono text-fg-faint whitespace-nowrap">{fmtTime(row.createdAt)}</td>
                      <td className="px-4 py-3 text-fg">{clientName(row.clientId)}</td>
                      <td className="px-4 py-3 text-fg">{agentName(row.agentId)}</td>
                      <td className="px-4 py-3"><Badge tone={iTone(row.type)}>{row.type}</Badge></td>
                      <td className="px-4 py-3 whitespace-nowrap"><Badge tone={oTone(row.outcome)}>{row.outcome}</Badge></td>
                      <td className="px-4 py-3">
                        {row.complaintStatus
                          ? <Badge tone={csTone(row.complaintStatus)}>{row.complaintStatus}</Badge>
                          : <span className="font-mono text-fg-faint">—</span>}
                      </td>
                      <td className="px-4 py-3 text-fg-dim max-w-xs">
                        <span className="line-clamp-1" title={row.notes}>{row.notes}</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {list && list.totalItems > 0 && (
          <div className="flex items-center justify-between border-t border-line-soft px-4 py-2">
            <span className="font-mono text-[10px] text-fg-faint">{list.totalItems} interaction{list.totalItems === 1 ? '' : 's'} · Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </Panel>

      {detail && (
        <Modal title={`Interaction · ${detail.interactionId}`} onClose={() => setDetail(null)} centered wide>
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
              <KeyVal k="Interaction ID" v={detail.interactionId} />
              <KeyVal k="Date / Time" v={fmtTime(detail.createdAt)} />
              <KeyVal k="Client" v={`${clientName(detail.clientId)} · ${detail.clientId}`} />
              <KeyVal k="Agent" v={`${agentName(detail.agentId)} · ${detail.agentId}`} />
              <KeyVal k="Type" v={<Badge tone={iTone(detail.type)}>{detail.type}</Badge>} />
              <KeyVal k="Channel" v={detail.channel} mono={false} />
              <KeyVal k="Outcome" v={<Badge tone={oTone(detail.outcome)}>{detail.outcome}</Badge>} />
              {detail.complaintStatus && (
                <KeyVal k="Complaint Status" v={<Badge tone={csTone(detail.complaintStatus)}>{detail.complaintStatus}</Badge>} />
              )}
              <div className="sm:col-span-2">
                <KeyVal k="Notes" v={detail.notes} mono={false} />
              </div>
            </div>
            <div className="flex justify-end">
              <Button onClick={() => setDetail(null)}>Close</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
