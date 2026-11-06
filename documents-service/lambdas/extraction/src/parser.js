"use strict";
/**
 * Turns a Textract DetectDocumentText response into onboarding draft fields.
 *
 *   parseDocument('NRIC' | 'Passport', textractResponse)
 *     -> { fields: { <name>: { value, confidence } }, overallConfidence, missing: [<name>] }
 *
 * - Each field's confidence is the Textract confidence of the line it came from. A
 *   passport field that the MRZ and the printed page both give takes the higher of the
 *   two, because two separate reads agree. If they disagree the MRZ's confidence stands.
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

const isMrzText = (text) => text.length >= 30 && text.includes("<") && /^[A-Z0-9<]+$/.test(text);
const fitMrz = (text) => text.padEnd(44, "<").slice(0, 44);

/** Line 2 holds three check digits, so at least two passing identifies it, even if the number starts with P. */
function looksLikeMrzLine2(text) {
    const t = fitMrz(text);
    const checks = [
        [t.slice(0, 9), t[9]],
        [asDigits(t.slice(13, 19)), t[19]],
        [asDigits(t.slice(21, 27)), t[27]],
    ];
    return checks.filter(([value, digit]) => mrzCheckDigit(value) === asDigits(digit)).length >= 2;
}

/**
 * The MRZ lines. Textract can skip line 1, which is mostly '<' filler, so line 2 is
 * found by its check digits and line1 may be null.
 */
function findMrz(lines) {
    const candidates = lines.map((l) => ({ ...l, text: cleanMrzLine(l.text) })).filter((l) => isMrzText(l.text));
    let line2 = candidates.find((l) => looksLikeMrzLine2(l.text));
    const line1 = candidates.find((l) => l !== line2 && l.text.startsWith("P")) || null;
    if (!line2 && line1) line2 = candidates[candidates.indexOf(line1) + 1];
    if (!line2) return null;
    return {
        line1: line1 && { ...line1, text: fitMrz(line1.text) },
        line2: { ...line2, text: fitMrz(line2.text) },
    };
}

// ---------- Passport printed page ----------

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const PASSPORT_LABEL = /^(type|code|passport|surname|given|nationality|date|sex|photo|specimen)\b/i;

/** Dates printed in a line as ISO strings: "16 MAY 1982", "16/05/1982" or "16-05-1982". */
function printedDates(text) {
    const dates = [];
    for (const m of text.matchAll(/(?:^|\s)(\d{1,2})[\s/.-]+([A-Z]{3}|\d{1,2})[\s/.-]+(\d{4})(?=\s|$)/gi)) {
        const month = MONTHS[m[2].toUpperCase()] ?? Number(m[2]);
        const iso = isoDate(Number(m[3]), month, Number(m[1]));
        if (iso) dates.push(iso);
    }
    return dates;
}

/** The value under a passport label, unless the next thing under it is another label. */
function printedValue(lines, labelRe) {
    const value = valueFor(lines, labelRe);
    return value && !PASSPORT_LABEL.test(value.text) ? value : null;
}

