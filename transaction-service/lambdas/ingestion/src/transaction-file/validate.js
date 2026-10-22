"use strict";

/**
 * Validate transaction records after csv.js parses the CSV file.
 *
 * Validation flow:
 * 1. csv.js parses the CSV into rows and columns.
 * 2. This file checks each row for:
 *    - Missing required fields.
 *    - Invalid UUIDs, transaction types, amounts, dates, or statuses.
 *    - Duplicate transaction IDs within the same CSV file.
 * 3. Valid records are added to accepted.
 *    Invalid records are added to rejected with their row numbers
 *    and reasons for rejection.
 * 4. external-checks.js then checks accepted records against
 *    PostgreSQL and the account lookup service.
 * 5. Records that pass all checks are ready for database insertion.
 *
 * This file only validates data. It does not access the database
 * or insert any transactions.
 */

const { COLUMNS } = require("./csv");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Exactly 2 decimals. At most 13 digits before the point because the column is numeric(15,2):
// a larger value would make the database insert fail and take the whole file down with it.
const AMOUNT = /^\d{1,13}\.\d{2}$/;
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

// A file's day is a Singapore day: transactions_20261015.csv holds the transactions from 15 Oct 00:00:00 to
// 23:59:59 Singapore time, which is 14 Oct 16:00:00Z to 15 Oct 15:59:59Z. The timestamps themselves stay UTC.
const SINGAPORE_TIME_ZONE = "Asia/Singapore";
const singaporeDateParts = new Intl.DateTimeFormat("en-US", {
    timeZone: SINGAPORE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});

const TRANSACTION_TYPES = ["Deposit", "Withdrawal"];
const STATUSES = ["Completed", "Pending", "Failed"];
const ID_COLUMNS = ["transactionId", "clientId", "accountId"];

/** Parse "2026-10-04T08:30:00Z" (optional fraction). Returns a Date, or null if it isn't a real UTC timestamp. */
function parseUtcTimestamp(value) {
    const match = TIMESTAMP.exec(value);
    if (!match) return null;
    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    const millis = match[7] ? Number(match[7].slice(0, 3).padEnd(3, "0")) : 0;
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
    // Date.UTC rolls impossible values over (Feb 30 -> Mar 2, hour 24 -> next day), so check it round-trips.
    const isReal =
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day &&
        date.getUTCHours() === hour &&
        date.getUTCMinutes() === minute &&
        date.getUTCSeconds() === second;
    return isReal ? date : null;
}

