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
        status: api.status,
        // Only the Admin list carries the account's currency; elsewhere the page takes it from the client's accounts.
        currency: typeof api.currency === 'string' ? api.currency : null
    };
}

// One transaction in full, for the detail window: the list fields plus the batch, the file it came from
// and when it was saved. A field the API leaves out is null, never invented.
export function mapTransactionDetail(api) {
    const text = value => (value === undefined || value === null || value === '' ? null : String(value));
    return {
        ...mapTransaction(api),
        batchId: text(api.batchId),
        sourceFile: text(api.sourceFile),
        ingestedAt: text(api.ingestedAt)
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

// ---- One client's Transactions tab (Agent): totals and a weekly chart over the last days ----

const MAX_SUMMARY_DAYS = 90;

// Only the account narrows the summary. The type and status filters belong to the table below it.
export function summaryQuery({ days = 30, accountId } = {}) {
    const query = new URLSearchParams({ days: String(positiveInt(days, 30, MAX_SUMMARY_DAYS)) });
    if (isUuid(accountId)) query.set('accountId', accountId.trim().toLowerCase());
    return query.toString();
}

export function mapSummary(api) {
    return {
        days: api?.days ?? 30,
        totalDeposits: api?.totalDeposits ?? '0.00',
        totalWithdrawals: api?.totalWithdrawals ?? '0.00',
        netFlow: api?.netFlow ?? '0.00',
        daily: Array.isArray(api?.daily)
            ? api.daily.map(d => ({ date: d.date, deposits: d.deposits, withdrawals: d.withdrawals }))
            : []
    };
}

// The chart groups the days into weeks, the first week starting on the first day of the window, so the last
// week can be shorter. Bars are drawn from numbers, which is fine for a picture. The text totals stay strings.
export function weeklyBuckets(daily) {
    const list = Array.isArray(daily) ? daily : [];
    const buckets = [];
    for (let i = 0; i < list.length; i += 7) {
        const week = list.slice(i, i + 7);
        buckets.push({
            fromDate: week[0].date,
            toDate: week[week.length - 1].date,
            deposits: week.reduce((sum, d) => sum + Number(d.deposits), 0),
            withdrawals: week.reduce((sum, d) => sum + Number(d.withdrawals), 0)
        });
    }
    return buckets;
}

// The top of the chart's scale: the next "round" number above the largest bar (1, 2, 5 or 10 times a power of 10).
export function niceCeil(value) {
    if (!(value > 0)) return 1;
    const power = 10 ** Math.floor(Math.log10(value));
    const m = value / power;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * power;
}

export function axisLabel(n) {
    const abs = Math.abs(n);
    return abs >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : abs >= 1e3 ? `${(n / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k` : n.toFixed(0);
}

// "-12.30" -> "−12.30", "5.00" -> "+5.00", "0.00" -> "0.00". The amount stays text.
export function signedAmount(amount) {
    const text = String(amount);
    if (/^-?0+(\.0+)?$/.test(text)) return formatAmount('0.00');
    return text.startsWith('-') ? `−${formatAmount(text.slice(1))}` : `+${formatAmount(text)}`;
}
