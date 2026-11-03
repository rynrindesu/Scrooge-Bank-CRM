// Follows an ingestion run the Admin has just asked for, outside any screen. The state lives here, not in the Ingestion Runs
// window, so closing the window, or moving to another page, does not stop the watching or lose the result: a small card mounted
// once in App.tsx shows it on every page, and the window shows the same state when it is open.
//
// A run is only "queued" when the request is answered, so this checks the run status every few seconds for the batches the run
// saves. That check is lighter than the history list and is not an audited read, because the run itself was audited when it was
// requested. A run that finds nothing new saves no batch, so waiting ends after a fixed time. No React in here, so it can be
// tested with a fake clock and a fake run status.
import { listRunBatches } from './ingestion.js';
import { batchesSince, summariseRun, CLOCK_TOLERANCE_MS } from './ingestion-view.js';

export const POLL_MS = 3000; // the run status is checked this often
export const WATCH_MS = 90000; // and for at most this long
export const SETTLE_POLLS = 2; // once batches have appeared, the run is finished when they stop changing for this many checks

/**
 * What the screens show about the run being followed. `batches` is how many batches the run has saved so far, and `version`
 * goes up with every change. Two flags let the card and the Ingestion Runs window work together: `viewing` is true while the
 * window is open (the card is hidden then, because the window shows the same result), and `openRequested` is set when the Admin
 * clicks the card, so the Clients page opens the window. `seen` is true once the Admin was looking at the window when the run
 * finished (or opened it afterwards), so the card does not come back to show a result they have already read.
 * @typedef {{ phase: 'idle' | 'watching' | 'done', text: string, tone: string, batches: number, viewing: boolean, openRequested: boolean, seen: boolean, version: number }} RunSnapshot
 */
/** @type {RunSnapshot} */
const IDLE = Object.freeze({ phase: 'idle', text: '', tone: 'neutral', batches: 0, viewing: false, openRequested: false, seen: false, version: 0 });

export function createRunWatcher({
    // Checks the run status, which is not an audited read like the history. `since` is when the run was requested, less the
    // clock tolerance, and `signal` cancels the check.
    list = ({ since, signal }) => listRunBatches(since, { signal }),
    now = () => Date.now(),
    setTimer = (fn, ms) => setInterval(fn, ms),
    clearTimer = (id) => clearInterval(id),
    pollMs = POLL_MS, watchMs = WATCH_MS, settlePolls = SETTLE_POLLS
} = {}) {
    /** @type {RunSnapshot} */
    let snapshot = IDLE;
    let timer = null;
    let controller = null;
    const listeners = new Set();

    // A new object, and a notification, only when something changed, so a check that finds the same thing does not re-render
    // the screens or reload their tables.
    const publish = (next) => {
        // The two window flags are not part of a run, so they are kept unless a change names them.
        const merged = { batches: 0, viewing: snapshot.viewing, openRequested: snapshot.openRequested, seen: false, ...next };
        // Seen means: the result is on screen in the open window. Any run that is not finished has not been seen.
        merged.seen = merged.phase === 'done' && (merged.viewing || snapshot.seen);
        if (['phase', 'text', 'tone', 'batches', 'viewing', 'openRequested', 'seen'].every(key => merged[key] === snapshot[key])) return;
        snapshot = Object.freeze({ ...merged, version: snapshot.version + 1 });
        listeners.forEach(listener => listener());
    };
    const stopTimer = () => {
        if (timer !== null) clearTimer(timer);
        timer = null;
        controller?.abort();
        controller = null;
    };

    return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },

        // Called once the request for a run has been accepted. A new run replaces any run still being followed.
        start(requestedAt = now()) {
            stopTimer();
            const startedWatching = now();
            let seen = 0;
            let unchanged = 0;
            let busy = false;
            controller = new AbortController();
            const signal = controller.signal;
            publish({ phase: 'watching', ...summariseRun([]) });

            const tick = async () => {
                if (busy) return;
                busy = true;
                try {
                    const page = await list({ signal, since: requestedAt - CLOCK_TOLERANCE_MS });
                    const found = batchesSince(page.items, requestedAt);
                    const timedOut = now() - startedWatching >= watchMs;
                    if (found.length !== seen) { seen = found.length; unchanged = 0; } else if (found.length > 0) unchanged += 1;
                    const finished = (found.length > 0 && unchanged >= settlePolls) || timedOut;
                    publish({ phase: finished ? 'done' : 'watching', batches: found.length, ...summariseRun(found, { timedOut, waitedMs: now() - startedWatching }) });
                    if (finished) stopTimer();
                } catch {
                    // A failed check is not the end of the run: try again at the next tick, until the waiting time is over.
                    if (!signal.aborted && now() - startedWatching >= watchMs) {
                        stopTimer();
                        publish({ phase: 'done', text: 'Could not check whether the run finished. The Ingestion Runs history shows any batches it saved.', tone: 'danger' });
                    }
                } finally {
                    busy = false;
                }
            };
            timer = setTimer(tick, pollMs);
        },

        // The Admin is looking at the Ingestion Runs window (open, and this browser tab is in front), or is not.
        setViewing(viewing) {
            publish({ ...snapshot, viewing });
        },
        // The Admin clicked the finished card: the Clients page should open the Ingestion Runs window, then say it has done so.
        requestOpen() {
            publish({ ...snapshot, openRequested: true });
        },
        consumeOpen() {
            publish({ ...snapshot, openRequested: false });
        },

        // The Admin closed the result, or signed out.
        reset() {
            stopTimer();
            publish({ phase: 'idle', text: '', tone: 'neutral' });
        }
    };
}

/**
 * Tells the Ingestion Runs window when the run being followed has changed what its history table shows, so that it reloads the
 * table then and only then. Every reload of the table is an audited read, so it is kept to what is useful:
 * - Opening the window is not a change. It starts from the run as it is: a run already in progress, or one left over from an
 *   earlier visit, is not a change, and the table the window has just asked for is already current.
 * - A run starting, or going back to idle (a new run clears the old one first, or the result is dismissed), shows nothing new:
 *   no batch has been saved yet.
 * - New batches are a change, and so is the end of a run that saved some.
 * - So is the end of a run whose checks all failed (a "danger" result with no batches): the history may still hold what the run
 *   saved, and the result message points there.
 * @param {{ batches: number, phase: string, tone?: string }} run  the run as the window opens
 * @returns {(run: { batches: number, phase: string, tone?: string }) => boolean}  call it with the run each time it may have changed
 */
export function createRunReloadGate(run) {
    let last = { batches: run.batches, phase: run.phase };
    return (next) => {
        const newBatches = next.batches !== last.batches && next.batches > 0;
        const ended = next.phase !== last.phase && next.phase === 'done' && (next.batches > 0 || next.tone === 'danger');
        last = { batches: next.batches, phase: next.phase };
        return newBatches || ended;
    };
}

// The one watcher the app uses.
export const ingestionRun = createRunWatcher();
