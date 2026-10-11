// Save the exact request before sending it so an interrupted response can be
// retried with the same idempotency key, including after a page reload.
export const creationStorageKey = (actorId, role = 'Admin') => `crm.${role.toLowerCase()}-creation.${actorId}`;
export function loadCreation(storage, actorId, role = 'Admin') {
    const raw = storage.getItem(creationStorageKey(actorId, role));
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (typeof draft.key !== 'string' || draft.input?.role !== role ||
        !['firstName', 'lastName', 'email'].every(key => typeof draft.input[key] === 'string') ||
        (draft.jobId !== undefined && typeof draft.jobId !== 'string'))
        throw new Error('The saved invitation could not be read. Contact the project team before submitting it again.');
    return draft;
}
export function saveCreation(storage, actorId, draft) {
    storage.setItem(creationStorageKey(actorId, draft.input.role), JSON.stringify(draft));
}
export function clearCreation(storage, actorId, role = 'Admin') {
    storage.removeItem(creationStorageKey(actorId, role));
}
export async function advanceCreation(api, draft) {
    const result = draft.jobId
        ? await api.operation(draft.jobId)
        : await api.createUser(draft.input, draft.key);
    if (result.userId) return { user: result };
    if (result.status === 'Complete' && result.user?.userId) return { user: result.user };
    if (result.status === 'Pending' && result.jobId)
        return { draft: { ...draft, jobId: result.jobId } };
    throw new Error('The account status could not be confirmed. Retry this request to check it.');
}
// Only definitive validation/duplicate rejections permit changing the request.
// Timeouts and server errors may have happened after the job was committed.
export const canCorrectCreation = (error, draft) => !draft.jobId &&
    ['VALIDATION_FAILED', 'DUPLICATE'].includes(error.code);
