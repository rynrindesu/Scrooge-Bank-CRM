"use strict";
/**
 * Textract DetectDocumentText, in one of two modes (TEXTRACT_MODE):
 *  - live:    calls Amazon Textract with the image bytes (used in AWS).
 *  - fixture: returns a saved response from fixtures/textract/<sha256 of the image>.json,
 *             so tests and local runs work offline and cost nothing. Save new ones with
 *             scripts/capture-textract-fixture.js.
 *
 * Never log the response: it contains the document's personal data.
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { getConfig } = require("@crm/shared/config");
const { getSettings } = require("./settings");

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures", "textract");

let client;

function getClient() {
    if (!client) {
        const { TextractClient } = require("@aws-sdk/client-textract");
        client = new TextractClient({ region: getConfig().region });
    }
    return client;
}

function imageFingerprint(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}

function fixturePath(bytes, dir = FIXTURE_DIR) {
    return path.join(dir, `${imageFingerprint(bytes)}.json`);
}

async function callTextract(bytes) {
    const { DetectDocumentTextCommand } = require("@aws-sdk/client-textract");
    const { $metadata, ...response } = await getClient().send(
        new DetectDocumentTextCommand({ Document: { Bytes: bytes } }),
    );
    return response;
}

async function readFixture(bytes, dir = FIXTURE_DIR) {
    const file = fixturePath(bytes, dir);
    try {
        return JSON.parse(await fs.readFile(file, "utf8"));
    } catch (err) {
        if (err.code !== "ENOENT") throw err;
        throw new Error(
            `No saved Textract response for this image (${path.basename(file)}). ` +
                "Capture one with scripts/capture-textract-fixture.js",
        );
    }
}

/** Returns the DetectDocumentText response ({ Blocks, DocumentMetadata, ... }) for the image. */
async function detectDocumentText(bytes, { mode, fixtureDir } = {}) {
    const settings = getSettings();
    if ((mode || settings.textractMode) === "fixture") {
        return readFixture(bytes, fixtureDir || settings.textractFixtureDir);
    }
    return callTextract(bytes);
}

module.exports = { detectDocumentText, fixturePath, imageFingerprint, FIXTURE_DIR };
