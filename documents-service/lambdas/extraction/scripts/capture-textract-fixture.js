"use strict";
/**
 * Calls real Textract once per image and saves the response as a test fixture,
 * named after the image's sha256 so fixture mode can find it again.
 *
 * Only for specimen or mock IDs, never real documents. Costs about US$0.0015 per image.
 *
 *   AWS_PROFILE=<your profile> node scripts/capture-textract-fixture.js fixtures/images/*.png
 *
 * With --analyze-id, saves the AnalyzeID response instead (about US$0.025 per image).
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const { logger } = require("@crm/shared");
const { detectDocumentText, analyzeId, ANALYZE_ID_SUFFIX, fixturePath, FIXTURE_DIR } = require("../src/textract");

async function main(args) {
    const useAnalyzeId = args.includes("--analyze-id");
    const files = args.filter((arg) => arg !== "--analyze-id");
    if (files.length === 0) {
        throw new Error("Usage: node scripts/capture-textract-fixture.js <image> [<image> ...]");
    }
    await fs.mkdir(FIXTURE_DIR, { recursive: true });
    for (const file of files) {
        const bytes = await fs.readFile(file);
        const response = useAnalyzeId
            ? await analyzeId(bytes, { mode: "live" })
            : await detectDocumentText(bytes, { mode: "live" });
        const out = fixturePath(bytes, undefined, useAnalyzeId ? ANALYZE_ID_SUFFIX : "");
        await fs.writeFile(out, `${JSON.stringify(response, null, 2)}\n`);
        const lines = (response.Blocks || []).filter((b) => b.BlockType === "LINE").length;
        logger.info("Saved Textract fixture", {
            image: path.basename(file),
            fixture: path.basename(out),
            lines,
        });
    }
}

main(process.argv.slice(2)).catch((err) => {
    logger.error("Capture failed", err);
    process.exitCode = 1;
});