/** The Singapore calendar date of an instant, as "YYYY-MM-DD". */
function singaporeDate(date) {
    const parts = Object.fromEntries(singaporeDateParts.formatToParts(date).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function checkDate(value, { fileDate, now }, reasons) {
    const date = parseUtcTimestamp(value);
    if (!date) {
        reasons.push("date: must be a UTC timestamp like 2026-10-04T08:30:00Z");
        return null;
    }
    if (date.getTime() > now.getTime()) {
        reasons.push("date: must not be in the future");
    }
    // The file transactions_YYYYMMDD.csv may only hold transactions from that Singapore day.
    if (singaporeDate(date) !== fileDate) {
        reasons.push("date: must fall on the date in the file name (Singapore time)");
    }
    return date;
}

function checkAmount(value, reasons) {
    if (!AMOUNT.test(value)) {
        reasons.push(
            "amount: must be a positive decimal with exactly 2 decimal places and at most 13 digits before the point",
        );
    } else if (!/[1-9]/.test(value)) {
        reasons.push("amount: must be greater than zero");
    }
}

/** Validate one row. Returns { record } when valid, otherwise { transactionId, accountId, reasons }. */
function validateRow(fields, context, seenIds) {
    const reasons = [];

    for (const column of COLUMNS) {
        if (fields[column] === "") reasons.push(`${column}: is required`);
    }
    // A blank value was already reported as missing; only check the non-blank ones.
    const present = (column) => fields[column] !== "";

    for (const column of ID_COLUMNS) {
        if (present(column) && !UUID.test(fields[column])) {
            reasons.push(`${column}: must be a valid UUID`);
        }
    }
    if (present("transactionType") && !TRANSACTION_TYPES.includes(fields.transactionType)) {
        reasons.push(`transactionType: must be ${TRANSACTION_TYPES.join(" or ")}`);
    }
    if (present("amount")) checkAmount(fields.amount, reasons);
    const date = present("date") ? checkDate(fields.date, context, reasons) : null;
    if (present("status") && !STATUSES.includes(fields.status)) {
        reasons.push("status: must be Completed, Pending or Failed");
    }

    // Duplicate transactionId within the file. Any earlier occurrence counts, even a rejected one.
    const transactionId = UUID.test(fields.transactionId) ? fields.transactionId.toLowerCase() : null;
    if (transactionId) {
        if (seenIds.has(transactionId)) reasons.push("transactionId: appears earlier in this file");
        seenIds.add(transactionId);
    }

    // Like transactionId, the accountId of a rejected row is kept only when it is a real UUID, so text from
    // the file that is not an ID is never stored or shown.
    const accountId = UUID.test(fields.accountId) ? fields.accountId.toLowerCase() : null;
    if (reasons.length > 0) return { transactionId, accountId, reasons };
    return {
        record: {
            transactionId,
            clientId: fields.clientId.toLowerCase(),
            accountId: fields.accountId.toLowerCase(),
            transactionType: fields.transactionType,
            amount: fields.amount, // kept as text: money is never a float
            date: date.toISOString(),
            status: fields.status,
        },
    };
}

/**
 * @param {Array<{ rowNumber: number, fieldCount: number, fields: object|null }>} rows  from parseTransactionCsv
 * @param {{ fileDate: string, now: Date }} context  fileDate is the YYYY-MM-DD from the file name
 * @returns {{ recordsProcessed: number,
 *             accepted: Array<object>,
 *             rejected: Array<{ row: number, transactionId: string|null, accountId: string|null, reasons: string[] }> }}
 *   `rejected` is the shape stored in ingestion_batch.rejection_details.
 *
 * Validate all rows in the CSV file.
 *
 * Accepted records include rowNumber so later checks can report
 * the original CSV row if a transaction is rejected.
 *
 * Returns the total number of rows processed, accepted records,
 * and rejected records with their reasons.

 */
function validateRecords(rows, context) {
    const seenIds = new Set();
    const accepted = [];
    const rejected = [];

    for (const { rowNumber, fieldCount, fields } of rows) {
        if (fields === null) {
            rejected.push({
                row: rowNumber,
                transactionId: null,
                accountId: null,
                reasons: [`row: expected ${COLUMNS.length} fields but found ${fieldCount}`],
            });
            continue;
        }
        const result = validateRow(fields, context, seenIds);
        if (result.record) {
            accepted.push({ ...result.record, rowNumber });
        } else {
            rejected.push({
                row: rowNumber,
                transactionId: result.transactionId,
                accountId: result.accountId,
                reasons: result.reasons,
            });
        }
    }
    return { recordsProcessed: rows.length, accepted, rejected };
}

// List only the fields that belong to a Transaction record.
// Internal fields such as rowNumber should not be saved to the database.
const TRANSACTION_FIELDS = [
    "transactionId",
    "clientId",
    "accountId",
    "transactionType",
    "amount",
    "date",
    "status",
];

/**
 * Return a new object containing only the Transaction fields.
 * This removes internal fields like rowNumber before database insertion.
 */
function toTransactionFields(record) {
    return Object.fromEntries(TRANSACTION_FIELDS.map((field) => [field, record[field]]));
}

module.exports = { validateRecords, parseUtcTimestamp, singaporeDate, toTransactionFields, TRANSACTION_FIELDS };
