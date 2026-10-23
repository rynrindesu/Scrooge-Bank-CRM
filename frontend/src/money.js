// Money arrives from the API as decimal strings and is never converted to a JS
// number: every helper here works on the string's digits.

const DECIMAL = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/** "84210.55", "SGD" -> "SGD 84,210.55"; "-150.25" -> "-SGD 150.25". */
export function formatMoney(value, currency) {
    const match = typeof value === 'string' && DECIMAL.exec(value.trim());
    if (!match) return `${currency} ${value}`;
    const [, sign, rawUnits, fraction = ''] = match;
    const units = rawUnits.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const cents = fraction.padEnd(2, '0');
    const negative = sign && /[1-9]/.test(rawUnits + cents);
    return `${negative ? '-' : ''}${currency} ${units}.${cents}`;
}

/** An initial deposit as typed ("1500", "1,500.5") -> "1500.50", or throws a safe message. */
export function normalizeAmount(value) {
    const trimmed = String(value ?? '').trim().replace(/,/g, '');
    const match = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(trimmed);
    if (!match) throw new Error('Enter an initial deposit of 0.00 or more, with up to 2 decimal places.');
    return `${match[1].replace(/^0+(?=\d)/, '')}.${(match[2] || '').padEnd(2, '0')}`;
}

const asOfFormat = new Intl.DateTimeFormat('en-SG', {
    timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric'
});

/** A timestamp as a Singapore calendar date, e.g. "25 Jan 2024". */
export function formatSgDate(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? asOfFormat.format(new Date(time)) : '—';
}

/**
 * "Balance as of 16 Oct 2026" for the accounts panel, using the earliest
 * balanceAsOf. Null (hide the line) when no account has a balance.
 */
export function balanceAsOfLabel(accounts) {
    const withBalance = accounts.filter(account => account.balance !== null && account.balance !== undefined);
    const times = withBalance.map(account => account.balanceAsOf)
        .filter(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
        .sort((a, b) => Date.parse(a) - Date.parse(b));
    return times.length ? `Balance as of ${formatSgDate(times[0])}` : null;
}
