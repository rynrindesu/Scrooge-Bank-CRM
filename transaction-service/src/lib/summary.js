'use strict';
/**
 * Pure helpers for the client transaction summary: the Singapore-day window and the money sums.
 * No database and no clock of its own, so tests can pin both.
 *
 * Days are Singapore days (UTC+8, no daylight saving), the same days the transaction files are cut on.
 * Money is added as whole cents in BigInt and written back as a decimal string, never as a float.
 */

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');
const dateKey = (utcMidnight) => `${utcMidnight.getUTCFullYear()}-${pad(utcMidnight.getUTCMonth() + 1)}-${pad(utcMidnight.getUTCDate())}`;

/**
 * The last `days` Singapore days up to and including today.
 * `from` is the start of the first day and `to` the last millisecond of today, both as UTC instants.
 * `dates` lists every day in the window as "YYYY-MM-DD", oldest first.
 */
function singaporeWindow(now, days) {
  // Shifting by +8h makes the UTC calendar fields read as the Singapore calendar.
  const local = new Date(now.getTime() + SGT_OFFSET_MS);
  const todayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const firstStart = todayStart - (days - 1) * DAY_MS;
  const dates = Array.from({ length: days }, (_, i) => dateKey(new Date(firstStart + i * DAY_MS)));
  return {
    from: new Date(firstStart - SGT_OFFSET_MS),
    to: new Date(todayStart + DAY_MS - 1 - SGT_OFFSET_MS),
    dates,
  };
}

/** "1234.50" -> 123450n. Amounts come from numeric(15,2), so they always have exactly 2 decimals. */
function toCents(amount) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (!match) throw new Error('not a money amount');
  const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0') || '0');
  return match[1] ? -cents : cents;
}

/** 123450n -> "1234.50", -5n -> "-0.05" */
function fromCents(cents) {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

/**
 * @param {Array<{ day: string, transaction_type: string, total: string }>} rows  one row per Singapore day and type
 * @param {string[]} dates  every day of the window
 * Days with no transactions are included with "0.00", so the chart has no gaps.
 */
function buildSummary(rows, dates) {
  const perDay = new Map(dates.map((d) => [d, { deposits: 0n, withdrawals: 0n }]));
  for (const row of rows) {
    const day = perDay.get(row.day);
    if (!day) continue; // a day outside the window is never added
    const cents = toCents(row.total);
    if (row.transaction_type === 'Deposit') day.deposits += cents;
    else if (row.transaction_type === 'Withdrawal') day.withdrawals += cents;
  }
  let deposits = 0n;
  let withdrawals = 0n;
  const daily = dates.map((date) => {
    const day = perDay.get(date);
    deposits += day.deposits;
    withdrawals += day.withdrawals;
    return { date, deposits: fromCents(day.deposits), withdrawals: fromCents(day.withdrawals) };
  });
  return {
    totalDeposits: fromCents(deposits),
    totalWithdrawals: fromCents(withdrawals),
    netFlow: fromCents(deposits - withdrawals),
    daily,
  };
}

module.exports = { singaporeWindow, toCents, fromCents, buildSummary };
