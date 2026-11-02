import { useEffect, useState, type ReactNode } from 'react'
import { Button, Field, Select, Badge, Empty, Modal, KeyVal } from './ui'
import { fmtTime } from './store'
import * as clientApi from './api/clients.js'
import { listClientTransactions, getClientTransactionSummary, getTransaction, refreshClientTransactions } from './api/transactions.js'
import { formatAmount, signedAmount, weeklyBuckets, niceCeil, axisLabel } from './api/transactions-view.js'

/* The Transactions tab of one client, opened from the client page (Agent). The three totals and the weekly chart come
   from the summary endpoint and the table from the client's transaction list, both on transaction-service.
   Totals and chart cover the last 30 days and follow the account filter; the type and status filters only change
   the table. Clicking a row opens that transaction's details (GET /api/transactions/{id}). Reads are kept in memory for a few
   minutes (api/transactions-cache.js); Refresh forgets them and reloads from transaction-service. */

type Tone = NonNullable<React.ComponentProps<typeof Badge>['tone']>
type Account = { accountId: string; type: string; currency: string }
type Summary = { days: number; totalDeposits: string; totalWithdrawals: string; netFlow: string; daily: { date: string; deposits: string; withdrawals: string }[] }
type Row = { transactionId: string; accountId: string; type: string; amount: string; date: string; status: string }
type Detail = Row & { clientId: string; batchId: string | null; sourceFile: string | null; ingestedAt: string | null }

const PAGE_SIZE = 20
const statusTone = (s: string): Tone => (s === 'Completed' ? 'signal' : s === 'Failed' ? 'danger' : 'amber')
const detailError = (error: any) =>
  error?.status === 401 ? 'Your session ended. Sign in again to view this transaction.'
    : error?.status === 403 ? 'You do not have access to this transaction.'
      : error?.status === 404 ? 'This transaction was not found.'
        : 'Unable to load this transaction. Please retry.'
const loadError = (error: any, what: string) =>
  error?.status === 401 ? `Your session ended. Sign in again to view ${what}.`
    : error?.status === 403 ? 'You do not have access to this client.'
      : `Unable to load ${what}. Please retry.`

function FilterSelect({ label, width, value, onChange, children }: { label: string; width: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  return (
    <div className={width}>
      <Field label={label}>
        <Select value={value} onChange={(e) => onChange(e.target.value)} className="text-[12px]">{children}</Select>
      </Field>
    </div>
  )
}

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })

