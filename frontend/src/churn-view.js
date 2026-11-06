// Display rules for churn risk (Feature 4, IDT-78 to IDT-81), kept out of the components so they
// can be tested. Scores come from scoring-service as the model's probability (0 to 1); they are
// shown as a whole number out of 100, never as a percentage.

const LEVEL_TONE = { High: 'danger', Med: 'amber', Low: 'signal', Unscored: 'neutral' };

/** Badge tone for a risk level. */
export function riskTone(level) {
    return LEVEL_TONE[level] || 'neutral';
}

/**
 * Labels for the two "no score" states (P11-02). They are easy to mix up, so both are named by
 * their cause, and every page takes the wording from here.
 *   Unscored (riskLevel)  scoring ran but had nothing to score: no active accounts, or an account
 *                         under 30 days old with no transactions (the scoring Lambda's grace period)
 *   no score row          scoring has not run for this client yet
 * The API value stays 'Unscored'; only the text shown changes.
 */
export const UNSCORED_LABEL = 'No activity';
export const UNSCORED_HINT = 'No active accounts, or a new account (under 30 days) with no transactions yet.';
export const PENDING_LABEL = 'Awaiting first score';
export const PENDING_HINT = 'Not included in a scoring run yet. Scores are calculated nightly, or when an Admin recalculates.';

/** "Medium" for Med, "No activity" for Unscored; High and Low read as they are. */
export function riskLabel(level) {
    if (level === 'Med') return 'Medium';
    if (level === 'Unscored') return UNSCORED_LABEL;
    return level;
}

/** 0.8123 -> "81". Unscored (null) shows a dash. */
export function scoreText(riskScore) {
    return riskScore === null || riskScore === undefined ? '—' : String(Math.round(Number(riskScore) * 100));
}

/** "Based on 2 active accounts" / "Based on 1 active account" / "No active accounts". */
export function basedOnText(count) {
    if (!count) return 'No active accounts';
    return `Based on ${count} active account${count === 1 ? '' : 's'}`;
}

/** Date and time in Singapore, e.g. "24 Oct 2026, 03:00". */
export function formatSgt(iso, { time = true } = {}) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('en-GB', {
        day: '2-digit', month: 'short', year: 'numeric',
        ...(time ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
        timeZone: 'Asia/Singapore',
    });
}

/** What the risk card says when there is no reasoning to show. */
export function noReasoningText(score) {
    if (!score) return `${PENDING_LABEL}.`;
    if (score.riskLevel === 'Unscored') return `${UNSCORED_LABEL}: ${UNSCORED_HINT.charAt(0).toLowerCase()}${UNSCORED_HINT.slice(1)}`;
    if (score.riskLevel !== 'High') return 'Reasoning is only generated for High risk.';
    return 'No reasoning saved for this score.';
}

/** A client's name, from client-service's list rows. */
export function clientName(client, fallback) {
    if (!client) return fallback;
    return client.fullName || `${client.firstName ?? ''} ${client.lastName ?? ''}`.trim() || fallback;
}

/** An Agent's name from user-service, or their ID when the name is not known. */
export function agentName(agents, agentId) {
    return (agents && agents.get(agentId)) || agentId;
}

/** System tasks are the follow-up tasks the scoring Lambda creates for High-risk clients. */
export function isChurnTask(task) {
    return String(task?.source ?? '').toLowerCase() === 'system';
}

/** The title of a churn follow-up task in task lists and cards. */
export const CHURN_TASK_TITLE = 'Churn Risk Task';

/**
 * The one-line description of a churn task for lists and cards, e.g.
 * "Follow up on High churn risk (99/100)". The full notes (reasons, reasoning, suggested actions)
 * stay on the task and are shown in its details.
 */
export function churnTaskSummary(notes) {
    const match = /churn risk high \((\d{1,3})\/100\)/i.exec(String(notes ?? ''));
    return match ? `Follow up on High churn risk (${match[1]}/100)` : 'Follow up on High churn risk';
}

/**
 * The suggested actions written into a churn task's notes by the scoring Lambda
 * ("Suggested actions:" then one "- action" per line). These are exactly the suggestions of the
 * score the task was created for, which may be older than the client's current score.
 */
export function suggestionsFromNotes(notes) {
    const lines = String(notes ?? '').split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim().toLowerCase() === 'suggested actions:');
    if (start < 0) return [];
    const actions = [];
    for (const line of lines.slice(start + 1)) {
        const match = /^\s*-\s+(.+)$/.exec(line);
        if (!match) break;
        actions.push(match[1].trim());
    }
    return actions;
}

/**
 * Same rule as scoring-service: every suggestion ticked -> Yes, some -> Partly, only "something
 * else" -> No, nothing ticked -> null (optional, not recorded).
 */
export function matchedFrom(suggested, ticked, otherAction) {
    if (ticked.length === 0) return otherAction ? 'No' : null;
    return ticked.length === suggested.length && !otherAction ? 'Yes' : 'Partly';
}

const MATCH_LABEL = { Yes: 'Followed the suggestion', Partly: 'Partly followed', No: 'Different action' };

/** "Followed the suggestion" / "Partly followed" / "Different action" / "" when not recorded. */
export function matchedLabel(matched) {
    return MATCH_LABEL[matched] || '';
}

/** "Account Servicing · Phone · Resolved" for an action taken. */
export function actionSummary(action) {
    return [action.interactionType, action.channel, action.outcome].filter(Boolean).join(' · ');
}

const TASK_TONE = { Open: 'amber', 'In-progress': 'cyan', Done: 'signal' };

/**
 * The follow-up task's state for oversight. `status` comes from interaction-service (undefined when
 * it could not be read); a flag with no taskId has no task yet.
 */
export function taskState(taskId, status) {
    if (!taskId) return { label: 'No task yet', tone: 'neutral' };
    if (!status) return { label: 'Task status unavailable', tone: 'neutral' };
    return { label: status === 'Done' ? 'Task done' : `Task ${status.toLowerCase()}`, tone: TASK_TONE[status] || 'neutral' };
}

/** Counts for the Admin coverage strip, from the flagged list and the tasks' statuses. */
export function coverage(flagged, statuses) {
    const items = flagged?.items ?? [];
    const summary = flagged?.summary ?? { flagged: 0, withTask: 0, actioned: 0, awaitingAction: 0 };
    const states = items.filter((f) => f.taskId).map((f) => statuses.get(f.taskId));
    return {
        flagged: summary.flagged,
        open: states.filter((s) => s === 'Open').length,
        inProgress: states.filter((s) => s === 'In-progress').length,
        done: states.filter((s) => s === 'Done').length,
        noTask: summary.flagged - summary.withTask,
        awaitingAction: summary.awaitingAction,
    };
}

/**
 * The clients at one risk level (IDT-79), highest score first. `level` is a riskLevel, or 'none'
 * for clients with no score yet; `risks` maps clientId -> current score.
 */
export function clientsAtRisk(clients, risks, level) {
    const score = (c) => risks?.get(c.clientId)?.riskScore ?? -1;
    return clients
        .filter((c) => (level === 'none' ? !risks?.has(c.clientId) : risks?.get(c.clientId)?.riskLevel === level))
        .sort((a, b) => score(b) - score(a));
}
