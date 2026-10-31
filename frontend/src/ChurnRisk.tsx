/* ================================================================== *
 * FEATURE 4 — CHURN RISK, everywhere outside the Churn Risk page (RiskPage.tsx)
 *   useClientRisk / ClientRiskSummary / ClientRiskCard   the client profile (IDT-78)
 *   RiskReasoning           reasons, AI reasoning and suggested actions for a High score (IDT-78)
 *   useHighRiskWatchlist / useRiskLevels / RiskBadge      Dashboard and Clients list (IDT-79)
 *   ChurnTaskRiskDetail / ChurnTaskCompleteModal          acting on a churn follow-up task (IDT-80)
 *   useFlags / useTaskStatuses / ActionsTakenColumn / OversightSummary   oversight (IDT-81)
 * Scores and actions come from scoring-service; names from client-service and user-service; task
 * statuses from interaction-service.
 * ================================================================== */
import React, { useEffect, useRef, useState } from 'react'
import { useStore } from './store'
import { Button, Badge, DashCard, Modal, Field, Input, Select, Textarea, Checkbox } from './ui'
import * as interactionApi from './api/interactions.js'
import * as scoringApi from './api/scoring.js'
import * as clientApi from './api/clients.js'
import { listUsers } from './api/users.js'
import { needsFollowUpTask } from './interaction-rules.js'
import {
  riskTone, riskLabel, scoreText, basedOnText, formatSgt, noReasoningText, matchedFrom, matchedLabel,
  actionSummary, coverage, suggestionsFromNotes,
} from './churn-view.js'

export type RiskLevel = 'Low' | 'Med' | 'High' | 'Unscored'
export type Score = {
  clientId: string; assignedAgentId: string; riskScore: number | null; riskLevel: RiskLevel
  basedOnAccountCount: number; reasons: string[]; suggestedActions: string[]; reasoning?: string | null
  reasoningGeneratedAt?: string | null; taskId?: string | null; modelVersion: string; calculatedAt: string
}
export type RiskAction = {
  actionId: string; clientId: string; taskId: string; interactionId: string; agentId: string
  interactionType: string; channel: string; outcome: string; notes: string | null
  suggestedActions: string[]; matchedActions: string[]; otherAction: boolean; matched: 'Yes' | 'Partly' | 'No' | null; createdAt: string
}
export type Flag = {
  clientId: string; assignedAgentId: string; riskScore: number; flaggedAt: string; taskId: string | null
  suggestedActions: string[]; actionCount: number; actionsTaken: RiskAction[]
}
export type Flagged = { items: Flag[]; summary: { flagged: number; withTask: number; actioned: number; awaitingAction: number } }

const TEXT: Record<string, string> = { signal: 'text-signal', amber: 'text-amber', danger: 'text-danger', neutral: 'text-fg-dim', fg: 'text-fg', cyan: 'text-cyan', violet: 'text-violet' }
const PAGE = 100

function useActor() {
  const { currentUser } = useStore()
  const admin = currentUser?.role === 'admin' || currentUser?.role === 'root_admin'
  return { id: currentUser?.id ?? '', admin }
}

/* ---------------- Client profile (IDT-78) ---------------- */

export type ClientRiskState = { phase: 'loading' } | { phase: 'ready'; score: Score } | { phase: 'none' } | { phase: 'error' }

/** One client's current score. 'none' = never scored (scoring-service answers 404). */
export function useClientRisk(clientId: string) {
  const [state, setState] = useState<ClientRiskState>({ phase: 'loading' })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState({ phase: 'loading' })
    scoringApi.getClientScore(clientId, { signal: controller.signal })
      .then((score: Score) => { if (!controller.signal.aborted) setState({ phase: 'ready', score }) })
      .catch((e: any) => { if (!controller.signal.aborted) setState(e?.status === 404 ? { phase: 'none' } : { phase: 'error' }) })
    return () => controller.abort()
  }, [clientId, revision])
  return { state, reload: () => setRevision((n) => n + 1) }
}

