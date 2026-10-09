"use strict";
/**
 * Settings specific to the crm-extraction Lambda. Shared settings (region,
 * database, logging) come from @crm/shared's getConfig().
 */

const TEXTRACT_MODES = new Set(["live", "fixture"]);

function getSettings(env = process.env) {
    const textractMode = (env.TEXTRACT_MODE || "live").toLowerCase();
    if (!TEXTRACT_MODES.has(textractMode)) {
        throw new Error(`TEXTRACT_MODE must be "live" or "fixture", got "${env.TEXTRACT_MODE}"`);
    }
    const threshold = Number(env.EXTRACTION_CONFIDENCE_THRESHOLD ?? 90);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
        throw new Error("EXTRACTION_CONFIDENCE_THRESHOLD must be a number from 0 to 100");
    }
    return {
        textractMode,
        confidenceThreshold: threshold,
        documentsBucket: env.DOCUMENTS_BUCKET,
        s3Endpoint: env.S3_ENDPOINT || undefined,
        // Local only: where fixture mode finds saved responses (default: fixtures/textract).
        textractFixtureDir: env.TEXTRACT_FIXTURE_DIR || undefined,
    };
}

module.exports = { getSettings };
