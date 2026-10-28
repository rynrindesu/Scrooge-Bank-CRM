import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Panel, Button, Field, Input, Select, Badge, Empty } from './ui'
import { fmtTime } from './store'
import { listTransactions } from './api/transactions.js'
import { isUuid, formatAmount } from './api/transactions-view.js'

/* The Admin's Transactions screen, opened from the "Transactions" button on the Admin's Clients page.
   It lists every client's transactions from the real transaction-service API (GET /api/admin/transactions).
   Rows are not clickable: the single-transaction view is for the client's assigned Agent. */

type Tone = NonNullable<React.ComponentProps<typeof Badge>['tone']>

function FilterSelect({ label, width, value, onChange, children }: { label: string; width: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  return (
    <div className={width}>
      <Field label={label}>
        <Select value={value} onChange={(e) => onChange(e.target.value)} className="text-[12px]">{children}</Select>
      </Field>
    </div>
  )
}

/* An ID clipped by its column: widen the column to see more of it. Hover shows the whole ID; click copies it. */
function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(id); setCopied(true); setTimeout(() => setCopied(false), 1200) } catch { /* copying is optional */ }
  }
  return <span onClick={copy} title={`${id} (click to copy)`} className="block truncate cursor-copy hover:text-fg">{copied ? 'copied' : id}</span>
}

/* Column widths in pixels. They start as proportions of these numbers, scaled to fill the window, so the whole
   table fits on screen. Drag the right edge of a header to resize (this stops the automatic fitting);
   double-click the edge to reset that column. */
const COLUMNS = [
  { key: 'id', label: 'Transaction ID', width: 160 },
  { key: 'date', label: 'Date / Time', width: 135 },
  { key: 'client', label: 'Client', width: 110 },
  { key: 'account', label: 'Account', width: 110 },
  { key: 'type', label: 'Type', width: 100 },
  { key: 'amount', label: 'Amount', width: 130 },
  { key: 'status', label: 'Status', width: 115 },
] as const
const MIN_COLUMN_WIDTH = 60
const defaultWidths = () => COLUMNS.map((c) => c.width)

const statusTone = (s: string): Tone => (s === 'Completed' ? 'signal' : s === 'Failed' ? 'danger' : 'amber')
const PAGE_SIZE = 20
const loadError = (error: any) =>
  error?.status === 401 ? 'Your session ended. Sign in again to view transactions.'
    : error?.status === 403 ? 'You do not have permission to view transactions.'
      : 'Unable to load transactions. Please retry.'

