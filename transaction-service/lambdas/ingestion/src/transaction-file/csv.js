"use strict";

/**
 * Parses downloaded transaction CSV files into structured rows.
 *
 * Validates UTF-8 encoding, CSV structure, and the required column headers.
 * Malformed files are rejected, while rows with incorrect field counts are
 * passed to validate.js for individual rejection.
 *
 * Transaction field values are validated separately in validate.js.
 */

const { parse } = require("csv-parse/sync");
const { InvalidFileError } = require("../errors");

// The columns the mock core-banking server must produce (see the Jira "Transaction file format").
const COLUMNS = Object.freeze([
    "transactionId",
    "clientId",
    "accountId",
    "transactionType",
    "amount",
    "date",
    "status",
]);

function decodeUtf8(content) {
    try {
        // fatal: reject invalid UTF-8 instead of silently replacing bytes. A leading BOM is dropped.
        return new TextDecoder("utf-8", { fatal: true }).decode(content);
    } catch (cause) {
        throw new InvalidFileError("encoding", "The file is not valid UTF-8", cause);
    }
}

function parseCells(text) {
    try {
        return parse(text, {
            // Rows with too few or too many fields are rejected one by one in validate.js
            // instead of failing the whole file.
            relax_column_count: true,
            skip_empty_lines: true,
        });
    } catch (cause) {
        // Structural problems, e.g. a quote that is never closed.
        throw new InvalidFileError("malformed", "The file is not a well-formed CSV", cause);
    }
}

/**
 * The header must contain exactly the required columns, spelled exactly (case-sensitive), in
 * any order. A missing, extra, misspelled or repeated column means the file is not in the
 * agreed format. Returns the position of each column.
 */
function mapHeader(headerCells) {
    const names = headerCells.map((cell) => cell.trim());
    const missing = COLUMNS.filter((column) => !names.includes(column));
    const unexpected = names.filter((name) => !COLUMNS.includes(name));
    const repeated = names.filter((name, index) => names.indexOf(name) !== index);

    if (missing.length || unexpected.length || repeated.length) {
        const err = new InvalidFileError(
            "header",
            `The header must contain exactly these columns: ${COLUMNS.join(", ")}`,
        );
        // Counts only: header text comes from the file, so it is not echoed.
        err.details = {
            missing,
            unexpectedCount: unexpected.length,
            repeatedCount: repeated.length,
        };
        throw err;
    }
    return Object.fromEntries(COLUMNS.map((column) => [column, names.indexOf(column)]));
}

/**
 * @param {Buffer} content  the downloaded file
 * @returns {{ rows: Array<{ rowNumber: number, fieldCount: number, fields: object|null }> }}
 *   rowNumber counts data rows from 1 (the header isn't counted). `fields` maps each column name
 *   to its trimmed text, or is null when the row doesn't have exactly one field per column.
 * @throws {InvalidFileError} empty | encoding | malformed | header
 */
function parseTransactionCsv(content) {
    if (!content || content.length === 0) {
        throw new InvalidFileError("empty", "The file is empty");
    }

    const cells = parseCells(decodeUtf8(content));
    if (cells.length === 0) {
        throw new InvalidFileError("empty", "The file has no header row");
    }

    const [headerCells, ...dataCells] = cells;
    const position = mapHeader(headerCells);

    const rows = dataCells.map((row, index) => ({
        rowNumber: index + 1,
        fieldCount: row.length,
        fields:
            row.length === COLUMNS.length
                ? Object.fromEntries(
                      COLUMNS.map((column) => [column, row[position[column]].trim()]),
                  )
                : null,
    }));
    return { rows };
}

module.exports = { parseTransactionCsv, COLUMNS };
