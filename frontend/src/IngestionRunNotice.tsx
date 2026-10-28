import { useEffect, useSyncExternalStore } from 'react'
import { ingestionRun } from './api/ingestion-run.js'

/* A small card, mounted once for the whole app (like the churn-risk analysis card), that follows an ingestion run the Admin
   asked for: progress while it waits, then the result. It does not depend on the Ingestion Runs window being open, so the Admin
   still sees it after closing that window or moving to another page. If the browser tab is in the background when the run ends,
   the tab title says so until the Admin comes back. */

const tones: Record<string, { border: string; dot: string }> = {
  signal: { border: 'border-signal/40', dot: 'bg-signal' },
  amber: { border: 'border-amber/40', dot: 'bg-amber' },
  danger: { border: 'border-danger/40', dot: 'bg-danger' },
  neutral: { border: 'border-line', dot: 'bg-fg-dim' },
}

export function IngestionRunNotice({ onOpen }: { onOpen: () => void }) {
  const run = useSyncExternalStore(ingestionRun.subscribe, ingestionRun.getSnapshot)

  // A result is not carried over to the next person who signs in on this browser.
  useEffect(() => () => ingestionRun.reset(), [])

  // When the run finishes while this browser tab is hidden, say so in the tab title until the Admin is back.
  useEffect(() => {
    if (run.phase !== 'done') return
    const base = document.title
    const restore = () => { if (!document.hidden) document.title = base }
    if (document.hidden) document.title = `✓ Ingestion finished · ${base}`
    document.addEventListener('visibilitychange', restore)
    return () => { document.removeEventListener('visibilitychange', restore); document.title = base }
  }, [run.phase])

  if (run.phase === 'idle' || run.viewing || run.seen) return null // the open window shows it, or the Admin already read it there
  const watching = run.phase === 'watching'
  const tone = tones[run.tone] ?? tones.neutral
  // Opens the Clients page, which opens the Ingestion Runs window (see AssignedClients). The result stays in the window.
  const open = () => { ingestionRun.requestOpen(); onOpen() }
  return (
    <div role="status" aria-live="polite" className={`enter fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-[65] w-80 border bg-panel shadow-2xl ${tone.border}`}>
      <div className="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className={`w-1.5 h-1.5 ${tone.dot} ${watching ? 'animate-pulse' : ''}`} />
          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-fg-dim">{watching ? 'Ingestion run in progress' : 'Ingestion run finished'}</span>
        </div>
        {!watching && <button onClick={() => ingestionRun.reset()} className="shrink-0 font-mono text-[11px] text-fg-faint hover:text-fg cursor-pointer" aria-label="Dismiss">✕</button>}
      </div>
      {watching ? <p className="px-4 py-3 text-[12px] leading-relaxed text-fg">{run.text}</p> : (
        // Finished: the whole card opens the Ingestion Runs window, where the new batches are.
        <button onClick={open} className="block w-full cursor-pointer px-4 py-3 text-left hover:bg-panel-2">
          <span className="block text-[12px] leading-relaxed text-fg">{run.text}</span>
          <span className="mt-2 block font-mono text-[11px] uppercase tracking-[0.12em] text-signal">View ingestion runs →</span>
        </button>
      )}
    </div>
  )
}