/** The "Churn Risk · High (86) · View details →" line in the profile header. */
export function ClientRiskSummary({ state, onViewDetails }: { state: ClientRiskState; onViewDetails?: () => void }) {
  if (state.phase !== 'ready') {
    const text = state.phase === 'loading' ? 'Loading…' : state.phase === 'none' ? 'Not scored yet' : 'Unavailable'
    return <span className="mt-2 font-mono text-[11px] uppercase tracking-[0.12em] text-fg-faint">Churn Risk · {text}</span>
  }
  const { score } = state
  return (
    <span className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em]">
      <span className="text-fg-faint">Churn Risk ·</span>
      <span className={TEXT[riskTone(score.riskLevel)]}>{riskLabel(score.riskLevel)}{score.riskScore !== null ? ` (${scoreText(score.riskScore)})` : ''}</span>
      {onViewDetails && <button type="button" onClick={onViewDetails} className="text-fg-dim hover:text-fg cursor-pointer normal-case tracking-normal">View details →</button>}
    </span>
  )
}

/** Churn Risk card on the client profile: score, level, accounts it is based on, and why when High. */
export function ClientRiskCard({ state, onRetry }: { state: ClientRiskState; onRetry: () => void }) {
  return (
    <DashCard title="Churn Risk" tone={state.phase === 'ready' ? riskTone(state.score.riskLevel) as any : 'neutral'}>
      {state.phase === 'loading' && <div className="font-mono text-[11px] text-fg-faint">Loading…</div>}
      {state.phase === 'none' && <div className="font-mono text-[11px] text-fg-faint">Not scored yet. Scores are calculated nightly, or when an Admin recalculates on the Churn Risk page.</div>}
      {state.phase === 'error' && (
        <div className="space-y-2">
          <div className="font-mono text-[11px] text-danger">Churn risk could not be loaded.</div>
          <button type="button" onClick={onRetry} className="font-mono text-[10px] text-fg-dim hover:text-fg uppercase tracking-[0.12em] cursor-pointer">Retry →</button>
        </div>
      )}
      {state.phase === 'ready' && <ScoreDetail score={state.score} />}
    </DashCard>
  )
}

function ScoreDetail({ score }: { score: Score }) {
  const tone = riskTone(score.riskLevel)
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className={`text-3xl font-mono font-bold leading-none tnum ${TEXT[tone]}`}>{scoreText(score.riskScore)}</span>
          <Badge tone={tone} dot>{score.riskLevel === 'Unscored' ? 'Unscored' : `${riskLabel(score.riskLevel)} Risk`}</Badge>
        </div>
        <span className="font-mono text-[10px] text-fg-faint text-right">{basedOnText(score.basedOnAccountCount)}</span>
      </div>
      {score.riskLevel === 'High' ? <RiskReasoning score={score} compact /> : <p className="font-mono text-[11px] text-fg-faint">{noReasoningText(score)}</p>}
      <div className="font-mono text-[10px] text-fg-faint">Calculated {formatSgt(score.calculatedAt)} · {score.modelVersion}</div>
    </div>
  )
}

/**
 * Why a High client was flagged: the model's top factors ("reasons"), the AI-written explanation
 * (Bedrock; reused for up to a week) and the suggested actions.
 */
