import { useEffect, useState, type ReactNode } from 'react'
import { Panel, Button, Field, Input, Select, Badge, Modal, Empty, KeyVal } from './ui'
import { fmtTime } from './store'
import { listIngestionBatches, getIngestionBatch } from './api/ingestion.js'
import { pageOf } from './api/ingestion-view.js'

/* The Ingestion screen, opened from the "Transaction Ingestion" button on the Admin's Clients page.
   It lives in its own file, like ClientsPage.tsx, so ClientsPage can use it without importing pages.tsx
   (pages.tsx re-exports ClientsPage, which would make a circular import). */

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

const ingestionTone = (s: string): Tone => (s === 'Successful' ? 'signal' : s === 'Failed' ? 'danger' : 'amber')
const INGESTION_PAGE_SIZE = 20
const REJECTIONS_PER_PAGE = 5 // rows of the rejection table shown at once in the batch detail window
const ingestionError = (error: any) =>
  error?.status === 401 ? 'Your session ended. Sign in again to view the ingestion history.'
    : error?.status === 403 ? 'You do not have permission to view the ingestion history.'
      : 'Unable to load the ingestion history. Please retry.'

/* Ingestion history from the real transaction-service API (GET /api/admin/ingestion-batches). The list leaves out the
   rejection details; opening a batch loads them with the detail request. */
