// Persist the exact non-personal account fields before sending. No tokens or balances.
import { normalizeAmount } from '../money.js';
const storageKey = (agentId, clientId) => `crm.account-creation.${agentId}.${clientId}`;
export function loadAccountCreation(agentId, clientId) {
    const raw = sessionStorage.getItem(storageKey(agentId, clientId));
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!/^[0-9a-f-]{36}$/i.test(draft?.key) ||
        !['Savings', 'Checking', 'Business'].includes(draft?.input?.type) ||
        !['SGD', 'USD', 'EUR', 'GBP'].includes(draft?.input?.currency) ||
        typeof draft?.input?.branchId !== 'string' || !/^[A-Z0-9][A-Z0-9-]{0,31}$/.test(draft.input.branchId) ||
        typeof draft?.input?.initialDeposit !== 'string' || !/^\d{1,13}\.\d{2}$/.test(draft.input.initialDeposit)) {
        throw new Error('The saved account submission cannot be read. Check with your administrator before submitting again.');
    }
    return draft;
}
export function prepareAccountCreation(agentId, clientId, input) {
    const normalized = { type: input.type, currency: input.currency, branchId: input.branchId.trim().toUpperCase(),
        initialDeposit: normalizeAmount(input.initialDeposit) };
    const previous = loadAccountCreation(agentId, clientId);
    if (previous && JSON.stringify(previous.input) !== JSON.stringify(normalized)) {
        throw new Error('Retry the saved account details before starting another submission.');
    }
    const draft = previous || { key: crypto.randomUUID(), input: normalized };
    sessionStorage.setItem(storageKey(agentId, clientId), JSON.stringify(draft));
    return draft;
}
export function clearAccountCreation(agentId, clientId, key) {
    if (loadAccountCreation(agentId, clientId)?.key === key) sessionStorage.removeItem(storageKey(agentId, clientId));
}
