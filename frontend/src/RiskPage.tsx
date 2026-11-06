import { useEffect, useRef, useState } from 'react'
import { useStore, fmtDate, type RiskLevel } from './store'
import { Panel, Button, Select, Badge, Empty } from './ui'
import { canRecalculate, createRiskController, type RiskSnapshot } from './risk-controller.js'
import * as scoringApi from './api/scoring.js'
import * as clientsApi from './api/clients.js'
import { useAgentNames, useFlags, useTaskStatuses, ActionsTakenColumn, OversightSummary } from './ChurnRisk'
import { agentName, formatSgt, taskState, riskLabel, UNSCORED_HINT, PENDING_LABEL, PENDING_HINT } from './churn-view.js'

type Props = {
  onViewClient?: (clientId: string) => void
  initialAgentId?: string | null
  onInitialAgentConsumed?: () => void
  focusClientId?: string | null
  onFocusConsumed?: () => void
}
type Actor = { id: string; role: string }
const LEVELS = ['High', 'Med', 'Low', 'Unscored'] as const
const tone = (level: RiskLevel) => level === 'High' ? 'danger' : level === 'Med' ? 'amber' : level === 'Low' ? 'signal' : 'neutral'
const label = (level: RiskLevel): string => riskLabel(level)

export function RiskPage(props: Props) {
  const { currentUser } = useStore()
  if (!currentUser) return <Empty label="Sign in to view risk scores." />
  return <RiskDirectory key={`${currentUser.id}:${currentUser.role}`} actor={currentUser} {...props} />
}