export function AdminTransactionsPage() {
  const [status, setStatus] = useState('all')
  const [type, setType] = useState('all')
  const [clientId, setClientId] = useState('')
  const [accountId, setAccountId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<{ items: any[]; totalItems: number; pageSize: number } | null>(null)
  const [error, setError] = useState('')
  const [widths, setWidths] = useState<number[]>(defaultWidths)
  const [fitted, setFitted] = useState(true) // false once the Admin has resized a column by hand
  const wrapRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ index: number; startX: number; startWidth: number } | null>(null)

  // An ID that is not a UUID is not sent, so the list is not filtered by it. The field says so.
  const clientBad = clientId.trim() !== '' && !isUuid(clientId)
  const accountBad = accountId.trim() !== '' && !isUuid(accountId)

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    listTransactions(
      { status: status === 'all' ? undefined : status, transactionType: type === 'all' ? undefined : type, clientId, accountId, from, to, page, pageSize: PAGE_SIZE },
      { signal: controller.signal },
    )
      .then((result: any) => setList(result))
      .catch((e: any) => { if (!controller.signal.aborted) { setList(null); setError(loadError(e)) } })
    return () => controller.abort()
  }, [status, type, clientId, accountId, from, to, page, reload])

  const startResize = (index: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    setFitted(false)
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { index, startX: e.clientX, startWidth: widths[index] }
  }
  const moveResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const width = Math.max(MIN_COLUMN_WIDTH, d.startWidth + e.clientX - d.startX)
    setWidths((w) => w.map((x, i) => (i === d.index ? width : x)))
  }
  const endResize = () => { drag.current = null }
  const resetColumn = (index: number) => setWidths((w) => w.map((x, i) => (i === index ? COLUMNS[index].width : x)))

  // Until a column is resized by hand, the columns share the window width in the proportions above.
  const hasRows = (list?.items.length ?? 0) > 0
  useEffect(() => {
    const el = wrapRef.current
    if (!el || !fitted) return
    const fit = () => {
      const base = defaultWidths()
      const scale = el.clientWidth / base.reduce((a, b) => a + b, 0)
      setWidths(base.map((w) => Math.max(MIN_COLUMN_WIDTH, Math.floor(w * scale))))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [fitted, hasRows])

  const filter = (set: (value: string) => void) => (value: string) => { set(value); setPage(1) }
  const filtered = status !== 'all' || type !== 'all' || clientId.trim() !== '' || accountId.trim() !== '' || from !== '' || to !== ''
  const rows = list?.items ?? []
  const totalPages = Math.max(1, Math.ceil((list?.totalItems ?? 0) / (list?.pageSize ?? PAGE_SIZE)))

  return (
    <div className="enter space-y-4">
      <Panel>
        <div className="flex flex-wrap gap-3 px-4 py-4">
          <FilterSelect label="Status" width="w-40" value={status} onChange={filter(setStatus)}>
            <option value="all">All</option><option>Completed</option><option>Pending</option><option>Failed</option>
          </FilterSelect>
          <FilterSelect label="Type" width="w-40" value={type} onChange={filter(setType)}>
            <option value="all">All</option><option>Deposit</option><option>Withdrawal</option>
          </FilterSelect>
          <div className="w-72"><Field label="Client ID"><Input value={clientId} onChange={(e) => filter(setClientId)(e.target.value)} placeholder="Client UUID" className="text-[12px] font-mono" /></Field>
            {clientBad && <div className="mt-1 text-[11px] text-amber">Not a valid ID, so it is not applied</div>}</div>
          <div className="w-72"><Field label="Account ID"><Input value={accountId} onChange={(e) => filter(setAccountId)(e.target.value)} placeholder="Account UUID" className="text-[12px] font-mono" /></Field>
            {accountBad && <div className="mt-1 text-[11px] text-amber">Not a valid ID, so it is not applied</div>}</div>
          <div className="w-40"><Field label="From"><Input type="date" value={from} onChange={(e) => filter(setFrom)(e.target.value)} className="text-[12px]" /></Field></div>
          <div className="w-40"><Field label="To"><Input type="date" value={to} onChange={(e) => filter(setTo)(e.target.value)} className="text-[12px]" /></Field></div>
        </div>
        {error ? (
          <div role="alert" className="m-4 flex items-center justify-between gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
            <span className="text-[13px] text-fg">{error}</span>
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>Retry</Button>
          </div>
        ) : !list ? <Empty label="Loading transactions…" />
          : rows.length === 0 ? <Empty label={filtered ? 'No transactions match these filters' : 'No transactions yet'} /> : (
            <div ref={wrapRef} className="overflow-auto max-h-[max(16rem,calc(100vh-22rem))]">
              <table className="border-separate border-spacing-0 text-[12px]" style={{ tableLayout: 'fixed', width: widths.reduce((a, b) => a + b, 0) }}>
                <colgroup>{widths.map((w, i) => <col key={COLUMNS[i].key} style={{ width: w }} />)}</colgroup>
                <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">
                  {COLUMNS.map((c, i) => (
                    <th key={c.key} className="sticky top-0 z-10 bg-panel border-b border-line font-normal px-2 py-2 truncate text-left">
                      {c.label}
                      <div
                        onPointerDown={startResize(i)} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize} onDoubleClick={() => resetColumn(i)}
                        title="Drag to resize, double-click to reset"
                        className="absolute right-0 top-0 h-full w-2 cursor-col-resize touch-none border-r border-line-soft hover:border-fg-faint"
                      />
                    </th>
                  ))}
                </tr></thead>
                <tbody>{rows.map((t) => (
                  <tr key={t.transactionId}>
                    <td className="border-b border-line-soft overflow-hidden px-2 py-2.5 font-mono text-fg-dim"><CopyId id={t.transactionId} /></td>
                    <td className="border-b border-line-soft truncate whitespace-nowrap px-2 py-2.5 font-mono text-fg-faint">{fmtTime(t.date)}</td>
                    <td className="border-b border-line-soft overflow-hidden px-2 py-2.5 font-mono text-fg-dim"><CopyId id={t.clientId} /></td>
                    <td className="border-b border-line-soft overflow-hidden px-2 py-2.5 font-mono text-fg-dim"><CopyId id={t.accountId} /></td>
                    <td className="border-b border-line-soft truncate px-2 py-2.5 text-fg">{t.type}</td>
                    <td className={`border-b border-line-soft truncate whitespace-nowrap px-2 py-2.5 text-left font-mono tnum ${t.type === 'Deposit' ? 'text-signal' : 'text-fg'}`}>{t.type === 'Deposit' ? '+' : '−'}{formatAmount(t.amount)}{t.currency && <span className="ml-1 text-[10px] text-fg-faint">{t.currency}</span>}</td>
                    <td className="border-b border-line-soft overflow-hidden whitespace-nowrap px-2 py-2.5"><Badge tone={statusTone(t.status)}>{t.status}</Badge></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        {list && list.totalItems > 0 && (
          <div className="flex items-center justify-between border-t border-line-soft px-4 py-2">
            <span className="font-mono text-[10px] text-fg-faint">{list.totalItems} transactions · Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  )
}
