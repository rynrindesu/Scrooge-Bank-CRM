// Which lists on the client page reload after a Retry or a save. Each list has its own counter, and a list reloads when
// its counter goes up. A change refreshes every list the server can change as a result (see interaction-service/src/app.js):
// a task marked Done can resolve its interaction, a saved interaction can add a follow-up task and update a goal's progress.
/** @typedef {'goals' | 'interactions' | 'tasks'} Resource */
/** @typedef {Record<Resource, number>} Revisions */

/** @returns {Revisions} */
export const initialRevisions = () => ({ goals: 0, interactions: 0, tasks: 0 });

/** @type {Readonly<Record<'taskStatus' | 'complaintStatus' | 'goal' | 'interaction' | 'task', readonly Resource[]>>} */
export const REFRESH_AFTER = Object.freeze({
    taskStatus: ['interactions', 'tasks'],
    complaintStatus: ['interactions', 'tasks'],
    goal: ['goals', 'interactions'],
    interaction: ['goals', 'interactions', 'tasks'],
    task: ['tasks']
});

/**
 * @param {Revisions} current
 * @param {readonly Resource[]} resources
 * @returns {Revisions}
 */
export function bumpRevisions(current, resources) {
    const next = { ...current };
    for (const resource of resources) next[resource] += 1;
    return next;
}
