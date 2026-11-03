import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Panel, Button, Field, Input, Select, Badge, Modal, Empty, KeyVal, ConfirmDialog } from './ui'
import { fmtTime } from './store'
import { listIngestionBatches, getIngestionBatch, triggerIngestion } from './api/ingestion.js'
import { pageOf, triggerErrorMessage } from './api/ingestion-view.js'
import { ingestionRun, createRunReloadGate } from './api/ingestion-run.js'

/* The Ingestion screen, opened from the "Ingestion Runs" button on the Admin's Clients page.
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
const runTone: Record<string, string> = {
  signal: 'border-signal/40 bg-panel-2 text-fg',
  amber: 'border-amber/40 bg-panel-2 text-fg',
  danger: 'border-danger/40 bg-danger-dim/40 text-fg',
  neutral: 'border-line bg-panel-2 text-fg-dim',
}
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
  const [confirmingRun, setConfirmingRun] = useState(false)
  const [startingRun, setStartingRun] = useState(false)
  const [runError, setRunError] = useState('')
  // The run being followed lives outside this window (see api/ingestion-run.js), so closing the window does not lose it.
  const run = useSyncExternalStore(ingestionRun.subscribe, ingestionRun.getSnapshot)
  const watching = run.phase === 'watching'
  // While this window is open and this browser tab is in front, the Admin sees the run here, so the card in the corner stays
  // hidden. In a background tab the card still appears, so a finished run is not missed.
  useEffect(() => {
    const update = () => ingestionRun.setViewing(!document.hidden)
    update()
    document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update); ingestionRun.setViewing(false) }
  }, [])

  // The latest run is the newest batch overall, so it does not follow the filters. The unfiltered first page already holds it, so
  // when that page arrives it answers it, and no second request (and no second audited read) is made. Any other view asks once.
  // `latest` is only ever set from a response that really holds it, so it never shows a batch from another page or filter, and it
  // keeps its value while the next page loads. `latestFor` is the reload it was last read for.
  const tableShowsLatest = status === 'all' && from === '' && to === '' && page === 1
  const latestFor = useRef<number | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setListError('')
    listIngestionBatches({ status: status === 'all' ? undefined : status, from, to, page, pageSize: INGESTION_PAGE_SIZE }, { signal: controller.signal })
      .then((result: any) => {
        setList(result)
        if (tableShowsLatest) { setLatest(result.items[0] ?? null); latestFor.current = reload }
      })
      .catch((error: any) => { if (!controller.signal.aborted) { setList(null); setListError(ingestionError(error)) } })
    return () => controller.abort()
  }, [status, from, to, page, reload])

  useEffect(() => {
    if (tableShowsLatest || latestFor.current === reload) return
    const controller = new AbortController()
    listIngestionBatches({ page: 1, pageSize: 1 }, { signal: controller.signal })
      .then((result: any) => { setLatest(result.items[0] ?? null); latestFor.current = reload })
      .catch(() => { if (!controller.signal.aborted) setLatest(null) })
    return () => controller.abort()
  }, [reload, tableShowsLatest])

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

  // Asks for the same ingestion run the daily schedule does. The answer only says "queued", so the result is followed in the history.
  const startRun = async () => {
    setConfirmingRun(false)
    setStartingRun(true)
    setRunError('')
    ingestionRun.reset()
    const requestedAt = Date.now()
    try {
      await triggerIngestion()
      ingestionRun.start(requestedAt)
    } catch (error: any) {
      setRunError(triggerErrorMessage(error))
    } finally {
      setStartingRun(false)
    }
  }

  // New batches, or the end of the run, change what the table and the latest run should show. Opening the window is not a change:
  // the table has just been asked for, so reloading it again would cancel that request (the service still reads and audits it).
  const reloadGate = useRef<ReturnType<typeof createRunReloadGate> | null>(null)
  if (reloadGate.current === null) reloadGate.current = createRunReloadGate(run)
  useEffect(() => { if (reloadGate.current!(run)) setReload((n) => n + 1) }, [run.batches, run.phase])

  const filter = (set: (value: string) => void) => (value: string) => { set(value); setPage(1) }
  const filtered = status !== 'all' || from !== '' || to !== ''
  const batches = list?.items ?? []
  const totalPages = Math.max(1, Math.ceil((list?.totalItems ?? 0) / (list?.pageSize ?? INGESTION_PAGE_SIZE)))
  const selected = detail
  // The detail request returns every rejected row. Only a few are shown at a time, so the window stays short.
  const rejections = pageOf(selected?.rejectionDetails, rejectionPage, REJECTIONS_PER_PAGE)

  return (
    <div className="enter space-y-4">
      <Panel title="Ingestion Status" right={
        <Button size="sm" variant="primary" disabled={startingRun || watching} onClick={() => setConfirmingRun(true)}>
          {startingRun ? 'Starting…' : watching ? 'Run in progress…' : 'Run ingestion now'}
        </Button>
      }>
        {runError && (
          <div role="alert" className="mx-5 mt-3 border border-danger/40 bg-danger-dim/40 px-3 py-2 text-[13px] text-fg">{runError}</div>
        )}
        {run.phase !== 'idle' && (
          <div role="status" className={`mx-5 mt-3 flex items-start justify-between gap-3 border px-3 py-2 text-[13px] ${runTone[run.tone] ?? runTone.neutral}`}>
            <span>{watching && <span aria-hidden="true" className="mr-2 inline-block h-1.5 w-1.5 animate-pulse bg-signal" />}{run.text}</span>
            {!watching && <button onClick={() => ingestionRun.reset()} className="shrink-0 font-mono text-[11px] text-fg-faint hover:text-fg cursor-pointer" aria-label="Dismiss">✕</button>}
          </div>
        )}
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
                  <th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2">Batch ID</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2">Date / Time</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2 min-w-[7rem]">Triggered By</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal px-2 py-2 min-w-[11rem]">Status</th>
                  <th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal whitespace-nowrap pl-3 pr-2 py-2 w-[1%]">Processed</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal whitespace-nowrap pl-3 pr-2 py-2 w-[1%]">Accepted</th><th className="sticky top-0 z-10 bg-panel border-b border-line text-left font-normal whitespace-nowrap pl-3 pr-2 py-2 w-[1%]">Rejected</th>
                </tr></thead>
                <tbody>{batches.map((b) => (
                  <tr key={b.batchId} onClick={() => setSelectedId(b.batchId)} className="cursor-pointer hover:bg-panel-2">
                    <td title={b.batchId} className="border-b border-line-soft whitespace-nowrap px-2 py-2.5 font-mono uppercase text-fg">{b.batchId.slice(0, 8)}</td>
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5 font-mono text-fg-dim">{fmtTime(b.startedAt)}</td>
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5 text-[12px] text-fg-dim">{b.triggeredBy === 'Ingestion Scheduler' ? 'Scheduler' : b.triggeredBy}</td>
                    <td className="border-b border-line-soft whitespace-nowrap px-2 py-2.5"><Badge tone={ingestionTone(b.status)}>{b.status}</Badge></td>
                    <td className="border-b border-line-soft whitespace-nowrap pl-3 pr-2 py-2.5 text-left font-mono tnum text-fg-dim">{b.processed}</td>
                    <td className="border-b border-line-soft whitespace-nowrap pl-3 pr-2 py-2.5 text-left font-mono tnum text-fg-dim">{b.accepted}</td>
                    <td className="border-b border-line-soft whitespace-nowrap pl-3 pr-2 py-2.5 text-left font-mono tnum text-fg-dim">{b.rejected}</td>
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

      {confirmingRun && (
        <ConfirmDialog title="Run ingestion now" confirmLabel="Run ingestion"
          message={<>This starts the same ingestion run as the daily schedule. New files and files that failed before are loaded, and files that were already ingested are skipped. This screen follows the run and shows its result.</>}
          onConfirm={startRun} onClose={() => setConfirmingRun(false)} />
      )}

      {selectedId && (
        <Modal title={`Ingestion Batch · ${selectedId}`} onClose={() => setSelectedId(null)} wide centered viewport>
          {detailError ? (
            <div className="space-y-4">
              <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-3 py-2 text-[13px] text-fg">{detailError}</div>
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
              {selected.rejectionDetails.length > 0 && <div>
                <h4 className="font-mono text-[11px] uppercase tracking-[0.14em] text-fg-dim mb-2">Rejection Details · {selected.rejectionDetails.length}</h4>
                <table className="w-full text-[13px]">
                  <thead><tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint border-b border-line"><th className="text-left font-normal px-3 py-2">Row</th><th className="text-left font-normal px-3 py-2">Transaction ID</th><th className="text-left font-normal px-3 py-2">Account</th><th className="text-left font-normal px-3 py-2">Reason</th></tr></thead>
                  <tbody>{rejections.rows.map((r: any, i: number) => (
                    <tr key={rejections.start + i} className="border-b border-line-soft"><td className="px-3 py-1.5 font-mono text-fg-dim">{r.row ?? '—'}</td><td className="px-3 py-1.5 font-mono text-fg-dim">{r.transactionId ?? '—'}</td><td className="px-3 py-1.5 font-mono text-fg-dim">{r.accountId ?? '—'}</td><td className="px-3 py-1.5 text-danger">{r.reason}</td></tr>
                  ))}</tbody>
                </table>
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
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}
