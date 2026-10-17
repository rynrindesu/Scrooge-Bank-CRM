// Turns the admin transactions API response into the shape the Transactions screen uses, and builds the list
// query. Pure functions only: no network, no storage, no tokens.
const STATUSES = ['Completed', 'Pending', 'Failed'];
const TYPES = ['Deposit', 'Withdrawal'];
const MAX_PAGE_SIZE = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function positiveInt(value, fallback, max = Infinity) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback;
}

export const isUuid = value => typeof value === 'string' && UUID.test(value.trim());

// Date inputs describe Singapore calendar days (the days the transaction files are cut on), so the API
// receives the UTC timestamps for the start and the end (inclusive) of the selected Singapore days.
// A value that is not a date is left out.
function singaporeDayBoundary(value, endOfDay) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00'}+08:00`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// A filter the API would refuse (an ID that is not a UUID, a value outside the allowed ones) is left out.
export function transactionsQuery({ status, transactionType, clientId, accountId, from, to, page = 1, pageSize = 20 } = {}) {
    const query = new URLSearchParams({
        page: String(positiveInt(page, 1)),
        pageSize: String(positiveInt(pageSize, 20, MAX_PAGE_SIZE))
    });
    if (STATUSES.includes(status)) query.set('status', status);
    if (TYPES.includes(transactionType)) query.set('transactionType', transactionType);
    if (isUuid(clientId)) query.set('clientId', clientId.trim().toLowerCase());
    if (isUuid(accountId)) query.set('accountId', accountId.trim().toLowerCase());
    const start = singaporeDayBoundary(from, false);
    const end = singaporeDayBoundary(to, true);
    if (start) query.set('from', start);
    if (end) query.set('to', end);
    return query.toString();
}

export function mapTransaction(api) {
    return {
        transactionId: api.transactionId,
        clientId: api.clientId,
        accountId: api.accountId,
        type: api.transactionType,
        amount: api.amount,
        date: api.date,
        status: api.status
    };
}

export function mapTransactionPage(api) {
    return {
        items: Array.isArray(api?.items) ? api.items.map(mapTransaction) : [],
        page: api?.page ?? 1,
        pageSize: api?.pageSize ?? 20,
        totalItems: api?.totalItems ?? 0
    };
}

// "1500.00" -> "1,500.00". The amount stays text, so money is never turned into a float.
export function formatAmount(amount) {
    const match = /^(\d+)(\.\d+)?$/.exec(String(amount));
    if (!match) return String(amount);
    return `${match[1].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${match[2] ?? ''}`;
}
