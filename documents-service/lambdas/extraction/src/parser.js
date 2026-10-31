"use strict";
/**
 * Turns a Textract DetectDocumentText response into onboarding draft fields.
 *
 *   parseDocument('NRIC' | 'Passport', textractResponse)
 *     -> { fields: { <name>: { value, confidence } }, overallConfidence, missing: [<name>] }
 *
 * - Each field's confidence is the Textract confidence of the line it came from.
 * - overallConfidence is the lowest expected-field confidence, or 0 if any is missing.
 * - A value that fails its format or check digit counts as missing, so a misread
 *   ID number sends the job to ManualReview instead of looking trustworthy.
 * - firstName / lastName are only a proposed split of fullName for the agent to
 *   review; they don't count towards overallConfidence.
 *
 * Pure functions: no I/O, and nothing here may log field values (personal data).
 */

const EXPECTED_FIELDS = Object.freeze({
    NRIC: ["fullName", "idNumber", "dateOfBirth", "gender", "countryOfBirth"],
    Passport: ["fullName", "passportNumber", "dateOfBirth", "gender", "nationality", "expiryDate"],
});

const GENDERS = Object.freeze({ M: "Male", MALE: "Male", F: "Female", FEMALE: "Female" });

// ---------- Textract lines ----------

// Phone photos often reach Textract sideways or upside down: cameras save the
// sensor's orientation plus an EXIF "rotate when shown" tag, which Textract ignores.
// Positions are turned upright (in 90° steps) before labels are matched to values.
// [left, top] on the upright page, from (x, y) on a page whose text runs at that angle.
const UPRIGHT = {
    0: (x, y) => [x, y],
    90: (x, y) => [y, 1 - x],
    180: (x, y) => [1 - x, 1 - y],
    270: (x, y) => [1 - y, x],
};

/** Direction of a line's text, snapped to 0/90/180/270. Polygons start where the text begins. */
function textRotation(polygon) {
    if (!Array.isArray(polygon) || polygon.length < 2) return 0;
    const [a, b] = polygon;
    const degrees = (Math.atan2(b.Y - a.Y, b.X - a.X) * 180) / Math.PI;
    return ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
}

/** The page's rotation: the direction most of its lines run in. */
function pageRotation(blocks) {
    const counts = { 0: 0, 90: 0, 180: 0, 270: 0 };
    for (const b of blocks) counts[textRotation(b.Geometry && b.Geometry.Polygon)] += 1;
    return Number(Object.keys(counts).reduce((best, r) => (counts[r] > counts[best] ? r : best), "0"));
}

/** Textract LINE blocks as upright { text, confidence, top, left }, top to bottom. */
function linesOf(response) {
    const blocks = ((response && response.Blocks) || []).filter(
        (b) => b.BlockType === "LINE" && typeof b.Text === "string",
    );
    const upright = UPRIGHT[pageRotation(blocks)];
    return blocks
        .map((b) => {
            const geometry = b.Geometry || {};
            const box = geometry.BoundingBox || {};
            // Where the text begins: the polygon's first corner, else the box's top-left.
            const start = (geometry.Polygon && geometry.Polygon[0]) || { X: box.Left, Y: box.Top };
            const [left, top] = upright(Number(start.X) || 0, Number(start.Y) || 0);
            return { text: b.Text.trim(), confidence: Number(b.Confidence) || 0, top, left };
        })
        .sort((a, b) => a.top - b.top || a.left - b.left);
}

const field = (value, line) => ({ value, confidence: round2(line.confidence) });
const round2 = (n) => Math.round(n * 100) / 100;
const collapse = (s) => s.replace(/\s+/g, " ").trim();

// ---------- Dates ----------

function isoDate(year, month, day) {
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
        return null;
    }
    return d.toISOString().slice(0, 10);
}

// ---------- Names ----------

/**
 * Proposes firstName / lastName. NRIC names are printed surname-first for many
 * Singapore names ("TAN AH KOW"), so NRIC uses surnameFirst; passports give the
 * surname explicitly in the MRZ and don't use this. Malay and Indian names
 * ("NUR AISYAH BINTE RAHMAN", "RAJ KUMAR S/O SUBRAMANIAM") have no surname: the
 * given name comes first, and the "son/daughter of" part is used as the last name.
 */
const PATRONYMIC = new Set(["S/O", "D/O", "BIN", "BINTE", "BINTI", "A/L", "A/P"]);

