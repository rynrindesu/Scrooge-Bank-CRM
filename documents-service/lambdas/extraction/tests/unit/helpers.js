"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { fixturePath } = require("../../src/textract");

const IMAGES = path.join(__dirname, "..", "..", "fixtures", "images");

/** The saved Textract response for one of the specimen images in fixtures/images. */
function savedResponse(imageName) {
    const bytes = fs.readFileSync(path.join(IMAGES, imageName));
    return JSON.parse(fs.readFileSync(fixturePath(bytes), "utf8"));
}

/**
 * A minimal DetectDocumentText response built from lines, for edge cases.
 * Each line: [text, confidence?, top?, left?]. Without top, lines stack 0.05 apart.
 */
function responseOf(lines) {
    return {
        Blocks: lines.map(([text, confidence = 99, top, left = 0.3], i) => ({
            BlockType: "LINE",
            Text: text,
            Confidence: confidence,
            Geometry: { BoundingBox: { Top: top ?? 0.05 * (i + 1), Left: left } },
        })),
    };
}

module.exports = { savedResponse, responseOf };
