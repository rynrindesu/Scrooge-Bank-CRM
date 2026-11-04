import * as scoringApi from './api/scoring.js';
import * as clientsApi from './api/clients.js';

export const POLL_DELAYS_MS = [5000, 10000, 20000, 30000];
export const POLL_WINDOW_MS = 120000;
export const canRecalculate = actor => ['admin', 'root_admin'].includes(actor?.role);

/** @typedef {{ clientId: string, fullName: string, assignedAgentId: string, status: string }} RiskClient */
/** @typedef {{ clientId: string, assignedAgentId: string, riskScore: number | null,
 * riskLevel: 'Low' | 'Med' | 'High' | 'Unscored', basedOnAccountCount: number,
 * reasons: string[], suggestedActions: string[], modelVersion: string, calculatedAt: string,
 * reasoningGeneratedAt?: string | null, reasoning?: string | null, taskId?: string | null }} SavedScore */
/** @typedef {{ clientId: string | null, total: number, remaining: number }} ScoreWatch */
/** @typedef {{ clients: RiskClient[], scores: SavedScore[], loading: boolean, refreshing: boolean,
 * submitting: boolean, ready: boolean, watch: ScoreWatch | null, notice: string, error: string }} RiskSnapshot */

// Both services cap pages at 100. Never mistake the first page for the whole portfolio.
export async function allPages(load, signal) {
    const items = new Map();
    for (let page = 1; ; page += 1) {
        signal.throwIfAborted();
        const result = await load({ page, pageSize: 100, signal });
        signal.throwIfAborted();
        if (!Array.isArray(result?.items) || result.page !== page || !Number.isInteger(result.pageSize)
            || result.pageSize < 1 || !Number.isInteger(result.totalItems) || result.totalItems < 0) {
            throw new Error('The service returned an invalid page.');
        }
        for (const item of result.items) items.set(item.clientId, item);
        if (page * result.pageSize >= result.totalItems) return [...items.values()];
        if (!result.items.length) throw new Error('The list changed while loading. Refresh to try again.');
    }
}

function failure(error) {
    if (error?.status === 401) return 'Your session was rejected. Sign in again to continue.';
    if (error?.status === 403) return 'Your account cannot perform this action.';
    return error?.message || 'The service could not be reached.';
}

/**
 * Owns one signed-in RiskPage's requests. No timers run before a confirmed queue response.
 * Dependencies are injectable so polling, cancellation and late responses can be checked offline.
 * @param {{ actor: {id: string, role: string}, api?: typeof scoringApi, clientApi?: typeof clientsApi,
 * onChange?: (state: RiskSnapshot) => void, visibility?: Document,
 * clock?: { now: () => number, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout } }} options
 */
