import { COMPLAINT_STATUSES, nextComplaintStatus } from './interaction-rules.js'
import { Badge, Button } from './ui'

export type ComplaintChange = { interactionId: string; nextStatus: string; resume: boolean }

export function ComplaintStageFlow({ status, compact = false }: { status: string; compact?: boolean }) {
  const tone = status === 'Open' ? 'danger' : status === 'Investigating' ? 'amber' : status === 'Resolved' ? 'signal' : 'neutral'
  const activeIndex = COMPLAINT_STATUSES.indexOf(status)
  return <div aria-label={`Complaint stage: ${status}`} className={`flex flex-wrap items-center gap-1.5 font-mono ${compact ? 'text-[9px]' : 'text-[10px]'} uppercase tracking-[0.08em]`}>
    <span className="text-fg-faint">Complaint stage</span>
    {COMPLAINT_STATUSES.map((stage, index) => <span key={stage} className="flex items-center gap-1.5">
      {index > 0 && <span aria-hidden="true" className="text-fg-faint">›</span>}
      {stage === status ? <Badge tone={tone} dot>{stage}</Badge> : <span className={index < activeIndex ? 'text-fg-dim' : 'text-fg-faint'}>{stage}</span>}
    </span>)}
  </div>
}

export function ComplaintLifecycleControls({ interaction, canUpdate, busy, error, onRequest }: {
  interaction: { interactionId: string; complaintStatus: string | null }
  canUpdate: boolean
  busy: boolean
  error: string
  onRequest: (change: ComplaintChange) => void
}) {
  const status = interaction.complaintStatus ?? 'Open'
  const nextStatus = nextComplaintStatus(status)
  const nextAction = status === 'Open' ? 'Start Investigation' : status === 'Investigating' ? 'Mark as Resolved' : status === 'Resolved' ? 'Mark as Closed' : null
  return <section className="space-y-3 border border-line-soft px-4 py-3">
    <ComplaintStageFlow status={status} />
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    {canUpdate && (nextStatus || status === 'Resolved') && <div className="flex justify-end gap-2">
      {status === 'Resolved' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRequest({ interactionId: interaction.interactionId, nextStatus: 'Investigating', resume: true })}>Resume Investigation</Button>}
      {nextStatus && nextAction && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRequest({ interactionId: interaction.interactionId, nextStatus, resume: false })}>{nextAction} →</Button>}
    </div>}
  </section>
}