/* Weekly deposits and withdrawals as side-by-side bars rising from zero. */
function CashFlowChart({ daily }: { daily: Summary['daily'] }) {
  const [hover, setHover] = useState<number | null>(null)
  const weeks = weeklyBuckets(daily)
  const hi = niceCeil(Math.max(0, ...weeks.flatMap((w) => [w.deposits, w.withdrawals])))
  const W = 600, H = 222, L = 58, R = 12, T = 12, B = 38
  const pw = W - L - R, ph = H - T - B, gw = pw / Math.max(weeks.length, 1), bw = gw * 0.28
  const y = (v: number) => T + (1 - v / hi) * ph
  const money = (n: number) => formatAmount(n.toFixed(2))
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
        {[0, hi / 2, hi].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--color-line)" strokeDasharray={v ? '2 4' : undefined} />
            <text x={L - 8} y={y(v) + 3} textAnchor="end" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace">{axisLabel(v)}</text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const cx = L + gw * i + gw / 2
          return (
            <g key={w.fromDate} onMouseEnter={() => setHover(i)}>
              <rect x={L + gw * i} y={T} width={gw} height={ph} fill={hover === i ? 'var(--color-line)' : 'transparent'} opacity="0.35" />
              <rect x={cx - bw - 2} y={y(w.deposits)} width={bw} height={T + ph - y(w.deposits)} fill="var(--color-signal)" />
              <rect x={cx + 2} y={y(w.withdrawals)} width={bw} height={T + ph - y(w.withdrawals)} fill="var(--color-amber)" />
              <text x={cx} y={H - B + 13} textAnchor="middle" fontSize="10" fill="var(--color-fg-faint)" fontFamily="monospace"><tspan x={cx}>{dayLabel(w.fromDate)} –</tspan><tspan x={cx} dy="12">{dayLabel(w.toDate)}</tspan></text>
            </g>
          )
        })}
      </svg>
      {hover !== null && weeks[hover] && (
        <div className="pointer-events-none absolute top-1 z-10 whitespace-nowrap border border-line bg-panel px-2.5 py-1.5 font-mono text-[10px] text-fg shadow-lg"
          style={((L + gw * hover + gw / 2) / W) > 0.6 ? { right: `${100 - ((L + gw * hover + gw / 2) / W) * 100}%` } : { left: `${((L + gw * hover + gw / 2) / W) * 100}%` }}>
          <div className="text-fg-dim">{dayLabel(weeks[hover].fromDate)} – {dayLabel(weeks[hover].toDate)}</div>
          <div className="text-signal">Deposits {money(weeks[hover].deposits)}</div>
          <div className="text-amber">Withdrawals {money(weeks[hover].withdrawals)}</div>
        </div>
      )}
      <div className="mt-1 flex flex-wrap justify-between gap-2 font-mono text-[10px] text-fg-faint">
        <span>Amount · weekly</span>
        <span className="flex gap-4"><span><span className="mr-1.5 inline-block h-2 w-2 bg-signal" />Deposits</span><span><span className="mr-1.5 inline-block h-2 w-2 bg-amber" />Withdrawals</span></span>
      </div>
    </div>
  )
}

