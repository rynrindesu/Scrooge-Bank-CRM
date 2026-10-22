// Keep only a submission key and hash in tab storage, never form values/files/tokens.
const storageKey = agentId => `crm.client-creation.${agentId}`;

export function pendingCreation(agentId) {
    const raw = sessionStorage.getItem(storageKey(agentId));
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (typeof record.key !== 'string' || typeof record.fingerprint !== 'string') {
        throw new Error('The saved submission cannot be read. Check your client list before clearing it.');
    }
    return record;
}

export async function prepareCreation(agentId, input, file) {
    if (!file) throw new Error('Select an identity document.');
    const sorted = Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)));
    const parts = [JSON.stringify(sorted), await file.arrayBuffer()];
    const bytes = await new Blob(parts).arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const previous = pendingCreation(agentId);
    if (previous && previous.fingerprint !== fingerprint) {
        throw new Error('A previous submission is unresolved. Retry its original details and attachment, or check your client list before clearing the saved submission.');
    }
    const record = previous || { key: crypto.randomUUID(), fingerprint };
    sessionStorage.setItem(storageKey(agentId), JSON.stringify(record));
    return record.key;
}

export function clearCreation(agentId, key) {
    // A late request must not remove a newer submission's recovery record.
    if (pendingCreation(agentId)?.key === key) sessionStorage.removeItem(storageKey(agentId));
}
