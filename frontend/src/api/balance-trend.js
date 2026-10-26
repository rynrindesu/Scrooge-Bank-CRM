// Turns an account's current balance and its daily deposit and withdrawal totals into the points of the balance
// trend shown in the Account Details window. Balances are never stored, so the past is rebuilt backwards from today:
//   the balance at the end of a day = the current balance minus the net flow of every later day.
// The daily totals come from transaction-service's summary (Completed transactions only, one entry for every
// Singapore day of the window, oldest first). Money is added and subtracted as whole cents, never as floating point.

const DECIMAL = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function toCents(value) {
    const match = typeof value === 'string' && DECIMAL.exec(value.trim());
    if (!match) return null;
    const [, sign, units, fraction = ''] = match;
    const cents = BigInt(units) * 100n + BigInt(fraction.padEnd(2, '0'));
    return sign ? -cents : cents;
}

function fromCents(cents) {
    const sign = cents < 0n ? '-' : '';
    const absolute = cents < 0n ? -cents : cents;
    return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

const sgDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' });

/** A timestamp as a Singapore calendar day, "YYYY-MM-DD", or null when it is not a date. */
function singaporeDay(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? sgDay.format(new Date(time)) : null;
}

/**
 * @param {{ balance: string | null, daily: { date: string, deposits: string, withdrawals: string }[], openedAt?: string }} input
 * @returns {{ points: { date: string, balance: string }[], change: string } | null}
 *   `points` is the balance at the end of each day, oldest first, starting no earlier than the day the account was
 *   opened. `change` is the net flow over those days. Null when a trend cannot be drawn honestly: no balance, no
 *   days, or any amount that is not a decimal. A partly wrong picture would be worse than none.
 */
export function buildBalanceTrend({ balance, daily, openedAt } = {}) {
    const current = toCents(balance);
    if (current === null || !Array.isArray(daily) || daily.length === 0) return null;

    const days = [];
    for (const entry of daily) {
        const deposits = toCents(entry?.deposits);
        const withdrawals = toCents(entry?.withdrawals);
        if (typeof entry?.date !== 'string' || !DAY.test(entry.date) || deposits === null || withdrawals === null) return null;
        days.push({ date: entry.date, net: deposits - withdrawals });
    }

    // End-of-day balances, working back from today's balance.
    const ends = new Array(days.length);
    let running = current;
    for (let i = days.length - 1; i >= 0; i -= 1) {
        ends[i] = running;
        running -= days[i].net;
    }

    // Days before the account existed have no balance, so they are left out. YYYY-MM-DD strings sort as dates.
    const opened = openedAt ? singaporeDay(openedAt) : null;
    const first = opened ? days.findIndex(day => day.date >= opened) : 0;
    if (first === -1) return null;

    const shown = days.slice(first);
    return {
        points: shown.map((day, i) => ({ date: day.date, balance: fromCents(ends[first + i]) })),
        change: fromCents(shown.reduce((sum, day) => sum + day.net, 0n))
    };
}