export function ClientTransactions({ clientId, initialAccountId = 'all' }: { clientId: string; initialAccountId?: string }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountId, setAccountId] = useState(initialAccountId)
  const [type, setType] = useState('all')
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [summaryError, setSummaryError] = useState('')
  const [list, setList] = useState<{ items: Row[]; totalItems: number; pageSize: number } | null>(null)
  const [listError, setListError] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [detailFailure, setDetailFailure] = useState('')
  const [detailReload, setDetailReload] = useState(0)

  // The account filter is a convenience: if the accounts cannot be loaded, the tab still works with all accounts.
  useEffect(() => {
    const controller = new AbortController()
    clientApi.listAccounts(clientId, { signal: controller.signal })
      .then((result: { items: Account[] }) => setAccounts(result.items))
      .catch(() => { if (!controller.signal.aborted) setAccounts([]) })
    return () => controller.abort()
  }, [clientId])

  const account = accountId === 'all' ? undefined : accountId

  useEffect(() => {
    const controller = new AbortController()
    setSummary(null); setSummaryError('')
    getClientTransactionSummary(clientId, { days: 30, accountId: account }, { signal: controller.signal })
      .then((result: Summary) => setSummary(result))
      .catch((e: any) => { if (!controller.signal.aborted) setSummaryError(loadError(e, 'the totals')) })
    return () => controller.abort()
  }, [clientId, account, reload])

  useEffect(() => {
    const controller = new AbortController()
    setListError('')
    listClientTransactions(clientId, { accountId: account, transactionType: type === 'all' ? undefined : type, status: status === 'all' ? undefined : status, page, pageSize: PAGE_SIZE }, { signal: controller.signal })
      .then((result: any) => setList(result))
      .catch((e: any) => { if (!controller.signal.aborted) { setList(null); setListError(loadError(e, 'transactions')) } })
    return () => controller.abort()
  }, [clientId, account, type, status, page, reload])

  // Opening a transaction loads it in full, one read that is audited on the transaction.
  useEffect(() => {
    setDetail(null)
    setDetailFailure('')
    if (!selectedId) return
    const controller = new AbortController()
    getTransaction(selectedId, { signal: controller.signal })
      .then((result: Detail) => setDetail(result))
      .catch((e: any) => { if (!controller.signal.aborted) setDetailFailure(detailError(e)) })
    return () => controller.abort()
  }, [selectedId, detailReload])

  const filter = (set: (value: string) => void) => (value: string) => { set(value); setPage(1) }
  const filtered = accountId !== 'all' || type !== 'all' || status !== 'all'
  const rows = list?.items ?? []
  const totalPages = Math.max(1, Math.ceil((list?.totalItems ?? 0) / (list?.pageSize ?? PAGE_SIZE)))
  const net = summary?.netFlow ?? '0.00'
  const netTone = net.startsWith('-') ? 'text-danger' : net === '0.00' ? 'text-fg' : 'text-signal'

  // A transaction has no currency of its own: it is the currency of its account, taken from the accounts loaded above.
  // When the whole view is in one currency it is shown once (header, totals, chart); with mixed currencies each row shows its own.
  const currencyOf = (id: string) => accounts.find((a) => a.accountId === id)?.currency
  const currencies = [...new Set(accounts.map((a) => a.currency))]
  const mixed = accountId === 'all' && currencies.length > 1
  const scope = accountId !== 'all' ? currencyOf(accountId) : currencies.length === 1 ? currencies[0] : undefined
  const withScope = (text: string) => (scope ? text.replace(/^([+−-]?)/, `$1${scope} `) : text)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-3">
        <FilterSelect label="Account" width="w-72" value={accountId} onChange={filter(setAccountId)}>
          <option value="all">All Accounts</option>
          {accounts.map((a) => <option key={a.accountId} value={a.accountId}>{a.accountId.slice(0, 8)}… · {a.type} · {a.currency}</option>)}
        </FilterSelect>
        <FilterSelect label="Type" width="w-40" value={type} onChange={filter(setType)}>
          <option value="all">All</option><option>Deposit</option><option>Withdrawal</option>
        </FilterSelect>
        <FilterSelect label="Status" width="w-40" value={status} onChange={filter(setStatus)}>
          <option value="all">All</option><option>Completed</option><option>Pending</option><option>Failed</option>
        </FilterSelect>
        <div className="flex items-end"><Button size="sm" onClick={() => { refreshClientTransactions(clientId); setReload((n) => n + 1) }}>Refresh</Button></div>
      </div>

      {summaryError ? (
        <div role="alert" className="flex items-center justify-between gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
          <span className="text-[13px] text-fg">{summaryError}</span>
          <Button size="sm" onClick={() => setReload((n) => n + 1)}>Retry</Button>
        </div>
      ) : !summary ? <Empty label="Loading totals…" /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {([['Total Deposits', withScope(formatAmount(summary.totalDeposits)), 'text-signal'], ['Total Withdrawals', withScope(formatAmount(summary.totalWithdrawals)), 'text-amber'], ['Net Flow', withScope(signedAmount(net)), netTone]] as const).map(([label, value, tone]) => (
              <div key={label} className="border border-line-soft px-4 py-3"><div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{label} · {summary.days} days</div><div className={`mt-1 font-mono text-lg tnum ${tone}`}>{value}</div></div>
            ))}
          </div>
          <div className="border border-line-soft p-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint mb-2">Cash Flow – Last {summary.days} Days{scope ? ` · ${scope}` : ''}</div>
            <CashFlowChart daily={summary.daily} />
          </div>        </>
      )}

      <div>
        <h4 className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim mb-2">Transactions</h4>
        {listError ? (
          <div role="alert" className="flex items-center justify-between gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
            <span className="text-[13px] text-fg">{listError}</span>
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>Retry</Button>
          </div>
        ) : !list ? <Empty label="Loading transactions…" />
          : rows.length === 0 ? <Empty label={filtered ? 'No transactions match these filters' : 'No transactions yet'} /> : (
            <div className="overflow-auto max-h-80">
              <table className="w-full border-separate border-spacing-0 text-[12px]" style={{ tableLayout: 'fixed', minWidth: 640 }}>
                <colgroup><col /><col style={{ width: 116 }} /><col /><col style={{ width: 100 }} /><col style={{ width: 130 }} /><col style={{ width: 104 }} /></colgroup>
                <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">
                  {['Transaction ID', 'Date / Time', 'Account', 'Type', 'Amount', 'Status'].map((label) => (
                    <th key={label} className="sticky top-0 z-10 bg-panel border-b border-line font-normal px-2 py-2 truncate text-left">{label === 'Amount' && scope ? `Amount (${scope})` : label}</th>
                  ))}
                </tr></thead>
                <tbody>{rows.map((t) => (
                  <tr key={t.transactionId} onClick={() => setSelectedId(t.transactionId)} className="cursor-pointer hover:bg-panel-2">
                    <td className="border-b border-line-soft overflow-hidden px-2 py-2.5 font-mono text-fg-dim"><span className="block truncate" title={t.transactionId}>{t.transactionId}</span></td>
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5 font-mono text-fg-faint">{fmtTime(t.date)}</td>
                    <td className="border-b border-line-soft overflow-hidden px-2 py-2.5 font-mono text-fg-dim"><span className="block truncate" title={t.accountId}>{t.accountId}</span></td>
                    <td className="border-b border-line-soft truncate px-2 py-2.5 text-fg">{t.type}</td>
                    <td className={`border-b border-line-soft truncate whitespace-nowrap px-2 py-2.5 font-mono tnum ${t.type === 'Deposit' ? 'text-signal' : 'text-fg'}`}>{t.type === 'Deposit' ? '+' : '−'}{formatAmount(t.amount)}{mixed && currencyOf(t.accountId) && <span className="ml-1 text-[10px] text-fg-faint">{currencyOf(t.accountId)}</span>}</td>
                    <td className="border-b border-line-soft overflow-hidden whitespace-nowrap px-2 py-2.5"><Badge tone={statusTone(t.status)}>{t.status}</Badge></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        {list && list.totalItems > 0 && (
          <div className="flex items-center justify-between border-t border-line-soft px-1 py-2">
            <span className="font-mono text-[10px] text-fg-faint">{list.totalItems} transactions · Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </div>
      {selectedId && (
        <Modal title="Transaction Details" onClose={() => setSelectedId(null)} centered hideClose>
          {detailFailure ? (
            <div className="space-y-4">
              <div role="alert" className="flex items-center justify-between gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
                <span className="text-[13px] text-fg">{detailFailure}</span>
                <Button size="sm" onClick={() => setDetailReload((n) => n + 1)}>Retry</Button>
              </div>
              <div className="flex justify-end"><Button onClick={() => setSelectedId(null)}>Close</Button></div>
            </div>
          ) : !detail ? (
            <div className="space-y-4">
              <Empty label="Loading transaction…" />
              <div className="flex justify-end"><Button onClick={() => setSelectedId(null)}>Close</Button></div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
                <KeyVal k="Transaction ID" v={detail.transactionId} />
                <KeyVal k="Status" v={<Badge tone={statusTone(detail.status)}>{detail.status}</Badge>} />
                <KeyVal k="Date" v={fmtTime(detail.date)} />
                <KeyVal k="Type" v={detail.type} mono={false} />
                <KeyVal k="Amount" v={`${detail.type === 'Deposit' ? '+' : '−'}${currencyOf(detail.accountId) ? `${currencyOf(detail.accountId)} ` : ''}${formatAmount(detail.amount)}`} />
                <KeyVal k="Account" v={detail.accountId} />
                <div className="sm:col-span-2"><KeyVal k="Batch ID" v={detail.batchId ?? '—'} /></div>
                <div className="sm:col-span-2"><KeyVal k="Source File" v={detail.sourceFile ?? '—'} /></div>
                <div className="sm:col-span-2"><KeyVal k="Ingested At" v={detail.ingestedAt ? fmtTime(detail.ingestedAt) : '—'} /></div>
              </div>
              <div className="flex justify-end"><Button onClick={() => setSelectedId(null)}>Close</Button></div>
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}