function splitFullName(fullName, { surnameFirst = false } = {}) {
    if (!fullName) return { firstName: null, lastName: null };
    if (fullName.includes(",")) {
        const [last, ...rest] = fullName.split(",");
        return { firstName: collapse(rest.join(" ")) || null, lastName: collapse(last) || null };
    }
    const words = collapse(fullName).split(" ");
    if (words.length === 1) return { firstName: words[0], lastName: null };
    const marker = words.findIndex((w, i) => i > 0 && i < words.length - 1 && PATRONYMIC.has(w.toUpperCase()));
    if (marker > 0) return { firstName: words.slice(0, marker).join(" "), lastName: words.slice(marker).join(" ") };
    return surnameFirst
        ? { firstName: words.slice(1).join(" "), lastName: words[0] }
        : { firstName: words.slice(0, -1).join(" "), lastName: words[words.length - 1] };
}

// ---------- NRIC ----------

const NRIC_LABELS = {
    fullName: /^name\b/i,
    dateOfBirth: /^date\s+of\s+birth\b/i,
    gender: /^sex\b/i,
    countryOfBirth: /^(country\s*\/\s*place|country|place)\s+of\s+birth\b/i,
};
const OTHER_NRIC_LABELS = [/^race\b/i, /^identity\s+card\s+no\b/i];
const isLabel = (text) =>
    Object.values(NRIC_LABELS).some((re) => re.test(text)) || OTHER_NRIC_LABELS.some((re) => re.test(text));

/** Singapore NRIC/FIN check letter. M-series FINs are accepted on format alone. */
function isValidNric(id) {
    const m = /^([STFGM])(\d{7})([A-Z])$/.exec(id);
    if (!m) return false;
    const [, prefix, digits, check] = m;
    if (prefix === "M") return true;
    const weights = [2, 7, 6, 5, 4, 3, 2];
    let sum = [...digits].reduce((acc, d, i) => acc + Number(d) * weights[i], 0);
    if (prefix === "T" || prefix === "G") sum += 4;
    const table = prefix === "S" || prefix === "T" ? "JZIHGFEDCBA" : "XWUTRQPNMLK";
    return table[sum % 11] === check;
}

/**
 * The value printed under a label (the next line down in the same column), or after
 * it on the same line. There is no fixed distance: on a tightly cropped photo the
 * value can sit well below its label. Reaching another label in that column first
 * means this one has no value, so a missing name never picks up the race line.
 */
function valueFor(lines, labelRe) {
    const label = lines.find((l) => labelRe.test(l.text));
    if (!label) return null;
    const sameLine = label.text.replace(labelRe, "").replace(/^[\s:.-]+/, "");
    // Textract sometimes merges side-by-side labels ("Date of birth Sex"): the rest is a label, not a value.
    if (sameLine && !isLabel(sameLine)) return { ...label, text: sameLine };
    const below = lines
        .filter((l) => l.top > label.top && Math.abs(l.left - label.left) < 0.05)
        .sort((a, b) => a.top - b.top);
    return below[0] && !isLabel(below[0].text) ? below[0] : null;
}