export function RiskReasoning({ score, compact = false }: { score: Score; compact?: boolean }) {
  const size = compact ? 'text-[12px]' : 'text-[13px]'
  return (
    <div className="space-y-3">
      <div>
        <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-1">Why · from the model's signals</div>
        {score.reasons.length
          ? <ul className="space-y-1">{score.reasons.map((x, i) => <li key={i} className={`${size} text-fg flex gap-2`}><span className="text-danger">▸</span>{x}</li>)}</ul>
          : <p className="font-mono text-[11px] text-fg-faint">No reasons saved.</p>}
      </div>
      <div>
        <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-1">AI reasoning{score.reasoningGeneratedAt ? ` · written ${formatSgt(score.reasoningGeneratedAt, { time: false })}` : ''}</div>
        <p className={`${size} leading-relaxed ${score.reasoning ? 'text-fg' : 'text-fg-faint'}`}>{score.reasoning || 'AI reasoning is not available for this score.'}</p>
      </div>
      <div>
        <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-1">Suggested actions · advisory</div>
        {score.suggestedActions.length
          ? <ul className="space-y-1">{score.suggestedActions.map((x, i) => <li key={i} className={`${size} text-signal flex gap-2`}><span>▸</span>{x}</li>)}</ul>
          : <p className="font-mono text-[11px] text-fg-faint">No suggested actions saved.</p>}
      </div>
    </div>
  )
}

/* ---------------- Dashboard and Clients list (IDT-79) ---------------- */

/** clientId -> name for the clients the caller can see (Agents: their own; Admins: everyone). */
/**
 * clientId -> name for the caller's Active clients (Agents: their own; Admins: everyone). Like the
 * Churn Risk page, only Active clients count: a deactivated client keeps its last score until the
 * next nightly run.
 */
async function loadActiveClientNames(admin: boolean, signal: AbortSignal) {
  const found = new Map<string, string>()
  for (let page = 1; page <= 20; page += 1) {
    const options = { page, pageSize: PAGE, signal }
    const result: any = admin ? await (clientApi.listAdminClients as any)({ ...options, status: 'Active' }) : await (clientApi.listClients as any)(options)
    for (const c of result.items ?? []) if (c.status === 'Active') found.set(c.clientId, c.fullName)
    if (page * PAGE >= result.totalItems || !(result.items ?? []).length) break
  }
  return found
}

/** The Dashboard's High-Risk Watchlist: the `limit` highest-risk High clients, and how many are High. */
export function useHighRiskWatchlist(limit = 5) {
  const actor = useActor()
  const [data, setData] = useState<{ items: (Score & { clientName: string })[]; total: number } | null>(null)
  useEffect(() => {
    if (!actor.id) return
    const controller = new AbortController()
    const signal = controller.signal
    ;(async () => {
      const names = await loadActiveClientNames(actor.admin, signal)
      const high: Score[] = []
      for (let page = 1; page <= 20; page += 1) {
        const result: any = await scoringApi.listAtLevel(actor.admin ? null : actor.id, 'High', { page, pageSize: PAGE, signal })
        high.push(...result.items)
        if (page * PAGE >= result.totalItems || !result.items.length) break
      }
      // scoring-service returns them highest first
      const active = high.filter((s) => names.has(s.clientId))
      if (!signal.aborted) setData({ items: active.slice(0, limit).map((s) => ({ ...s, clientName: names.get(s.clientId)! })), total: active.length })
    })().catch(() => { if (!signal.aborted) setData({ items: [], total: 0 }) })
    return () => controller.abort()
  }, [actor.id, actor.admin, limit])
  return { items: data?.items ?? [], total: data?.total ?? 0, loading: data === null }
}

/** clientId -> current score for every client the caller can see (the Clients list's Churn Risk column). */
export function useRiskLevels() {
  const actor = useActor()
  const [scores, setScores] = useState<Map<string, Score> | null>(null)
  useEffect(() => {
    if (!actor.id) return
    const controller = new AbortController()
    ;(async () => {
      const found = new Map<string, Score>()
      for (let page = 1; page <= 20; page += 1) {
        const options = { page, pageSize: PAGE, signal: controller.signal }
        const result: any = actor.admin ? await scoringApi.listAdminScores(options) : await scoringApi.listAgentScores(actor.id, options)
        for (const s of result.items) found.set(s.clientId, s)
        if (page * PAGE >= result.totalItems) break
      }
      if (!controller.signal.aborted) setScores(found)
    })().catch(() => { if (!controller.signal.aborted) setScores(new Map()) })
    return () => controller.abort()
  }, [actor.id, actor.admin])
  return scores
}

