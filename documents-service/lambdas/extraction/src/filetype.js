"use strict";
/**
 * Identifies an upload from its first bytes (not its file name or Content-Type,
 * which the uploader controls). Supported: JPEG, PNG and single-page PDF.
 */

function detectFileType(bytes) {
    if (!bytes || bytes.length < 4) return null;
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
    if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
    return null;
}

/** Counts page objects ("/Type /Page", not "/Pages") in a PDF. */
function pdfPageCount(bytes) {
    const matches = bytes.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g);
    return matches ? matches.length : 0;
}

module.exports = { detectFileType, pdfPageCount };