function parseNric(lines) {
    const fields = {};

    const idLine = lines.find((l) => /\b[STFGM]\s?\d{7}\s?[A-Z]\b/.test(l.text.toUpperCase()));
    if (idLine) {
        const id = /\b([STFGM])\s?(\d{7})\s?([A-Z])\b/.exec(idLine.text.toUpperCase()).slice(1).join("");
        if (isValidNric(id)) fields.idNumber = field(id, idLine);
    }

    const name = valueFor(lines, NRIC_LABELS.fullName);
    if (name && /^[A-Z][A-Z ,.'@/()-]*$/i.test(name.text)) {
        fields.fullName = field(collapse(name.text).toUpperCase(), name);
    }

    // The date may share its line with the sex ("13-05-1990 M") when Textract merges them.
    const dob = valueFor(lines, NRIC_LABELS.dateOfBirth);
    const dobMatch = dob && /(?:^|\s)(\d{2})[-/. ](\d{2})[-/. ](\d{4})(?=\s|$)/.exec(dob.text);
    const dobIso = dobMatch && isoDate(Number(dobMatch[3]), Number(dobMatch[2]), Number(dobMatch[1]));
    if (dobIso) fields.dateOfBirth = field(dobIso, dob);

    let sex = valueFor(lines, NRIC_LABELS.gender);
    let gender = sex && GENDERS[sex.text.toUpperCase()];
    if (!gender && dobMatch) {
        // Merged line: the sex is the word after the date.
        const after = /\d{4}\s+([A-Z]+)\s*$/i.exec(dob.text);
        gender = after && GENDERS[after[1].toUpperCase()];
        sex = dob;
    }
    if (gender) fields.gender = field(gender, sex);

    const country = valueFor(lines, NRIC_LABELS.countryOfBirth);
    if (country && /^[A-Z][A-Z .'()-]*$/i.test(country.text)) {
        fields.countryOfBirth = field(collapse(country.text).toUpperCase(), country);
    }

    if (fields.fullName) {
        const { firstName, lastName } = splitFullName(fields.fullName.value, { surnameFirst: true });
        fields.firstName = { value: firstName, confidence: fields.fullName.confidence };
        fields.lastName = { value: lastName, confidence: fields.fullName.confidence };
    }
    return fields;
}

// ---------- Passport (ICAO 9303 TD3 machine-readable zone) ----------

// Common OCR swaps, fixed according to what each MRZ position may contain.
const TO_DIGIT = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", G: "6", B: "8" };
const TO_LETTER = { 0: "O", 1: "I", 2: "Z", 5: "S", 6: "G", 8: "B" };
const asDigits = (s) => s.replace(/[OQDILZSGB]/g, (c) => TO_DIGIT[c]);
const asLetters = (s) => s.replace(/[012568]/g, (c) => TO_LETTER[c]);

function cleanMrzLine(text) {
    return text.toUpperCase().replace(/«/g, "<<").replace(/\s+/g, "");
}

/** ICAO 9303 check digit: weights 7,3,1; '<' = 0, A-Z = 10-35. */
function mrzCheckDigit(s) {
    const weights = [7, 3, 1];
    let sum = 0;
    for (let i = 0; i < s.length; i += 1) {
        const c = s[i];
        let v = 0;
        if (c >= "0" && c <= "9") v = c.charCodeAt(0) - 48;
        else if (c >= "A" && c <= "Z") v = c.charCodeAt(0) - 55;
        sum += v * weights[i % 3];
    }
    return String(sum % 10);
}

function mrzDate(yymmdd, { pivotYear }) {
    if (!/^\d{6}$/.test(yymmdd)) return null;
    const yy = Number(yymmdd.slice(0, 2));
    const year = pivotYear === undefined ? 2000 + yy : yy > pivotYear % 100 ? 1900 + yy : 2000 + yy;
    return isoDate(year, Number(yymmdd.slice(2, 4)), Number(yymmdd.slice(4, 6)));
}

function findMrz(lines) {
    const cleaned = lines.map((l) => ({ ...l, text: cleanMrzLine(l.text) }));
    const candidates = cleaned.filter((l) => l.text.length >= 30 && l.text.includes("<") && /^[A-Z0-9<]+$/.test(l.text));
    const i = candidates.findIndex((l) => l.text.startsWith("P"));
    if (i === -1 || !candidates[i + 1]) return null;
    const fit = (s) => s.padEnd(44, "<").slice(0, 44);
    return {
        line1: { ...candidates[i], text: fit(candidates[i].text) },
        line2: { ...candidates[i + 1], text: fit(candidates[i + 1].text) },
    };
}

function parsePassport(lines, { now = new Date() } = {}) {
    const fields = {};
    const mrz = findMrz(lines);
    if (!mrz) return fields;
    const { line1, line2 } = mrz;

    // Line 1: P<UTOERIKSSON<<ANNA<MARIA<<<...
    const names = asLetters(line1.text.slice(5)).replace(/<+$/, "");
    const [surnamePart, givenPart = ""] = names.split("<<");
    const surname = collapse(surnamePart.replace(/</g, " "));
    const given = collapse(givenPart.replace(/</g, " "));
    if (surname) {
        fields.fullName = field(collapse(`${given} ${surname}`), line1);
        fields.firstName = field(given || null, line1);
        fields.lastName = field(surname, line1);
    }

    // Line 2: number(9) check nationality(3) dob(6) check sex expiry(6) check optional(14) check composite
    const t = line2.text;
    const number = t.slice(0, 9);
    if (mrzCheckDigit(number) === asDigits(t[9])) {
        fields.passportNumber = field(number.replace(/<+$/, ""), line2);
    }

    const nationality = asLetters(t.slice(10, 13)).replace(/</g, "");
    if (/^[A-Z]{1,3}$/.test(nationality)) fields.nationality = field(nationality, line2);

    const dob = asDigits(t.slice(13, 19));
    if (mrzCheckDigit(dob) === asDigits(t[19])) {
        const iso = mrzDate(dob, { pivotYear: now.getUTCFullYear() });
        if (iso) fields.dateOfBirth = field(iso, line2);
    }

    const gender = GENDERS[t[20]];
    if (gender) fields.gender = field(gender, line2);

    const expiry = asDigits(t.slice(21, 27));
    if (mrzCheckDigit(expiry) === asDigits(t[27])) {
        const iso = mrzDate(expiry, {});
        if (iso) fields.expiryDate = field(iso, line2);
    }
    return fields;
}

// ---------- NRIC back (address) ----------

// The back of a Singapore NRIC prints the address as an unlabelled block ending in
// "SINGAPORE 123456", plus the card's barcode, ID number and date of issue.
const POSTAL_LINE = /^(.*?)\bSINGAPORE\s*(\d{6})\b/i;
const NOT_ADDRESS = [/^date\s+of\s+issue\b/i, /^[STFGM]\s?\d{7}\s?[A-Z]$/i, /^\d{6,}$/, /^address\b/i, /specimen/i];
// Address lines sit directly above the postal line and start at the same left edge.
const ADDRESS_LEFT_TOLERANCE = 0.08;
const ADDRESS_LINE_GAP = 0.12;
const MAX_ADDRESS_LINES = 4;

/**
 * Reads { address, postalCode } from the back of an NRIC. Returns {} when no
 * "SINGAPORE <6 digits>" line is found, so a missing or unreadable back just
 * leaves the address for the agent to type.
 */
function parseNricBack(response) {
    const lines = linesOf(response);
    const index = lines.findIndex((l) => POSTAL_LINE.test(l.text));
    if (index < 0) return {};
    const postal = lines[index];
    const [, before, digits] = POSTAL_LINE.exec(postal.text);
    const fields = { postalCode: field(digits, postal) };

    const block = [];
    let below = postal;
    for (let i = index - 1; i >= 0 && block.length < MAX_ADDRESS_LINES; i -= 1) {
        const line = lines[i];
        if (below.top - line.top > ADDRESS_LINE_GAP) break;
        if (Math.abs(line.left - postal.left) > ADDRESS_LEFT_TOLERANCE) continue;
        if (NOT_ADDRESS.some((re) => re.test(line.text))) break;
        block.unshift(line);
        below = line;
    }
    const parts = [...block.map((l) => collapse(l.text)), collapse(before)].filter(Boolean);
    if (parts.length) {
        const confidence = Math.min(...[...block, ...(before.trim() ? [postal] : [])].map((l) => l.confidence));
        fields.address = { value: parts.join(", ").toUpperCase(), confidence: round2(confidence) };
    }
    return fields;
}

// ---------- Entry point ----------

function parseDocument(docType, response, options = {}) {
    const expected = EXPECTED_FIELDS[docType];
    if (!expected) throw new Error(`Unsupported docType: ${docType}`);

    const lines = linesOf(response);
    const found = docType === "NRIC" ? parseNric(lines) : parsePassport(lines, options);

    const fields = {};
    const missing = [];
    for (const name of expected) {
        if (found[name] && found[name].value) fields[name] = found[name];
        else {
            fields[name] = { value: null, confidence: 0 };
            missing.push(name);
        }
    }
    for (const name of ["firstName", "lastName"]) {
        fields[name] = found[name] || { value: null, confidence: 0 };
    }

    const overallConfidence = missing.length
        ? 0
        : round2(Math.min(...expected.map((name) => fields[name].confidence)));
    return { fields, overallConfidence, missing };
}

/** ExtractionReady at or above the threshold, otherwise ManualReview (IDT-94). */
function decideStatus(overallConfidence, threshold) {
    return overallConfidence >= threshold ? "ExtractionReady" : "ManualReview";
}

module.exports = {
    parseDocument,
    parseNricBack,
    decideStatus,
    splitFullName,
    isValidNric,
    mrzCheckDigit,
    EXPECTED_FIELDS,
};