/** A compact level badge with the score, for tables. */
export function RiskBadge({ score }: { score?: Score | null }) {
  if (!score) return <span className="font-mono text-[11px] text-fg-faint" title="Not scored yet">—</span>
  return <Badge tone={riskTone(score.riskLevel)} dot>{score.riskLevel === 'Unscored' ? 'Unscored' : `${riskLabel(score.riskLevel)} · ${scoreText(score.riskScore)}`}</Badge>
}

/* ---------------- Acting on a churn follow-up task (IDT-80) ---------------- */

type ChurnTask = { taskId: string; clientId: string; notes?: string | null }

/** The churn score behind a churn task, in its Task Details. */
export function ChurnTaskRiskDetail({ clientId, onViewChurnRisk }: { clientId: string; onViewChurnRisk?: () => void }) {
  const { state } = useClientRisk(clientId)
  return (
    <section className="border border-line-soft">
      <h4 className="flex items-center justify-between border-b border-line-soft bg-panel-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">
        Churn Risk Detail
        {onViewChurnRisk && <Button size="sm" variant="ghost" onClick={onViewChurnRisk}>View Churn Risk →</Button>}
      </h4>
      <div className="px-4 py-3">
        {state.phase === 'loading' && <div className="font-mono text-[11px] text-fg-faint">Loading…</div>}
        {state.phase === 'error' && <div className="font-mono text-[11px] text-danger">Churn risk could not be loaded.</div>}
        {state.phase === 'none' && <div className="font-mono text-[11px] text-fg-faint">Not scored yet.</div>}
        {state.phase === 'ready' && <ScoreDetail score={state.score} />}
      </div>
    </section>
  )
}

// No Goal Discussion: interaction-service needs a goalId for it, and this form has no goal picker.
const INTERACTION_TYPES = ['General Enquiry', 'Account Servicing', 'Financial Planning/Product Review', 'Complaint'] as const
const CHANNELS = ['Phone', 'Email', 'In-Person', 'Video Call'] as const
const OUTCOMES = ['Resolved', 'Follow-up Required', 'Escalated'] as const

/**
 * Completing a churn follow-up task. It has no parent interaction, so the Agent logs the interaction
 * they actually had (required) and can tick which suggested actions they took. Three calls, each safe
 * to retry with the same Idempotency-Key; a failed step is retried without repeating earlier ones:
 *   1. interaction-service: log the interaction
 *   2. interaction-service: mark the task Done
 *   3. scoring-service:     record the action (shown as Actions Taken)
 */