export function createRiskController({ actor, api = scoringApi, clientApi = clientsApi,
    onChange = () => {}, visibility = globalThis.document,
    clock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) } }) {
    /** @type {RiskSnapshot} */
    let state = { clients: [], scores: [], loading: true, refreshing: false, submitting: false,
        ready: false, watch: null, notice: '', error: '' };
    let disposed = false;
    let readController = null;
    let submitController = null;
    let readPromise = null;
    let pollTimer = null;
    let deadlineTimer = null;
    let watch = null;

    function emit(patch) {
        if (disposed) return;
        state = { ...state, ...patch };
        onChange(state);
    }
    function clearPollTimer() {
        clock.clearTimeout(pollTimer);
        pollTimer = null;
    }
    function stopWatching(notice) {
        clearPollTimer();
        clock.clearTimeout(deadlineTimer);
        watch = null;
        emit({ watch: null, notice });
    }
    function timedOut() {
        if (!watch) return;
        readController?.abort();
        stopWatching('Automatic checking stopped after two minutes. Processing may continue; use Refresh scores to check again.');
    }
    function observe(scores) {
        if (!watch) return;
        for (const score of scores) {
            const baseline = watch.baseline.get(score.clientId);
            if (watch.pending.has(score.clientId) && Number.isFinite(Date.parse(score.calculatedAt))
                && (baseline === null || Date.parse(score.calculatedAt) > baseline)) {
                watch.pending.delete(score.clientId);
            }
        }
        const updated = watch.total - watch.pending.size;
        if (!watch.pending.size) {
            stopWatching(watch.clientId
                ? 'Score updated. Automatic checking stopped.'
                : 'Scores updated for every tracked client. Automatic checking stopped; batch completion is not confirmed.');
        } else {
            emit({ watch: { clientId: watch.clientId, total: watch.total, remaining: watch.pending.size },
                notice: updated ? `Scores updated for ${updated} of ${watch.total} tracked clients. Checking for remaining updates…`
                    : 'Recalculation queued. Checking for saved score updates…' });
        }
    }
    function schedule() {
        clearPollTimer();
        if (!watch || disposed || visibility?.hidden || readPromise) return;
        const remaining = watch.deadline - clock.now();
        if (remaining <= 0) return timedOut();
        const delay = POLL_DELAYS_MS[Math.min(watch.attempt, POLL_DELAYS_MS.length - 1)];
        if (delay >= remaining) return; // The deadline timer stops the watch without another read.
        pollTimer = clock.setTimeout(() => {
            pollTimer = null;
            if (!watch || visibility?.hidden) return;
            watch.attempt += 1;
            void read(false, watch.clientId);
        }, delay);
    }

    function read(includeClients = true, singleId = null) {
        if (disposed) return Promise.resolve();
        if (readPromise) return readPromise; // Manual refresh and polling never overlap.
        const controller = new AbortController();
        readController = controller;
        emit({ refreshing: true, error: '' });
        readPromise = (async () => {
            try {
                let scores;
                let clients = state.clients;
                if (singleId && !includeClients) {
                    let score;
                    try { score = await api.getClientScore(singleId, { signal: controller.signal }); }
                    catch (error) { if (error.status !== 404) throw error; }
                    scores = score ? [...state.scores.filter(item => item.clientId !== singleId), score] : state.scores;
                } else {
                    const listScores = options => canRecalculate(actor) ? api.listAdminScores(options) : api.listAgentScores(actor.id, options);
                    const listClients = options => canRecalculate(actor)
                        ? clientApi.listAdminClients({ ...options, status: 'Active' }) : clientApi.listClients(options);
                    [scores, clients] = await Promise.all([
                        allPages(listScores, controller.signal),
                        includeClients ? allPages(listClients, controller.signal) : Promise.resolve(clients),
                    ]);
                }
                if (disposed || controller.signal.aborted) return;
                emit({ scores, clients: clients.filter(client => client.status === 'Active'), ready: true, error: '' });
                observe(scores);
            } catch (error) {
                if (disposed || controller.signal.aborted) return;
                controller.abort();
                emit({ error: `Unable to refresh scores. ${failure(error)}` });
                if (watch && [401, 403].includes(error.status)) {
                    stopWatching('Automatic checking stopped. Processing may continue; sign in with an authorized account to check scores.');
                }
            } finally {
                if (!disposed) {
                    readPromise = null;
                    readController = null;
                    emit({ loading: false, refreshing: false });
                    schedule();
                }
            }
        })();
        return readPromise;
    }

    /** @param {string | null} [clientId] */
    async function queue(clientId = null) {
        if (disposed || !canRecalculate(actor) || !state.ready || state.submitting || state.refreshing || watch) return;
        if (clientId && !state.clients.some(client => client.clientId === clientId && client.status === 'Active')) return;
        clearPollTimer();
        const targets = clientId ? [clientId] : state.clients.map(client => client.clientId);
        const timestamps = new Map(state.scores.map(score => [score.clientId, Date.parse(score.calculatedAt)]));
        const baseline = new Map(targets.map(id => [id, timestamps.get(id) ?? null]));
        const controller = new AbortController();
        submitController = controller;
        emit({ submitting: true, notice: '', error: '' });
        try {
            if (clientId) await api.recalculateClient(clientId, { signal: controller.signal });
            else await api.recalculateAll({ signal: controller.signal });
            if (disposed || controller.signal.aborted) return;
            if (!targets.length) {
                emit({ notice: 'Recalculation queued. No active clients were available to track. Use Refresh scores to check for results.' });
                return;
            }
            watch = { clientId, pending: new Set(targets), baseline, total: targets.length,
                deadline: clock.now() + POLL_WINDOW_MS, attempt: 0 };
            emit({ watch: { clientId, total: targets.length, remaining: targets.length },
                notice: 'Recalculation queued. Checking for saved score updates…' });
            deadlineTimer = clock.setTimeout(timedOut, POLL_WINDOW_MS);
            schedule();
        } catch (error) {
            if (!disposed && !controller.signal.aborted) emit({ error: `Recalculation could not be confirmed. ${failure(error)} Refresh scores before retrying.` });
        } finally {
            submitController = null;
            emit({ submitting: false });
        }
    }
    function visibilityChanged() {
        if (visibility.hidden) {
            clearPollTimer();
            if (watch) readController?.abort();
        } else schedule();
    }
    visibility?.addEventListener('visibilitychange', visibilityChanged);

    return {
        getSnapshot: () => state,
        refresh: () => read(),
        queue,
        dispose() {
            disposed = true;
            clearPollTimer();
            clock.clearTimeout(deadlineTimer);
            readController?.abort();
            submitController?.abort();
            visibility?.removeEventListener('visibilitychange', visibilityChanged);
        },
    };
}