// Injectable APIs keep screen checks independent of live clients and scoring jobs.
export function RiskDirectory({ actor, api = scoringApi, clientApi = clientsApi, onViewClient,
  initialAgentId, onInitialAgentConsumed, focusClientId, onFocusConsumed }: Props & {
    actor: Actor; api?: typeof scoringApi; clientApi?: typeof clientsApi
  }) {
  const [data, setData] = useState<RiskSnapshot | null>(null)
  const controller = useRef<ReturnType<typeof createRiskController> | null>(null)
  const [filter, setFilter] = useState<'all' | RiskLevel | 'pending'>('all')
  const [agentFilter, setAgentFilter] = useState(initialAgentId ?? 'all')
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState(focusClientId)
  const admin = canRecalculate(actor)
  // Names for the Agent filter and cards (user-service lets Admins list Agents).
  const agentNames = useAgentNames(admin)
  // IDT-81: High clients' flags (task, Actions Taken) and their tasks' status, reloaded with the scores.
  const flags = useFlags(data?.scores, api)
  const flagOf = new Map((flags?.items ?? []).map(flag => [flag.clientId, flag]))
  const taskStatuses = useTaskStatuses((flags?.items ?? []).filter(flag => flag.taskId).map(flag => flag.assignedAgentId), flags)

  useEffect(() => {
    const resource = createRiskController({ actor, api, clientApi, onChange: setData })
    controller.current = resource
    setData(resource.getSnapshot())
    void resource.refresh()
    return () => { controller.current = null; resource.dispose() }
  }, [actor.id, actor.role, api, clientApi])

  // Consume navigation targets once; wait for data before scrolling to a real UUID card.
  const initialNavigation = useRef({ initialAgentId, onInitialAgentConsumed, focusClientId, onFocusConsumed })
  useEffect(() => {
    const initial = initialNavigation.current
    if (initial.initialAgentId) initial.onInitialAgentConsumed?.()
    if (initial.focusClientId) initial.onFocusConsumed?.()
  }, [])
  useEffect(() => {
    if (!data?.ready || !highlightId) return
    const frame = requestAnimationFrame(() => document.getElementById(`risk-card-${highlightId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    const timer = setTimeout(() => setHighlightId(null), 2500)
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [data?.ready, highlightId])

  const scores = new Map(data?.scores.map(score => [score.clientId, score]))
  const clients = data?.clients ?? []
  const selected = clients.filter(client => agentFilter === 'all' || client.assignedAgentId === agentFilter)
  const rows = selected.filter(client => filter === 'all' || (filter === 'pending'
    ? !scores.has(client.clientId) : scores.get(client.clientId)?.riskLevel === filter))
    .sort((a, b) => (scores.get(b.clientId)?.riskScore ?? -1) - (scores.get(a.clientId)?.riskScore ?? -1))
  const agentIds = [...new Set(clients.map(client => client.assignedAgentId))].sort()
  const loading = !data || data.loading
  const busy = loading || !data?.ready || data.submitting || data.refreshing || !!data.watch

  return <div className="enter space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="font-mono text-[13px] uppercase tracking-[0.16em] text-fg-dim">Churn Risk</h1>
      <div className="flex gap-2">
        <Button size="sm" disabled={loading || data?.refreshing || data?.submitting} onClick={() => { void controller.current?.refresh() }}>
          {data?.refreshing && !loading ? 'Refreshing…' : 'Refresh scores'}
        </Button>
        {admin && <Button size="sm" disabled={busy} onClick={() => { setOpenMenu(null); void controller.current?.queue() }}>
          {data?.submitting ? 'Submitting…' : '↻ Recalculate Churn Risk'}
        </Button>}
      </div>
    </div>
    {admin && <p className="text-[12px] text-fg-dim">Recalculate Churn Risk queues all active clients, regardless of the filters below.</p>}
    {data?.notice && <div role="status" aria-live="polite" className="border border-signal/40 bg-signal-dim/40 px-4 py-3 text-[13px] text-fg">
      {data.notice}
      {data.watch && <p className="mt-1 text-[12px] text-fg-dim">Automatic checks pause in hidden tabs and stop after two minutes. Leaving this page stops checking; return or refresh to load saved results.</p>}
    </div>}
    {data?.error && <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-4 py-3 text-[13px] text-danger">{data.error}</div>}
    {loading && <p role="status" className="p-4 text-fg-dim">Loading clients and risk scores…</p>}

    {data?.ready && <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(['all', ...LEVELS, 'pending'] as const).map(value => {
            const count = value === 'all' ? selected.length : selected.filter(client => value === 'pending'
              ? !scores.has(client.clientId) : scores.get(client.clientId)?.riskLevel === value).length
            return <span key={value} title={value === 'pending' ? PENDING_HINT : value === 'Unscored' ? UNSCORED_HINT : undefined}><Button size="sm" aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {filter === value && '● '}{value === 'all' ? 'All' : value === 'pending' ? PENDING_LABEL : label(value)} · {count}
            </Button></span>
          })}
        </div>
        {admin && <div className="flex items-center gap-2">
          <label htmlFor="risk-agent" className="font-mono text-[10px] uppercase text-fg-faint">Agent</label>
          <Select id="risk-agent" value={agentFilter} onChange={event => setAgentFilter(event.target.value)} className="max-w-72">
            <option value="all">All Agents</option>
            {agentFilter !== 'all' && !agentIds.includes(agentFilter) && <option value={agentFilter}>{agentName(agentNames, agentFilter)}</option>}
            {agentIds.map(id => <option key={id} value={id}>{agentName(agentNames, id)}</option>)}
          </Select>
        </div>}
      </div>

      {admin && <OversightSummary flags={flags} statuses={taskStatuses} agentId={agentFilter} clientIds={new Set(clients.map(client => client.clientId))} />}

      {!rows.length && <Panel title="Risk Scores"><Empty label="No active clients match these filters." /></Panel>}
      <div className="grid gap-4">{rows.map(client => {
        const score = scores.get(client.clientId)
        const high = score?.riskLevel === 'High'
        const waiting = data.watch && (data.watch.clientId === null || data.watch.clientId === client.clientId)
        const flag = high ? flagOf.get(client.clientId) : undefined
        const task = high && flags ? taskState(flag?.taskId ?? null, flag?.taskId ? taskStatuses.get(flag.taskId) : undefined) : null
        return <div key={client.clientId} id={`risk-card-${client.clientId}`} className={highlightId === client.clientId ? 'ring-1 ring-signal' : ''}>
          <Panel title={client.fullName} right={<div className="flex items-center gap-2">
            {task && <Badge tone={task.tone as any} dot>{task.label}</Badge>}
            {admin && <div className="relative">
              <Button size="sm" variant="ghost" aria-label={`Actions for ${client.fullName}`} aria-expanded={openMenu === client.clientId}
                onClick={() => setOpenMenu(id => id === client.clientId ? null : client.clientId)}>⋯</Button>
              {openMenu === client.clientId && <div className="absolute right-0 top-8 z-10 w-44 border border-line bg-panel p-1 shadow-2xl">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
                  setOpenMenu(null); void controller.current?.queue(client.clientId)
                }}>Recalculate Risk</Button>
              </div>}
            </div>}
          </div>}>
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-b border-line-soft px-4 py-2 font-mono text-[10px] text-fg-dim">
              <span className="break-all">Client: {client.clientId}</span>
              {admin && <span className="break-all">Assigned agent: {agentName(agentNames, client.assignedAgentId)}</span>}
            </div>
            {waiting && <p className="border-b border-line-soft px-4 py-2 text-[12px] text-fg-dim">Checking for saved score updates…</p>}
            <div className={`grid gap-3 p-4 ${flags ? 'lg:grid-cols-[180px_1fr_1fr_1fr]' : 'lg:grid-cols-[180px_1fr_1fr]'}`}>
              <div className="border border-line-soft bg-panel-2 p-4 text-center">
                <div className="font-mono text-[10px] uppercase text-fg-faint">Risk Score</div>
                <div className={`mt-2 text-4xl font-mono font-bold ${score?.riskLevel === 'High' ? 'text-danger' : score?.riskLevel === 'Med' ? 'text-amber' : score?.riskLevel === 'Low' ? 'text-signal' : 'text-fg-dim'}`}>{score?.riskScore == null ? '—' : (score.riskScore * 100).toFixed(0)}</div>
                <div className="mt-2"><Badge tone={score ? tone(score.riskLevel) : 'neutral'} dot
                  title={!score ? PENDING_HINT : score.riskLevel === 'Unscored' ? UNSCORED_HINT : undefined}>
                  {score ? score.riskLevel === 'Unscored' ? label(score.riskLevel) : `${label(score.riskLevel)} Risk` : PENDING_LABEL}
                </Badge></div>
                <div className="mt-3 h-1 bg-line-soft"><div className={`h-full ${score?.riskLevel === 'High' ? 'bg-danger' : score?.riskLevel === 'Med' ? 'bg-amber' : 'bg-signal'}`} style={{ width: `${(score?.riskScore ?? 0) * 100}%` }} /></div>
                <div className="mt-2 text-[10px] text-fg-faint">{score
                  ? score.riskLevel === 'Unscored' ? 'Nothing to score yet'
                    : `Based on ${score.basedOnAccountCount} active account${score.basedOnAccountCount === 1 ? '' : 's'}`
                  : 'No saved calculation available.'}</div>
              </div>
              <div className="border border-line-soft bg-panel-2 p-4">
                {/* reasons are the model's top factors; reasoning is the AI-written (Bedrock) explanation */}
                <div className="mb-2 font-mono text-[10px] uppercase text-fg-faint">Reasons · from the model's signals</div>
                {high && score.reasons.length ? <ul className="space-y-1.5">{score.reasons.map((reason, i) => <li key={i} className="text-[13px]">▸ {reason}</li>)}</ul>
                  : <p className="text-[12px] text-fg-dim">{!score ? PENDING_HINT
                    : score.riskLevel === 'Unscored' ? UNSCORED_HINT : high ? 'No saved reasons available.' : '—'}</p>}
                {high && <div className="mt-3 border-t border-line-soft pt-3">
                  <div className="mb-1 font-mono text-[10px] uppercase text-fg-faint">AI reasoning{score.reasoningGeneratedAt ? ` · written ${formatSgt(score.reasoningGeneratedAt, { time: false })}` : ''}</div>
                  <p className={`text-[13px] leading-relaxed ${score.reasoning ? 'text-fg' : 'text-fg-dim'}`}>{score.reasoning || 'AI reasoning is not available for this score.'}</p>
                </div>}
              </div>
              <div className="border border-line-soft bg-panel-2 p-4">
                <div className="mb-2 font-mono text-[10px] uppercase text-fg-faint">Suggested Actions · Advisory</div>
                {high && score.suggestedActions.length ? <ul className="space-y-1.5">{score.suggestedActions.map((action, i) => <li key={i} className="text-[13px] text-signal">▸ {action}</li>)}</ul>
                  : <p className="text-[12px] text-fg-dim">{high ? 'No saved suggested actions available.' : '—'}</p>}
              </div>
              {flags && <ActionsTakenColumn flag={flag} />}
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-line-soft px-4 py-2">
              <span className="text-[10px] text-fg-faint">Last calculated: {score ? `${fmtDate(score.calculatedAt)} ${new Date(score.calculatedAt).toLocaleTimeString()}` : '—'}</span>
              <Button size="sm" variant="ghost" onClick={() => onViewClient?.(client.clientId)}>View Client →</Button>
            </div>
          </Panel>
        </div>
      })}</div>
    </>}
  </div>
}