export function ChurnTaskCompleteModal({ task, clientName: name, onClose, onDone }: { task: ChurnTask; clientName: string; onClose: () => void; onDone: (message: string) => void }) {
  const { state } = useClientRisk(task.clientId)
  const score = state.phase === 'ready' ? state.score : null
  // The task's own suggestions (in its notes); else the current score's, if this is its task.
  const fromNotes = suggestionsFromNotes(task.notes)
  const suggestions = fromNotes.length ? fromNotes : score && score.taskId === task.taskId ? score.suggestedActions : []
  const [form, setForm] = useState({ type: 'General Enquiry' as (typeof INTERACTION_TYPES)[number], channel: 'Phone' as (typeof CHANNELS)[number], outcome: 'Resolved' as (typeof OUTCOMES)[number], notes: '', followUpPriority: 'Med', followUpDueDate: '' })
  const [ticked, setTicked] = useState<string[]>([])
  const [other, setOther] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const progress = useRef<{ interactionId: string | null; taskDone: boolean }>({ interactionId: null, taskDone: false })
  const keys = useRef({ interaction: crypto.randomUUID(), action: crypto.randomUUID() })
  const willTask = needsFollowUpTask({ type: form.type, outcome: form.outcome })
  const missingDueDate = willTask && !form.followUpDueDate
  const matched = matchedFrom(suggestions, ticked, other)
  const logged = !!progress.current.interactionId
  const toggle = (action: string) => setTicked((current) => (current.includes(action) ? current.filter((a) => a !== action) : [...current, action]))

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const notes = form.notes.trim()
    if (!notes || busy || missingDueDate) return
    setBusy(true)
    setError('')
    try {
      if (!progress.current.interactionId) {
        const followUp = willTask ? { followUpDueDate: form.followUpDueDate, followUpPriority: form.followUpPriority } : {}
        const created: any = await interactionApi.createClientInteraction(task.clientId, { type: form.type, channel: form.channel, outcome: form.outcome, notes, ...followUp }, { key: keys.current.interaction })
        progress.current.interactionId = created?.interaction?.interactionId ?? created?.interactionId ?? null
        if (!progress.current.interactionId) throw new Error('The interaction was logged but no ID came back. Check the client before retrying.')
      }
      if (!progress.current.taskDone) {
        await interactionApi.updateClientTaskStatus(task.taskId, { status: 'Done' })
        progress.current.taskDone = true
      }
      await scoringApi.recordAction({
        clientId: task.clientId, taskId: task.taskId, interactionId: progress.current.interactionId,
        interactionType: form.type, channel: form.channel, outcome: form.outcome, notes,
        matchedActions: ticked, otherAction: other,
      }, keys.current.action)
      onDone(`Task completed. Interaction logged${matched ? ` · ${matchedLabel(matched).toLowerCase()}` : ''}.${willTask ? ' A follow-up task was created for you.' : ''}`)
    } catch (e: any) {
      const step = !progress.current.interactionId ? 'logging the interaction' : !progress.current.taskDone ? 'completing the task' : 'recording the action taken'
      setError(`${e?.message || 'Something went wrong'} (while ${step}). Retry continues from there.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`Complete Churn Task · ${task.taskId}`} onClose={() => !busy && onClose()} wide centered viewport>
      <form className="space-y-4" onSubmit={submit}>
        <div className="border border-line bg-panel-2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="violet">System</Badge>
            <span className="text-[13px] text-fg">{name}</span>
            {score && <Badge tone={riskTone(score.riskLevel)} dot>{riskLabel(score.riskLevel)} · {scoreText(score.riskScore)}</Badge>}
          </div>
        </div>

        {score && score.riskLevel === 'High' && (
          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-1.5">Why this client was flagged</div>
            <ul className="space-y-1">{score.reasons.map((x, i) => <li key={i} className="text-[13px] text-fg flex gap-2"><span className="text-danger">▸</span>{x}</li>)}</ul>
            {score.reasoning && <p className="mt-2 text-[12px] leading-relaxed text-fg-dim">{score.reasoning}</p>}
          </div>
        )}

        <fieldset className="border border-line-soft px-4 py-3 space-y-2">
          <legend className="px-1 font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Which suggested actions did you take? · optional</legend>
          {suggestions.length === 0 && <p className="font-mono text-[11px] text-fg-faint">{state.phase === 'loading' ? 'Loading suggestions…' : 'No suggested actions for this task.'}</p>}
          {suggestions.map((action) => (
            <label key={action} className="flex items-start gap-2 text-[13px] text-fg cursor-pointer">
              <Checkbox checked={ticked.includes(action)} disabled={busy} onChange={() => toggle(action)} className="mt-0.5" />
              <span>{action}</span>
            </label>
          ))}
          <label className="flex items-start gap-2 text-[13px] text-fg-dim cursor-pointer">
            <Checkbox checked={other} disabled={busy} onChange={() => setOther((v) => !v)} className="mt-0.5" />
            <span>Something else (describe it in the notes)</span>
          </label>
          {matched && <div className="font-mono text-[10px] text-fg-faint">Recorded as: {matchedLabel(matched)}</div>}
        </fieldset>

        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Log the interaction · required</div>
          <div className="grid grid-cols-3 gap-4">
            <Field label="Type"><Select value={form.type} disabled={busy || logged} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as any }))}>{INTERACTION_TYPES.map((t) => <option key={t}>{t}</option>)}</Select></Field>
            <Field label="Channel"><Select value={form.channel} disabled={busy || logged} onChange={(e) => setForm((f) => ({ ...f, channel: e.target.value as any }))}>{CHANNELS.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            <Field label="Outcome"><Select value={form.outcome} disabled={busy || logged} onChange={(e) => setForm((f) => ({ ...f, outcome: e.target.value as any }))}>{OUTCOMES.map((o) => <option key={o}>{o}</option>)}</Select></Field>
          </div>
          <div className="mt-3"><Field label="What did you do?"><Textarea rows={3} value={form.notes} disabled={busy || logged} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} required placeholder="e.g. Called the client about the drop in deposits; they are moving their salary account…" /></Field></div>
          {willTask && <div className="mt-3 grid grid-cols-2 gap-4">
            {form.type !== 'Complaint' && <Field label="Follow-up task priority"><Select value={form.followUpPriority} disabled={busy || logged} onChange={(e) => setForm((f) => ({ ...f, followUpPriority: e.target.value }))}><option value="High">High</option><option value="Med">Medium</option><option value="Low">Low</option></Select></Field>}
            <Field label="Follow-up task due date"><Input type="date" value={form.followUpDueDate} disabled={busy || logged} onChange={(e) => setForm((f) => ({ ...f, followUpDueDate: e.target.value }))} required /></Field>
          </div>}
          {willTask && <div className="mt-3 font-mono text-[11px] text-amber border border-amber/40 bg-amber-dim/40 px-3 py-2">⚡ A follow-up Task will be auto-created and assigned to you.</div>}
        </div>

        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy || !form.notes.trim() || missingDueDate}>{busy ? 'Saving…' : error ? 'Retry' : 'Log & Complete'}</Button>
        </div>
      </form>
    </Modal>
  )
}

/* ---------------- Oversight (IDT-81) ---------------- */

/** userId -> name for Agents. Admins only: user-service does not let Agents list users. */
export function useAgentNames(enabled: boolean) {
  const [names, setNames] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    listUsers('role=Agent&pageSize=100')
      .then((result: any) => { if (!cancelled) setNames(new Map((result.items ?? []).map((u: any) => [u.userId, `${u.firstName} ${u.lastName}`.trim()]))) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [enabled])
  return names
}

/** The flagged clients (High now) with their task and Actions Taken; refetched when `revision` changes. */
export function useFlags(revision: unknown, api: typeof scoringApi = scoringApi) {
  const actor = useActor()
  const [flags, setFlags] = useState<Flagged | null>(null)
  useEffect(() => {
    if (!actor.id) return
    const controller = new AbortController()
    ;(async () => {
      const items: Flag[] = []
      let summary: Flagged['summary'] = { flagged: 0, withTask: 0, actioned: 0, awaitingAction: 0 }
      for (let page = 1; page <= 20; page += 1) {
        const result: any = await (api.listFlagged ?? scoringApi.listFlagged)({ page, pageSize: PAGE, signal: controller.signal })
        items.push(...result.items)
        summary = result.summary
        if (page * PAGE >= result.totalItems) break
      }
      if (!controller.signal.aborted) setFlags({ items, summary })
    })().catch(() => { if (!controller.signal.aborted) setFlags(null) })
    return () => controller.abort()
  }, [actor.id, revision, api])
  return flags
}

/**
 * taskId -> status for the given Agents' tasks. Tasks belong to interaction-service, so the status is
 * read there (GET /api/agents/{agentId}/tasks: an Agent's own, or any Agent's for an Admin).
 */
export function useTaskStatuses(agentIds: string[], revision: unknown) {
  const [statuses, setStatuses] = useState<Map<string, string>>(new Map())
  const key = [...new Set(agentIds)].sort().join(',')
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    ;(async () => {
      const found = new Map<string, string>()
      for (const agentId of key.split(',')) {
        for (let page = 1; page <= 10; page += 1) {
          const result: any = await (interactionApi.listAgentTasks as any)(agentId, { page, pageSize: PAGE, signal: controller.signal })
          for (const t of result.items ?? []) found.set(t.taskId, t.status)
          if ((result.items ?? []).length < PAGE) break
        }
      }
      if (!controller.signal.aborted) setStatuses(found)
    })().catch(() => {})
    return () => controller.abort()
  }, [key, revision])
  return statuses
}

/** The Actions Taken column: what Agents logged for this flag, newest first, with when. */
export function ActionsTakenColumn({ flag }: { flag?: Flag }) {
  const actions = flag?.actionsTaken ?? []
  return (
    <div className="border border-line-soft bg-panel-2 p-4">
      <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Actions Taken</div>
      {!flag ? <p className="text-[12px] text-fg-dim">—</p>
        : actions.length === 0 ? <p className="font-mono text-[11px] text-fg-faint">No action logged yet · flagged {formatSgt(flag.flaggedAt, { time: false })}.</p>
        : (
          <ul className="space-y-2.5">
            {actions.map((a) => (
              <li key={a.actionId} className="text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] text-fg-faint">{formatSgt(a.createdAt)}</span>
                  {a.matched && <Badge tone={a.matched === 'Yes' ? 'signal' : a.matched === 'Partly' ? 'amber' : 'neutral'}>{matchedLabel(a.matched)}</Badge>}
                </div>
                <div className="mt-0.5 text-fg">{actionSummary(a)}</div>
                {a.notes && <div className="mt-0.5 text-[12px] text-fg-dim break-words">{a.notes}</div>}
                {a.matchedActions.length > 0 && <div className="mt-0.5 font-mono text-[10px] text-signal">✓ {a.matchedActions.join(' · ')}</div>}
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}

/**
 * Admin coverage strip: High-risk clients across Agents (or the chosen one), how many have a
 * follow-up task and in what state, and how many have no action logged yet.
 */
export function OversightSummary({ flags, statuses, agentId, clientIds }: { flags: Flagged | null; statuses: Map<string, string>; agentId: string; clientIds: Set<string> }) {
  if (!flags) return null
  // Only the page's Active clients, so the counts match its level chips (a deactivated client keeps its
  // last score until the next nightly run).
  const items = flags.items.filter((f) => clientIds.has(f.clientId) && (agentId === 'all' || f.assignedAgentId === agentId))
  const summary = {
    flagged: items.length,
    withTask: items.filter((f) => f.taskId).length,
    actioned: items.filter((f) => f.actionCount > 0).length,
    awaitingAction: items.filter((f) => f.actionCount === 0).length,
  }
  const c = coverage({ items, summary }, statuses)
  const stats: [string, number, string][] = [
    ['Flagged High', c.flagged, 'danger'],
    ['Task open', c.open, 'amber'],
    ['In progress', c.inProgress, 'cyan'],
    ['Task done', c.done, 'signal'],
    ['No task yet', c.noTask, 'neutral'],
    ['No action logged', c.awaitingAction, c.awaitingAction ? 'danger' : 'neutral'],
  ]
  return (
    <div className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-3 lg:grid-cols-6" aria-label="Flagged client coverage">
      {stats.map(([label, value, tone]) => (
        <div key={label} className="bg-panel px-4 py-3">
          <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{label}</div>
          <div className={`mt-1 font-mono text-xl font-semibold tnum ${TEXT[tone]}`}>{value}</div>
        </div>
      ))}
    </div>
  )
}