/** The printed name, only if both the surname and the given names were read. */
function printedName(lines) {
    const surname = printedValue(lines, /^surname\b/i);
    const given = printedValue(lines, /^given\s+names?\b/i);
    const isName = (l) => l && /^[A-Z][A-Z ,.'-]*$/i.test(l.text);
    if (!isName(surname) || !isName(given)) return null;
    return {
        surname: collapse(surname.text).toUpperCase(),
        surnameConfidence: surname.confidence,
        given: collapse(given.text).toUpperCase(),
        givenConfidence: given.confidence,
    };
}

/** The sex printed after the date of birth ("16 MAY 1982 M") or under its own label. */
function printedGender(lines, dob) {
    const dobLine = dob && lines.find((l) => printedDates(l.text).includes(dob));
    const after = dobLine && /\d{4}\s+([A-Z]+)\s*$/i.exec(dobLine.text);
    if (after && GENDERS[after[1].toUpperCase()]) return { value: GENDERS[after[1].toUpperCase()], line: dobLine };
    const line = printedValue(lines, /^sex\b/i);
    const value = line && GENDERS[line.text.toUpperCase()];
    return value ? { value, line } : null;
}

/** The field with the higher confidence of its own read and the printed lines that agree with it. */
function withAgreement(item, agreeing) {
    if (!item) return;
    const confidence = Math.max(item.confidence, ...agreeing.map((l) => l.confidence));
    item.confidence = round2(confidence);
}

/** Raises each MRZ field that the printed page confirms. */
function confirmFromPrintedPage(fields, printed) {
    const hasWord = (word) => printed.filter((l) => new RegExp(`(^|[^A-Z0-9])${word}([^A-Z0-9]|$)`).test(l.text.toUpperCase()));
    const hasDate = (iso) => printed.filter((l) => printedDates(l.text).includes(iso));
    if (fields.passportNumber) withAgreement(fields.passportNumber, hasWord(fields.passportNumber.value));
    if (fields.nationality) withAgreement(fields.nationality, hasWord(fields.nationality.value));
    if (fields.dateOfBirth) withAgreement(fields.dateOfBirth, hasDate(fields.dateOfBirth.value));
    if (fields.expiryDate) withAgreement(fields.expiryDate, hasDate(fields.expiryDate.value));
    if (fields.gender) {
        const sex = printedGender(printed, fields.dateOfBirth && fields.dateOfBirth.value);
        if (sex && sex.value === fields.gender.value) withAgreement(fields.gender, [sex.line]);
    }
}

/**
 * Surname and given names from MRZ line 1 (P<SWEERIKSSON<<ANNA<MARIA<<<...), or from the
 * printed page without it. Each part takes the best confidence of the reads that agree.
 * AnalyzeID confirms a part only when:
 * - its whole value matches. FIRST_NAME plus MIDDLE_NAME must give all the given names,
 *   so a match on the first word alone can't vouch for a misread second name.
 * - DetectDocumentText also read that value, from its own MRZ line 1 or the printed page.
 *   An MRZ line 1 that came from AnalyzeID has no check digit, so AnalyzeID's own
 *   LAST_NAME agreeing with it is not a second read.
 */
function readPassportName(line1, onPage, idDocument) {
    let surname = onPage && onPage.surname;
    let given = onPage && onPage.given;
    let fromMrz = 0;
    if (line1) {
        const names = asLetters(line1.text.slice(5)).replace(/<+$/, "");
        const [surnamePart, givenPart = ""] = names.split("<<");
        const mrzSurname = collapse(surnamePart.replace(/</g, " "));
        if (mrzSurname) {
            surname = mrzSurname;
            given = collapse(givenPart.replace(/</g, " "));
            fromMrz = line1.confidence;
        }
    }
    if (!surname) return null;
    const agreeing = (value, read, confidence) => (read === value ? confidence : 0);
    const mrzReadByDetect = fromMrz > 0 && !line1.fromAnalyzeId;
    const readByDetect = (value, onPageValue) => mrzReadByDetect || (onPage && onPageValue === value);
    const idConfirms = (value, onPageValue, read) =>
        read && readByDetect(value, onPageValue) ? agreeing(value, read.value, read.confidence) : 0;
    const surnameConfidence = Math.max(
        fromMrz,
        onPage ? agreeing(surname, onPage.surname, onPage.surnameConfidence) : 0,
        idConfirms(surname, onPage && onPage.surname, idDocument && idDocument.lastName),
    );
    if (!given) return { surname, given: "", confidence: round2(surnameConfidence) };
    const givenConfidence = Math.max(
        fromMrz,
        onPage ? agreeing(given, onPage.given, onPage.givenConfidence) : 0,
        idConfirms(given, onPage && onPage.given, idDocument && idDocument.givenNames),
    );
    return { surname, given, confidence: round2(Math.min(surnameConfidence, givenConfidence)) };
}

function parsePassport(lines, { now = new Date(), idDocument = null } = {}) {
    const fields = {};
    const mrz = findMrz(idDocument ? [...lines, ...idDocument.mrzLines] : lines);
    if (!mrz) return fields;
    const { line1, line2 } = mrz;
    const printed = lines.filter((l) => !isMrzText(cleanMrzLine(l.text)));
    const name = readPassportName(line1, printedName(printed), idDocument);
    if (name) {
        fields.fullName = { value: collapse(`${name.given} ${name.surname}`), confidence: name.confidence };
        fields.firstName = { value: name.given || null, confidence: name.confidence };
        fields.lastName = { value: name.surname, confidence: name.confidence };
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
    confirmFromPrintedPage(fields, printed);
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

/**
 * The second read of a passport, from Textract AnalyzeID. It is used only to find the MRZ
 * (still checked by its check digits) and to confirm the name, never as a value on its own.
 */
function readIdDocument(response) {
    const found = {};
    const document = ((response && response.IdentityDocuments) || [])[0];
    for (const item of (document && document.IdentityDocumentFields) || []) {
        const text = item.ValueDetection && item.ValueDetection.Text;
        if (item.Type && item.Type.Text && text) {
            found[item.Type.Text] = { value: text.trim(), confidence: Number(item.ValueDetection.Confidence) || 0 };
        }
    }
    const part = (name) => found[name] && { ...found[name], value: collapse(found[name].value).toUpperCase() };
    const mrzLines = found.MRZ_CODE
        ? found.MRZ_CODE.value
              .split(/\r?\n/)
              .map((text) => ({ text, confidence: found.MRZ_CODE.confidence, top: 1, left: 0, fromAnalyzeId: true }))
        : [];
    // All the given names: FIRST_NAME, plus MIDDLE_NAME when AnalyzeID splits them.
    const names = [part("FIRST_NAME"), part("MIDDLE_NAME")].filter(Boolean);
    const givenNames = names.length
        ? { value: names.map((n) => n.value).join(" "), confidence: Math.min(...names.map((n) => n.confidence)) }
        : undefined;
    return { mrzLines, lastName: part("LAST_NAME"), givenNames };
}

/** The QUERY_RESULT answers to the query with this alias. */
function queryAnswers(response, alias) {
    const blocks = (response && response.Blocks) || [];
    const byId = new Map(blocks.map((b) => [b.Id, b]));
    return blocks
        .filter((b) => b.BlockType === "QUERY" && b.Query && b.Query.Alias === alias)
        .flatMap((q) => (q.Relationships || []).filter((r) => r.Type === "ANSWER").flatMap((r) => r.Ids || []))
        .map((id) => byId.get(id))
        .filter((b) => b && b.BlockType === "QUERY_RESULT");
}

/** The confirmed confidence when every answer gives the field's value, otherwise null. */
function confirmedConfidence(current, answers, sameValue) {
    if (!current || !current.value || answers.length === 0 || !answers.every(sameValue)) return null;
    return round2(Math.max(current.confidence, ...answers.map((b) => Number(b.Confidence) || 0)));
}

/**
 * Raises the gender's and the name's confidence when direct questions to Textract
 * ("What is the sex?", "What is the name?") give the same value. This is a separate call
 * from DetectDocumentText, so it is an independent read. A lone "M", and some name lines,
 * score low as a line whatever the image quality, but the answers' confidence still falls
 * on bad images. The name must match in full. A different, partial or missing answer
 * changes nothing for that field.
 */
function confirmNric(parsed, queryResponse, expected) {
    const fields = { ...parsed.fields };
    const gender = confirmedConfidence(
        fields.gender,
        queryAnswers(queryResponse, "GENDER"),
        (b) => GENDERS[String(b.Text).trim().toUpperCase()] === fields.gender.value,
    );
    if (gender !== null) fields.gender = { ...fields.gender, confidence: gender };
    const name = confirmedConfidence(
        fields.fullName,
        queryAnswers(queryResponse, "NAME"),
        (b) => collapse(String(b.Text)).toUpperCase() === fields.fullName.value,
    );
    if (name !== null) {
        for (const key of ["fullName", "firstName", "lastName"]) {
            if (fields[key]) fields[key] = { ...fields[key], confidence: name };
        }
    }
    if (gender === null && name === null) return parsed;
    const overallConfidence = parsed.missing.length ? 0 : round2(Math.min(...expected.map((key) => fields[key].confidence)));
    return { ...parsed, fields, overallConfidence };
}

/** ExtractionReady at or above the threshold, otherwise ManualReview (IDT-94). */
function decideStatus(overallConfidence, threshold) {
    return overallConfidence >= threshold ? "ExtractionReady" : "ManualReview";
}

module.exports = {
    parseDocument,
    readIdDocument,
    confirmNric,
    parseNricBack,
    decideStatus,
    splitFullName,
    isValidNric,
    mrzCheckDigit,
    EXPECTED_FIELDS,
};
