"use strict";

/**
 * Utilities for selecting and identifying transaction CSV files from SFTP.
 *
 * Validates filenames against the expected format (transactions_YYYYMMDD.csv),
 * filters out unrelated files, and sorts valid files from oldest to newest.
 *
 * Contains only helper functions; does not connect to SFTP or access the database.
 */

// transactions_YYYYMMDD.csv. The strict pattern also keeps "/" and ".." out of file names.
const FILE_NAME = /^transactions_(\d{4})(\d{2})(\d{2})\.csv$/;

/**
 * "transactions_20261004.csv" -> "2026-10-04"; null if the name doesn't match
 * or the date doesn't exist (e.g. 20260230).
 */
function fileDateFromName(name) {
    const match = FILE_NAME.exec(name);
    if (!match) return null;
    const [, year, month, day] = match;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const isRealDate =
        date.getUTCFullYear() === Number(year) &&
        date.getUTCMonth() === Number(month) - 1 &&
        date.getUTCDate() === Number(day);
    return isRealDate ? `${year}-${month}-${day}` : null;
}

/**
 * From an SFTP directory listing, keep the regular files that are named like transaction
 * files and order them oldest first by the date in the name (not by modification time, which
 * changes if a file is re-uploaded). If a day's run was missed, its file is simply still
 * here, so the next run picks it up.
 *
 * @param {Array<{ name: string, type: string }>} entries  as returned by ssh2-sftp-client list()
 * @returns {Array<{ name: string, fileDate: string }>}  fileDate is YYYY-MM-DD (the Singapore date the file covers)
 */
function selectTransactionFiles(entries) {
    return entries
        .filter((entry) => entry && entry.type === "-") // "-" is a regular file
        .map((entry) => ({ name: entry.name, fileDate: fileDateFromName(entry.name) }))
        .filter((file) => file.fileDate !== null)
        .sort((a, b) => (a.fileDate < b.fileDate ? -1 : a.fileDate > b.fileDate ? 1 : 0));
}

/**
 * From an SFTP directory listing, the regular files that are NOT transaction files: any other name,
 * or a transactions_ name with a date that does not exist. They are never downloaded or ingested.
 * A name ending in .tmp is a file the server is still writing (it is renamed when complete), so it
 * is not reported. Directories and links are not files and are left out. Sorted by name.
 *
 * @param {Array<{ name: string, type: string }>} entries  as returned by ssh2-sftp-client list()
 * @returns {Array<{ name: string }>}
 */
function selectUnsupportedFiles(entries) {
    return entries
        .filter((entry) => entry && entry.type === "-" && typeof entry.name === "string")
        .filter((entry) => fileDateFromName(entry.name) === null)
        .filter((entry) => !/\.tmp$/i.test(entry.name))
        .map((entry) => ({ name: entry.name }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

module.exports = { fileDateFromName, selectTransactionFiles, selectUnsupportedFiles };
