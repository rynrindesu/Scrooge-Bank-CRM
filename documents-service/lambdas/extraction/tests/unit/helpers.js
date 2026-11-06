"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { fixturePath, ANALYZE_ID_SUFFIX, NRIC_QUERY_SUFFIX } = require("../../src/textract");

const IMAGES = path.join(__dirname, "..", "..", "fixtures", "images");

/** The saved Textract response for one of the specimen images in fixtures/images. */
function savedResponse(imageName, suffix = "") {
    const bytes = fs.readFileSync(path.join(IMAGES, imageName));
    return JSON.parse(fs.readFileSync(fixturePath(bytes, undefined, suffix), "utf8"));
}

/**
 * A minimal DetectDocumentText response built from lines, for edge cases.
 * Each line: [text, confidence?, top?, left?]. Without top, lines stack 0.05 apart.
 */
function responseOf(lines) {
    return {
        Blocks: lines.map(([text, confidence = 99, top, left = 0.3], i) => {
            const y = top ?? 0.05 * (i + 1);
            return {
                BlockType: "LINE",
                Text: text,
                Confidence: confidence,
                Geometry: { BoundingBox: { Top: y, Left: left }, Polygon: rectangle(left, y, 0.2, 0.03) },
            };
        }),
    };
}

// Polygon corners in Textract's order: where the text starts, then clockwise.
const rectangle = (left, top, width, height) => [
    { X: left, Y: top },
    { X: left + width, Y: top },
    { X: left + width, Y: top + height },
    { X: left, Y: top + height },
];

// (x, y) on a photo turned by `degrees`, from (u, v) on the upright page.
const TURN = {
    90: (u, v) => ({ X: 1 - v, Y: u }),
    180: (u, v) => ({ X: 1 - u, Y: 1 - v }),
    270: (u, v) => ({ X: v, Y: 1 - u }),
};

/**
 * The same response as Textract would give for the photo turned by 90, 180 or 270
 * degrees: every polygon corner moved, boxes recomputed, and optionally the lines
 * in reverse order (Textract's order isn't guaranteed on a turned page).
 */
function turned(response, degrees, { reverse = false } = {}) {
    const turn = TURN[degrees];
    const blocks = response.Blocks.map((b) => {
        if (!b.Geometry || !b.Geometry.Polygon) return b;
        const polygon = b.Geometry.Polygon.map((p) => turn(p.X, p.Y));
        const xs = polygon.map((p) => p.X);
        const ys = polygon.map((p) => p.Y);
        const box = { Left: Math.min(...xs), Top: Math.min(...ys), Width: Math.max(...xs) - Math.min(...xs), Height: Math.max(...ys) - Math.min(...ys) };
        return { ...b, Geometry: { BoundingBox: box, Polygon: polygon } };
    });
    return { ...response, Blocks: reverse ? blocks.reverse() : blocks };
}

const TEST_IDS = path.join(__dirname, "..", "..", "fixtures", "test-ids");

/** The saved responses for a mock ID in fixtures/test-ids: { detect, analyzeId, nricQuery }. A second read not saved is null. */
function savedTestId(name) {
    const bytes = fs.readFileSync(path.join(TEST_IDS, name));
    const read = (suffix) => JSON.parse(fs.readFileSync(fixturePath(bytes, undefined, suffix), "utf8"));
    const optional = (suffix) => (fs.existsSync(fixturePath(bytes, undefined, suffix)) ? read(suffix) : null);
    return { detect: read(""), analyzeId: optional(ANALYZE_ID_SUFFIX), nricQuery: optional(NRIC_QUERY_SUFFIX) };
}

/** Every mock ID in one folder of fixtures/test-ids, as "folder/file.png". */
function testIdsIn(folder) {
    return fs.readdirSync(path.join(TEST_IDS, folder)).filter((f) => f.endsWith(".png")).map((f) => `${folder}/${f}`);
}

module.exports = { savedResponse, savedTestId, testIdsIn, responseOf, turned };