export function IngestionPage() {
  const [status, setStatus] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<{ items: any[]; totalItems: number; pageSize: number } | null>(null)
  const [listError, setListError] = useState('')
  const [latest, setLatest] = useState<any>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<any>(null)
  const [detailError, setDetailError] = useState('')
  const [rejectionPage, setRejectionPage] = useState(1)

  useEffect(() => {
    const controller = new AbortController()
    setListError('')
    listIngestionBatches({ status: status === 'all' ? undefined : status, from, to, page, pageSize: INGESTION_PAGE_SIZE }, { signal: controller.signal })
      .then((result: any) => setList(result))
      .catch((error: any) => { if (!controller.signal.aborted) { setList(null); setListError(ingestionError(error)) } })
    return () => controller.abort()
  }, [status, from, to, page, reload])

  // The latest run is the newest batch overall, so it does not follow the filters.
  useEffect(() => {
    const controller = new AbortController()
    listIngestionBatches({ page: 1, pageSize: 1 }, { signal: controller.signal })
      .then((result: any) => setLatest(result.items[0] ?? null))
      .catch(() => { if (!controller.signal.aborted) setLatest(null) })
    return () => controller.abort()
  }, [reload])

  useEffect(() => {
    setDetail(null)
    setDetailError('')
    setRejectionPage(1) // every batch opens on the first page of its rejections
    if (!selectedId) return
    const controller = new AbortController()
    getIngestionBatch(selectedId, { signal: controller.signal })
      .then((result: any) => setDetail(result))
      .catch((error: any) => { if (!controller.signal.aborted) setDetailError(ingestionError(error)) })
    return () => controller.abort()
  }, [selectedId])

  const filter = (set: (value: string) => void) => (value: string) => { set(value); setPage(1) }
  const filtered = status !== 'all' || from !== '' || to !== ''
  const batches = list?.items ?? []
  const totalPages = Math.max(1, Math.ceil((list?.totalItems ?? 0) / (list?.pageSize ?? INGESTION_PAGE_SIZE)))
  const selected = detail
  // The detail request returns every rejected row. Only a few are shown at a time, so the window stays short.
  const rejections = pageOf(selected?.rejectionDetails, rejectionPage, REJECTIONS_PER_PAGE)

  return (
    <div className="enter space-y-4">
      <Panel title="Ingestion Status">
        <div className="px-5 py-2">
          <KeyVal k="Latest Run" v={latest ? <span className="flex items-center gap-2"><Badge tone={ingestionTone(latest.status)}>{latest.status}</Badge><span className="text-fg-dim">{fmtTime(latest.completedAt)}</span></span> : '—'} />
        </div>
      </Panel>

      <Panel title={`Ingestion History · ${list ? list.totalItems : '—'}`}>
        <div className="flex flex-wrap gap-3 px-4 pt-4">
          <FilterSelect label="Status" width="w-48" value={status} onChange={filter(setStatus)}>
            <option value="all">All</option><option value="Successful">Successful</option><option value="PartiallySuccessful">Partially Successful</option><option value="Failed">Failed</option>
          </FilterSelect>
          <div className="w-40"><Field label="From"><Input type="date" value={from} onChange={(e) => filter(setFrom)(e.target.value)} className="text-[12px]" /></Field></div>
          <div className="w-40"><Field label="To"><Input type="date" value={to} onChange={(e) => filter(setTo)(e.target.value)} className="text-[12px]" /></Field></div>
        </div>
        {listError ? (
          <div role="alert" className="m-4 flex items-center justify-between gap-3 border border-danger/40 bg-danger-dim/40 px-3 py-2">
            <span className="text-[13px] text-fg">{listError}</span>
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>Retry</Button>
          </div>
        ) : !list ? <Empty label="Loading ingestion history…" />
          : batches.length === 0 ? <Empty label={filtered ? 'No ingestion runs match these filters' : 'No ingestion runs yet'} /> : (
            <div className="overflow-auto max-h-[max(16rem,calc(100vh-26rem))]">
              <table className="w-full border-separate border-spacing-0 text-[12px]">
                <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">
                  <th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2">Batch ID</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2">Date / Time</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2">Triggered By</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2">Status</th>
                  <th className="sticky top-0 z-10 bg-panel border-b border-line text-right font-normal px-2 py-2">Processed</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-right font-normal px-2 py-2">Accepted</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-right font-normal px-2 py-2">Rejected</th>
                </tr></thead>
                <tbody>{batches.map((b) => (
                  <tr key={b.batchId} onClick={() => setSelectedId(b.batchId)} className="cursor-pointer hover:bg-panel-2">
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5 font-mono text-fg">{b.batchId}</td>
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5 font-mono text-fg-dim">{fmtTime(b.startedAt)}</td>
                    <td className="border-b border-line-soft px-2 py-2.5 text-[12px] text-fg-dim">{b.triggeredBy}</td>
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5"><Badge tone={ingestionTone(b.status)}>{b.status}</Badge></td>
                    <td className="border-b border-line-soft px-2 py-2.5 text-right font-mono tnum text-fg-dim">{b.processed}</td>
                    <td className="border-b border-line-soft px-2 py-2.5 text-right font-mono tnum text-signal">{b.accepted}</td>
                    <td className={`border-b border-line-soft px-2 py-2.5 text-right font-mono tnum ${b.rejected ? 'text-danger' : 'text-fg-faint'}`}>{b.rejected}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        {list && list.totalItems > 0 && (
          <div className="flex items-center justify-between border-t border-line-soft px-4 py-2">
            <span className="font-mono text-[10px] text-fg-faint">Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </Panel>

      {selectedId && (
        <Modal title={`Ingestion Batch · ${selectedId}`} onClose={() => setSelectedId(null)} wide centered viewport>
          {detailError ? (
            <div className="space-y-4">
              <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2 text-[13px] text-fg">{detailError}</div>
              <div className="flex justify-end"><Button onClick={() => setSelectedId(null)}>Close</Button></div>
            </div>
          ) : !selected ? <Empty label="Loading batch…" /> : (
            <div className="space-y-4">
              <div className="grid sm:grid-cols-3 gap-x-8 border border-line-soft bg-panel-2 px-4 py-1">
                <KeyVal k="Status" v={<Badge tone={ingestionTone(selected.status)}>{selected.status}</Badge>} />
                <KeyVal k="Started" v={fmtTime(selected.startedAt)} />
                <KeyVal k="Triggered By" v={selected.triggeredBy} mono={false} />
                <KeyVal k="Processed" v={String(selected.processed)} />
                <KeyVal k="Accepted" v={String(selected.accepted)} />
                <KeyVal k="Rejected" v={String(selected.rejected)} />
                <div className="sm:col-span-3"><KeyVal k="Source File" v={selected.sourceFile ?? '—'} /></div>
                <div className="sm:col-span-3"><KeyVal k="Checksum" v={selected.checksum ?? '—'} /></div>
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
                    <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-3 py-2">Row</th><th className="text-left font-normal px-3 py-2">Transaction ID</th><th className="text-left font-normal px-3 py-2">Account</th><th className="text-left font-normal px-3 py-2">Reason</th></tr></thead>
                    <tbody>{rejections.rows.map((r: any, i: number) => (
                      <tr key={rejections.start + i} className="border-b border-line-soft"><td className="px-3 py-1.5 font-mono text-fg-dim">{r.row ?? '—'}</td><td className="px-3 py-1.5 font-mono text-fg-dim">{r.transactionId ?? '—'}</td><td className="px-3 py-1.5 font-mono text-fg-dim">{r.accountId ?? '—'}</td><td className="px-3 py-1.5 text-danger">{r.reason}</td></tr>
                    ))}</tbody>
                  </table>
                )}
                {rejections.total > REJECTIONS_PER_PAGE && (
                  <div className="flex items-center justify-between border-t border-line-soft px-3 py-2">
                    <span className="font-mono text-[10px] text-fg-faint">Showing {rejections.start + 1}–{rejections.start + rejections.rows.length} of {rejections.total} · Page {rejections.page} of {rejections.pages}</span>
                    <div className="flex gap-2">
                      <Button size="sm" disabled={rejections.page <= 1} onClick={() => setRejectionPage((p) => p - 1)}>Previous</Button>
                      <Button size="sm" disabled={rejections.page >= rejections.pages} onClick={() => setRejectionPage((p) => p + 1)}>Next</Button>
                    </div>
                  </div>
                )}
              </div>}
              <div className="flex justify-end"><Button onClick={() => setSelectedId(null)}>Close</Button></div>
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}
