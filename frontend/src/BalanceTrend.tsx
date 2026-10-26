import { useEffect, useState } from 'react'
import { Button } from './ui'
import { getClientTransactionSummary } from './api/transactions.js'
import { buildBalanceTrend } from './api/balance-trend.js'
import { formatMoney } from './money.js'

// The "Balance Trend" part of the Account Details window. The balance itself comes from the account list; the daily
// deposit and withdrawal totals come from transaction-service's summary, and balance-trend.js rebuilds the past from
// them. Completed transactions only. Amounts stay strings; numbers are used only to place points on the picture.

type Account = { accountId: string; currency: string; openedAt: string; balance: string | null }
type Point = { date: string; balance: string }
type Trend = { points: Point[]; change: string }
type Summary = { daily: { date: string; deposits: string; withdrawals: string }[] }
type State = { kind: 'loading' } | { kind: 'ready'; trend: Trend } | { kind: 'empty' } | { kind: 'error'; message: string }

const W = 640, H = 200, L = 54, R = 12, T = 12, B = 26
const shortDate = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'UTC' })
// Dates are Singapore calendar days (YYYY-MM-DD), so they are formatted as the same day in UTC, never shifted.
const label = (date: string) => shortDate.format(new Date(`${date}T00:00:00Z`))

function axis(value: number, range: number) {
  if (range >= 1000) {
    if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
    return Math.round(value / 1000) === 0 ? '0' : `${Math.round(value / 1000)}k`
  }
  return range >= 10 ? Math.round(value).toLocaleString('en-SG') : value.toFixed(2)
}

function failure(error: { status?: number }) {
  if (error.status === 401) return 'Sign in again to view the balance trend.'
  if (error.status === 403) return "The balance trend is available to the client's assigned Agent."
  if (error.status === 404) return 'This client is no longer available to you.'
  return 'Unable to load the balance trend. Try again.'
}

export function BalanceTrend({ clientId, account, load = getClientTransactionSummary }: {
  clientId: string; account: Account
  load?: (clientId: string, filters: { days: number; accountId: string }, options: { signal: AbortSignal }) => Promise<Summary>
}) {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [revision, setRevision] = useState(0)
  const [hover, setHover] = useState<number | null>(null)

  useEffect(() => {
    // Without a balance there is nothing to rebuild the past from.
    if (account.balance === null) { setState({ kind: 'empty' }); return }
    const controller = new AbortController()
    setState({ kind: 'loading' }); setHover(null)
    load(clientId, { days: 30, accountId: account.accountId }, { signal: controller.signal }).then(summary => {
      if (controller.signal.aborted) return
      const trend = buildBalanceTrend({ balance: account.balance, daily: summary.daily, openedAt: account.openedAt })
      setState(trend ? { kind: 'ready', trend } : { kind: 'empty' })
    }).catch(error => {
      if (!controller.signal.aborted) setState({ kind: 'error', message: failure(error) })
    })
    return () => controller.abort()
  }, [load, clientId, account.accountId, account.balance, account.openedAt, revision])

  if (state.kind === 'loading') return <p role="status" className="font-mono text-[11px] text-fg-faint">Loading the balance trend…</p>
  if (state.kind === 'error') return <div role="alert" className="space-y-2">
    <p className="font-mono text-[11px] text-danger">{state.message}</p>
    <Button size="sm" onClick={() => setRevision(value => value + 1)}>Retry</Button>
  </div>
  if (state.kind === 'empty') return <p className="font-mono text-[11px] text-fg-faint">
    {account.balance === null ? "The balance couldn't be checked right now, so there is no trend to show." : 'No trend to show for this account yet.'}
  </p>

  const { points, change } = state.trend
  const values = points.map(point => Number(point.balance))
  let lo = Math.min(...values), hi = Math.max(...values)
  const pad = (hi - lo) * 0.15 || Math.max(Math.abs(hi) * 0.1, 1)
  // A balance that never went below zero does not get an axis that does.
  lo = lo >= 0 ? Math.max(0, lo - pad) : lo - pad; hi += pad
  const pw = W - L - R, ph = H - T - B
  const x = (i: number) => L + (points.length === 1 ? pw / 2 : (i / (points.length - 1)) * pw)
  const y = (value: number) => T + (1 - (value - lo) / (hi - lo)) * ph
  const line = values.map((value, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(value).toFixed(1)}`).join(' ')
  const ticks = [lo, (lo + hi) / 2, hi]
  const every = Math.max(1, Math.ceil(points.length / 6))
  const negative = change.startsWith('-')
  const flat = /^0\.00$/.test(change)
  const shown = hover === null ? null : points[hover]

  return <div className="grid gap-4 lg:grid-cols-[1fr_190px]">
    <div onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img"
        aria-label={`Balance over the last ${points.length} days, from ${formatMoney(points[0].balance, account.currency)} to ${formatMoney(points[points.length - 1].balance, account.currency)}`}>
        {ticks.map(value => <g key={value}>
          <line x1={L} x2={W - R} y1={y(value)} y2={y(value)} stroke="var(--color-line)" strokeDasharray="2 4" />
          <text x={L - 8} y={y(value) + 3} textAnchor="end" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace">{axis(value, hi - lo)}</text>
        </g>)}
        <path d={`${line} L${x(points.length - 1)},${T + ph} L${x(0)},${T + ph} Z`} fill="var(--color-cyan)" opacity="0.12" />
        <path d={line} fill="none" stroke="var(--color-cyan)" strokeWidth="2" />
        {points.map((point, i) => (i % every === 0 || i === points.length - 1) && (
          <text key={point.date} x={x(i)} y={H - 8} textAnchor={i === points.length - 1 && points.length > 1 ? 'end' : 'middle'} fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace">{label(point.date)}</text>
        ))}
        {hover !== null && <circle cx={x(hover)} cy={y(values[hover])} r="4" fill="var(--color-cyan)" />}
        {points.map((point, i) => (
          <rect key={`h${point.date}`} x={x(i) - pw / points.length / 2} y={T} width={Math.max(pw / points.length, 4)} height={ph} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      <div className="mt-1 font-mono text-[10px] text-fg-faint" aria-live="polite">
        {shown ? `${label(shown.date)} · ${formatMoney(shown.balance, account.currency)}` : `Balance (${account.currency}) at the end of each day · Completed transactions only`}
      </div>
    </div>
    <div className="space-y-3">
      <div className="border border-line-soft px-4 py-3">
        <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">Current Balance</div>
        <div className="mt-1 font-mono text-lg tnum text-fg">{formatMoney(points[points.length - 1].balance, account.currency)}</div>
      </div>
      <div className="border border-line-soft px-4 py-3">
        <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{points.length}-Day Balance Change</div>
        <div className={`mt-1 font-mono text-lg tnum ${negative ? 'text-danger' : flat ? 'text-fg' : 'text-signal'}`}>{!negative && !flat ? '+' : ''}{formatMoney(change, account.currency)}</div>
      </div>
    </div>
  </div>
}
