"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    parseDocument,
    readIdDocument,
    confirmNric,
    EXPECTED_FIELDS,
    decideStatus,
    splitFullName,
    isValidNric,
    mrzCheckDigit,
    parseNricBack,
} = require("../../src/parser");
const { savedResponse, savedTestId, testIdsIn, responseOf, turned } = require("./helpers");
const { NRIC_QUERY_SUFFIX } = require("../../src/textract");

const values = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]));

// ---------- Real Textract responses (captured from the specimen images) ----------

test("NRIC specimen: extracts every field with its line's confidence", () => {
    const result = parseDocument("NRIC", savedResponse("nric-specimen-front.png"));

    assert.deepEqual(values(result.fields), {
        fullName: "TAN AH KOW",
        idNumber: "S1234567D",
        dateOfBirth: "1990-01-01",
        gender: "Male",
        countryOfBirth: "SINGAPORE",
        firstName: "AH KOW",
        lastName: "TAN",
    });
    assert.equal(result.fields.fullName.confidence, 87.88);
    assert.equal(result.fields.idNumber.confidence, 99.96);
    assert.deepEqual(result.missing, []);
    // Lowest expected field: the name line (87.88 since Textract's November change).
    assert.equal(result.overallConfidence, 87.88);
});

test("NRIC specimen: the NRIC query confirms the low name and gender lines", () => {
    const first = parseDocument("NRIC", savedResponse("nric-specimen-front.png"));
    const result = confirmNric(first, savedResponse("nric-specimen-front.png", NRIC_QUERY_SUFFIX), EXPECTED_FIELDS.NRIC);

    assert.deepEqual(values(result.fields), values(first.fields));
    assert.equal(result.fields.fullName.confidence, 98);
    assert.equal(result.fields.firstName.confidence, 98);
    assert.equal(result.fields.lastName.confidence, 98);
    assert.equal(result.fields.gender.confidence, 100);
    assert.equal(result.overallConfidence, 98);
});

test("Passport specimen: reads the MRZ and fixes Textract's UT0 (zero) misread", () => {
    const result = parseDocument("Passport", savedResponse("passport-specimen.png"), {
        now: new Date("2026-10-09T00:00:00Z"),
    });

    assert.deepEqual(values(result.fields), {
        fullName: "ANNA MARIA ERIKSSON",
        passportNumber: "L898902C3",
        dateOfBirth: "1974-08-12",
        gender: "Female",
        nationality: "SWE",
        expiryDate: "2012-04-15",
        firstName: "ANNA MARIA",
        lastName: "ERIKSSON",
    });
    assert.deepEqual(result.missing, []);
    // The MRZ lines were read at 82.55% and 91.07%, but the printed page agrees with them at a higher confidence.
    assert.ok(result.fields.fullName.confidence > 90);
    assert.ok(result.overallConfidence > 90);
});

test("NRIC specimen photographed sideways: same values as upright, ExtractionReady after the NRIC query", () => {
    const upright = parseDocument("NRIC", savedResponse("nric-specimen-front.png"));
    const first = parseDocument("NRIC", savedResponse("nric-specimen-sideways.png"));
    const result = confirmNric(first, savedResponse("nric-specimen-sideways.png", NRIC_QUERY_SUFFIX), EXPECTED_FIELDS.NRIC);

    assert.deepEqual(values(result.fields), values(upright.fields));
    assert.deepEqual(result.missing, []);
    assert.equal(decideStatus(first.overallConfidence, 90), "ManualReview");
    assert.equal(decideStatus(result.overallConfidence, 90), "ExtractionReady");
});

test("Passport specimen photographed upside down: same values as upright", () => {
    const now = new Date("2026-10-09T00:00:00Z");
    const upright = parseDocument("Passport", savedResponse("passport-specimen.png"), { now });
    const result = parseDocument("Passport", savedResponse("passport-specimen-upside-down.png"), { now });

    assert.deepEqual(values(result.fields), values(upright.fields));
    assert.deepEqual(result.missing, []);
});

test("NRIC specimen with glare over the number and name: both missing, so ManualReview", () => {
    const result = parseDocument("NRIC", savedResponse("nric-specimen-glare.png"));

    assert.deepEqual(result.missing.sort(), ["fullName", "idNumber"]);
    assert.equal(result.overallConfidence, 0);
    assert.equal(decideStatus(result.overallConfidence, 90), "ManualReview");
});

// ---------- Threshold (IDT-104 acceptance criterion) ----------

test("threshold: at or above gives ExtractionReady, below gives ManualReview", () => {
    assert.equal(decideStatus(90, 90), "ExtractionReady");
    assert.equal(decideStatus(94.03, 90), "ExtractionReady");
    assert.equal(decideStatus(89.99, 90), "ManualReview");
    assert.equal(decideStatus(82.55, 90), "ManualReview");
});

test("threshold: a missing field gives overall 0, so ManualReview", () => {
    const response = savedResponse("nric-specimen-front.png");
    response.Blocks = response.Blocks.filter((b) => b.Text !== "TAN AH KOW");

    const result = parseDocument("NRIC", response);

    assert.deepEqual(result.missing, ["fullName"]);
    assert.deepEqual(result.fields.fullName, { value: null, confidence: 0 });
    assert.equal(result.overallConfidence, 0);
    assert.equal(decideStatus(result.overallConfidence, 90), "ManualReview");
});

// ---------- NRIC edge cases ----------

test("NRIC: a misread ID number (wrong check letter) counts as missing", () => {
    const result = parseDocument(
        "NRIC",
        responseOf([["IDENTITY CARD NO. S1234567A"], ["Name"], ["TAN AH KOW"]]),
    );
    assert.equal(result.fields.idNumber.value, null);
    assert.ok(result.missing.includes("idNumber"));
});

test("NRIC: an impossible date of birth counts as missing", () => {
    const result = parseDocument("NRIC", responseOf([["Date of birth"], ["31-02-1990"]]));
    assert.equal(result.fields.dateOfBirth.value, null);
});

test("NRIC: label and value on the same line are also read", () => {
    const result = parseDocument("NRIC", responseOf([["Name: LIM MEI LING"], ["Sex F"]]));
    assert.equal(result.fields.fullName.value, "LIM MEI LING");
    assert.equal(result.fields.gender.value, "Female");
});

test("NRIC: values are matched to the label in the same column", () => {
    // "Date of birth" and "Sex" side by side, values underneath each.
    const result = parseDocument(
        "NRIC",
        responseOf([
            ["Date of birth", 99, 0.47, 0.3],
            ["Sex", 99, 0.47, 0.67],
            ["01-01-1990", 98, 0.52, 0.3],
            ["F", 97, 0.52, 0.67],
        ]),
    );
    assert.equal(result.fields.dateOfBirth.value, "1990-01-01");
    assert.equal(result.fields.gender.value, "Female");
    assert.equal(result.fields.gender.confidence, 97);
});

// A tightly cropped phone photo of an NRIC front, as Textract returned it for one
// (positions kept, details made up): the name sits 0.16 below its label, the date of
// birth and sex come back as one line, and the NRIC number isn't in the picture.
const croppedPhoto = [
    ["Name", 99.99, 0.01, 0.34],
    ["LIM MEI LING", 100, 0.17, 0.35],
    ["3 july", 48.95, 0.41, 0.5],
    ["Race", 100, 0.51, 0.34],
    ["CHINESE", 99.54, 0.59, 0.35],
    ["Date of birth", 99.99, 0.67, 0.34],
    ["Sex", 100, 0.67, 0.61],
    ["21-03-1995 F", 99.45, 0.74, 0.35],
    ["Country of birth", 99.98, 0.83, 0.34],
    ["SINGAPORE", 99.97, 0.91, 0.35],
];

test("NRIC photo: a name far below its label, and a merged date + sex line, are read", () => {
    const result = parseDocument("NRIC", responseOf(croppedPhoto));
    assert.deepEqual(values(result.fields), {
        fullName: "LIM MEI LING",
        idNumber: null,
        dateOfBirth: "1995-03-21",
        gender: "Female",
        countryOfBirth: "SINGAPORE",
        firstName: "MEI LING",
        lastName: "LIM",
    });
    assert.equal(result.fields.dateOfBirth.confidence, 99.45);
    assert.equal(result.fields.gender.confidence, 99.45);
    // No readable NRIC number: never auto-trusted, the agent types it in.
    assert.deepEqual(result.missing, ["idNumber"]);
    assert.equal(result.overallConfidence, 0);
    assert.equal(decideStatus(result.overallConfidence, 90), "ManualReview");
});

test("NRIC photo: with the number visible, the same photo is ExtractionReady", () => {
    const result = parseDocument("NRIC", responseOf([["S1234567D", 99.8, 0.0, 0.05], ...croppedPhoto]));
    assert.deepEqual(result.missing, []);
    assert.equal(result.overallConfidence, 99.45);
    assert.equal(decideStatus(result.overallConfidence, 90), "ExtractionReady");
});

test("NRIC: side-by-side labels merged into one line still find the values under them", () => {
    const result = parseDocument(
        "NRIC",
        responseOf([
            ["Date of birth Sex", 99, 0.6, 0.3],
            ["01-01-1990 M", 98, 0.66, 0.3],
        ]),
    );
    assert.equal(result.fields.dateOfBirth.value, "1990-01-01");
    assert.equal(result.fields.gender.value, "Male");
});

test("NRIC: a label with no value under it doesn't take the next label's value", () => {
    // The name line is unreadable: the next line in the column is the Race label.
    const result = parseDocument(
        "NRIC",
        responseOf([
            ["Name", 99, 0.05, 0.3],
            ["Race", 99, 0.3, 0.3],
            ["CHINESE", 99, 0.36, 0.3],
        ]),
    );
    assert.equal(result.fields.fullName.value, null);
    assert.ok(result.missing.includes("fullName"));
});

test("NRIC: a date-like number inside other text is not taken as the date of birth", () => {
    const result = parseDocument("NRIC", responseOf([["Date of birth"], ["ref 1234-05-1990x"]]));
    assert.equal(result.fields.dateOfBirth.value, null);
});

// ---------- Sideways and upside-down photos ----------
// Textract ignores the camera's EXIF rotation tag, so a phone photo can arrive
// turned 90, 180 or 270 degrees. Each must read exactly like the upright page.

for (const degrees of [90, 180, 270]) {
    test(`NRIC specimen turned ${degrees}°: same fields and confidence as upright`, () => {
        const upright = parseDocument("NRIC", savedResponse("nric-specimen-front.png"));
        for (const reverse of [false, true]) {
            const result = parseDocument("NRIC", turned(savedResponse("nric-specimen-front.png"), degrees, { reverse }));
            assert.deepEqual(result, upright, `reverse=${reverse}`);
        }
    });

    test(`Passport specimen turned ${degrees}°: the MRZ lines are still read in order`, () => {
        const now = new Date("2026-10-09T00:00:00Z");
        const upright = parseDocument("Passport", savedResponse("passport-specimen.png"), { now });
        for (const reverse of [false, true]) {
            const result = parseDocument("Passport", turned(savedResponse("passport-specimen.png"), degrees, { reverse }), { now });
            assert.deepEqual(result, upright, `reverse=${reverse}`);
        }
    });

    test(`NRIC phone photo turned ${degrees}°: every field is still matched to its label`, () => {
        const photo = responseOf([["S1234567D", 99.8, 0.0, 0.05], ...croppedPhoto]);
        const upright = parseDocument("NRIC", photo);
        assert.deepEqual(upright.missing, []);
        assert.deepEqual(parseDocument("NRIC", turned(photo, degrees, { reverse: true })), upright);
    });
}

test("page rotation follows most lines, so one odd line doesn't turn the page", () => {
    const photo = responseOf([["S1234567D", 99.8, 0.0, 0.05], ...croppedPhoto]);
    const page = turned(photo, 90);
    // A stray line (e.g. vertical text on the card's edge) running the other way.
    page.Blocks.push(turned(responseOf([["SINGAPORE", 40, 0.5, 0.9]]), 270).Blocks[0]);
    assert.deepEqual(parseDocument("NRIC", page).missing, []);
});

test("NRIC check letters: valid S, T, F and G numbers pass, wrong letters fail", () => {
    assert.equal(isValidNric("S1234567D"), true);
    assert.equal(isValidNric("T1234567J"), true);
    assert.equal(isValidNric("F1234567N"), true);
    assert.equal(isValidNric("G1234567X"), true);
    assert.equal(isValidNric("S1234567A"), false);
    assert.equal(isValidNric("S123456D"), false);
});

// ---------- Passport edge cases ----------

test("MRZ check digits match the ICAO 9303 specimen", () => {
    assert.equal(mrzCheckDigit("L898902C3"), "6");
    assert.equal(mrzCheckDigit("740812"), "2");
    assert.equal(mrzCheckDigit("120415"), "9");
});

test("Passport: a misread passport number (check digit fails) counts as missing", () => {
    const result = parseDocument(
        "Passport",
        responseOf([
            ["P<SWEERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<"],
            ["L898902C46SWE7408122F1204159ZE184226B<<<<<10"],
        ]),
    );
    assert.equal(result.fields.passportNumber.value, null);
    assert.equal(result.fields.dateOfBirth.value, "1974-08-12");
    assert.equal(result.overallConfidence, 0);
});

test("Passport: spaces and letter/digit swaps inside the MRZ are tolerated", () => {
    const result = parseDocument(
        "Passport",
        responseOf([
            ["P<UT0 ERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<"],
            ["L898902C36SWE74O8122F12O4159ZE184226B<<<<<10"],
        ]),
    );
    assert.equal(result.fields.lastName.value, "ERIKSSON");
    assert.equal(result.fields.dateOfBirth.value, "1974-08-12");
    assert.equal(result.fields.expiryDate.value, "2012-04-15");
});

const PRINTED_PAGE = [
    ["Type / Code / Passport No.", 99, 0.13, 0.29],
    ["P SWE L898902C3", 99.5, 0.16, 0.29],
    ["Surname", 99, 0.21, 0.29],
    ["ERIKSSON", 99.4, 0.25, 0.29],
    ["Given names", 99, 0.3, 0.29],
    ["ANNA MARIA", 99.3, 0.33, 0.29],
    ["Nationality", 99, 0.38, 0.29],
    ["SWEDISH", 99, 0.42, 0.29],
    ["Date of birth / Sex", 99, 0.47, 0.29],
    ["12 AUG 1974 F", 99.2, 0.5, 0.29],
    ["Date of expiry", 99, 0.55, 0.29],
    ["15 APR 2012", 99.1, 0.59, 0.29],
];
const MRZ_1 = "P<SWEERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<";
const MRZ_2 = "L898902C36SWE7408122F1204159ZE184226B<<<<<10";
const idDocument = (fields) =>
    readIdDocument({
        IdentityDocuments: [
            {
                IdentityDocumentFields: Object.entries(fields).map(([type, [text, confidence]]) => ({
                    Type: { Text: type },
                    ValueDetection: { Text: text, Confidence: confidence },
                })),
            },
        ],
    });

test("Passport: MRZ fields the printed page agrees with take the printed page's higher confidence", () => {
    const result = parseDocument("Passport", responseOf([...PRINTED_PAGE, [MRZ_1, 70, 0.8, 0.03], [MRZ_2, 75, 0.88, 0.03]]));
    assert.deepEqual(result.missing, []);
    assert.equal(result.fields.fullName.confidence, 99.3);
    assert.equal(result.fields.passportNumber.confidence, 99.5);
    assert.equal(result.fields.nationality.confidence, 99.5);
    assert.equal(result.fields.dateOfBirth.confidence, 99.2);
    assert.equal(result.fields.gender.confidence, 99.2);
    assert.equal(result.fields.expiryDate.confidence, 99.1);
    assert.equal(result.overallConfidence, 99.1);
});

test("Passport: printed values that disagree with the MRZ don't raise its confidence", () => {
    const wrong = PRINTED_PAGE.map((line) => {
        const text = { "P SWE L898902C3": "P ABC X1234567", ERIKSSON: "ERIKSON", "12 AUG 1974 F": "13 AUG 1974 M", "15 APR 2012": "16 APR 2012" }[line[0]];
        return text ? [text, ...line.slice(1)] : line;
    });
    const result = parseDocument("Passport", responseOf([...wrong, [MRZ_1, 70, 0.8, 0.03], [MRZ_2, 75, 0.88, 0.03]]));
    assert.equal(result.fields.fullName.value, "ANNA MARIA ERIKSSON");
    assert.equal(result.fields.fullName.confidence, 70);
    assert.equal(result.fields.passportNumber.confidence, 75);
    assert.equal(result.fields.nationality.confidence, 75);
    assert.equal(result.fields.dateOfBirth.confidence, 75);
    assert.equal(result.fields.gender.confidence, 75);
    assert.equal(result.fields.expiryDate.confidence, 75);
    assert.equal(result.overallConfidence, 70);
});

test("Passport: without MRZ line 1, the name comes from the printed page", () => {
    const result = parseDocument("Passport", responseOf([...PRINTED_PAGE, [MRZ_2, 97, 0.88, 0.03]]));
    assert.deepEqual(result.missing, []);
    assert.equal(result.fields.fullName.value, "ANNA MARIA ERIKSSON");
    assert.equal(result.fields.firstName.value, "ANNA MARIA");
    assert.equal(result.fields.lastName.value, "ERIKSSON");
});

test("Passport: without MRZ line 1, a label with no value under it leaves the name missing", () => {
    const noSurname = PRINTED_PAGE.filter((line) => line[0] !== "ERIKSSON");
    const result = parseDocument("Passport", responseOf([...noSurname, [MRZ_2, 97, 0.88, 0.03]]));
    assert.deepEqual(result.missing, ["fullName"]);
    assert.equal(result.overallConfidence, 0);
});

test("Passport: MRZ line 2 of a number starting with P isn't mistaken for line 1", () => {
    const line2 = "P7314353E9PHL9403280F3203271ZE7314353<<<<<18";
    const result = parseDocument("Passport", responseOf([[line2, 97]]));
    assert.equal(result.fields.passportNumber.value, "P7314353E");
    assert.equal(result.fields.dateOfBirth.value, "1994-03-28");
    assert.equal(result.fields.fullName.value, null);
});

test("Passport: the printed page alone is not enough, so no MRZ still means every field is missing", () => {
    const result = parseDocument("Passport", responseOf(PRINTED_PAGE));
    assert.equal(result.missing.length, 6);
    assert.equal(result.overallConfidence, 0);
});

test("Passport second read: AnalyzeID's MRZ fills in lines DetectDocumentText skipped", () => {
    const second = idDocument({ MRZ_CODE: [`${MRZ_1}\n${MRZ_2}`, 75], LAST_NAME: ["ERIKSSON", 98], FIRST_NAME: ["ANNA", 97] });
    const result = parseDocument("Passport", responseOf(PRINTED_PAGE), { idDocument: second });
    assert.deepEqual(result.missing, []);
    assert.equal(result.fields.passportNumber.value, "L898902C3");
    assert.equal(result.overallConfidence, 99.1);
});

test("Passport second read: a low name read rises only if AnalyzeID agrees with it", () => {
    const lowSurname = PRINTED_PAGE.map((line) => (line[0] === "ERIKSSON" ? ["ERIKSSON", 60, line[2], line[3]] : line));
    const lines = responseOf([...lowSurname, [MRZ_2, 97, 0.88, 0.03]]);
    const agrees = parseDocument("Passport", lines, { idDocument: idDocument({ LAST_NAME: ["ERIKSSON", 98], FIRST_NAME: ["ANNA", 97] }) });
    assert.equal(agrees.fields.fullName.confidence, 98);
    const disagrees = parseDocument("Passport", lines, { idDocument: idDocument({ LAST_NAME: ["ERICSON", 98], FIRST_NAME: ["ANNA", 97] }) });
    assert.equal(disagrees.fields.fullName.confidence, 60);
    assert.equal(disagrees.overallConfidence, 60);
});

test("Passport second read: an AnalyzeID MRZ that fails its check digits is not trusted", () => {
    const badLine2 = "L898902C46SWE7408123F1204158ZE184226B<<<<<10";
    const second = idDocument({ MRZ_CODE: [`${MRZ_1}\n${badLine2}`, 75] });
    const result = parseDocument("Passport", responseOf(PRINTED_PAGE), { idDocument: second });
    assert.ok(result.missing.includes("passportNumber"));
    assert.ok(result.missing.includes("dateOfBirth"));
    assert.equal(result.overallConfidence, 0);
});

const pageWith = (text, replacement, confidence) =>
    PRINTED_PAGE.map((line) => (line[0] === text ? [replacement, confidence, line[2], line[3]] : line));

test("Passport second read: FIRST_NAME alone can't confirm a misread second given name", () => {
    const lines = responseOf([...pageWith("ANNA MARIA", "ANNA MARLA", 60), [MRZ_2, 97, 0.88, 0.03]]);
    const result = parseDocument("Passport", lines, { idDocument: idDocument({ LAST_NAME: ["ERIKSSON", 98], FIRST_NAME: ["ANNA", 97] }) });
    assert.equal(result.fields.fullName.value, "ANNA MARLA ERIKSSON");
    assert.equal(result.fields.fullName.confidence, 60);
    assert.equal(result.overallConfidence, 60);
});

test("Passport second read: FIRST_NAME plus MIDDLE_NAME confirm all the given names", () => {
    const lines = responseOf([...pageWith("ANNA MARIA", "ANNA MARIA", 60), [MRZ_2, 97, 0.88, 0.03]]);
    const split = parseDocument("Passport", lines, {
        idDocument: idDocument({ LAST_NAME: ["ERIKSSON", 98], FIRST_NAME: ["ANNA", 97], MIDDLE_NAME: ["MARIA", 96] }),
    });
    assert.equal(split.fields.fullName.confidence, 96);
    const together = parseDocument("Passport", lines, { idDocument: idDocument({ LAST_NAME: ["ERIKSSON", 98], FIRST_NAME: ["ANNA MARIA", 97] }) });
    assert.equal(together.fields.fullName.confidence, 97);
});

test("Passport second read: AnalyzeID's name can't confirm its own MRZ line 1", () => {
    const unreadName = PRINTED_PAGE.filter((line) => line[0] !== "ERIKSSON" && line[0] !== "ANNA MARIA");
    const second = idDocument({
        MRZ_CODE: [`${MRZ_1.replace("ERIKSSON", "ERIKSSUN")}\n${MRZ_2}`, 75],
        LAST_NAME: ["ERIKSSUN", 98],
        FIRST_NAME: ["ANNA", 97],
        MIDDLE_NAME: ["MARIA", 97],
    });
    const result = parseDocument("Passport", responseOf(unreadName), { idDocument: second });
    assert.equal(result.fields.fullName.value, "ANNA MARIA ERIKSSUN");
    assert.equal(result.fields.fullName.confidence, 75);
    assert.equal(result.overallConfidence, 75);
});

test("Passport second read: AnalyzeID confirms its MRZ line 1 when the printed page reads the same name", () => {
    const second = idDocument({
        MRZ_CODE: [`${MRZ_1}\n${MRZ_2}`, 75],
        LAST_NAME: ["ERIKSSON", 98],
        FIRST_NAME: ["ANNA", 97],
        MIDDLE_NAME: ["MARIA", 97],
    });
    const result = parseDocument("Passport", responseOf(pageWith("ERIKSSON", "ERIKSSON", 60)), { idDocument: second });
    assert.equal(result.fields.fullName.value, "ANNA MARIA ERIKSSON");
    assert.equal(result.fields.fullName.confidence, 98);
});

test("readIdDocument copes with an empty response", () => {
    assert.deepEqual(readIdDocument({}), { mrzLines: [], lastName: undefined, givenNames: undefined });
});

// ---------- Mock IDs, with responses saved from live Textract on 2026-11-05 ----------

const readMockPassport = (name) => {
    const { detect, analyzeId } = savedTestId(name);
    const first = parseDocument("Passport", detect);
    return first.overallConfidence >= 90 || !analyzeId
        ? first
        : parseDocument("Passport", detect, { idDocument: readIdDocument(analyzeId) });
};

for (const name of testIdsIn("passport")) {
    test(`Mock ${name}: every field read, above the threshold`, () => {
        const result = readMockPassport(name);
        assert.deepEqual(result.missing, []);
        assert.ok(result.overallConfidence >= 90, `overall ${result.overallConfidence}`);
    });
}

for (const [name, missing] of [
    ["fail/passport/passport-blurred.png", 6],
    ["fail/passport/passport-glare-over-mrz.png", 6],
    ["fail/passport/passport-wrong-mrz-check-digit.png", 1],
]) {
    test(`Mock ${name}: still fails, with ${missing} missing`, () => {
        const result = readMockPassport(name);
        assert.equal(result.missing.length, missing);
        assert.equal(result.overallConfidence, 0);
    });
}

// ---------- NRIC gender second read ----------

const NRIC_LINES = [
    ["S1234567D", 99, 0.1, 0.3],
    ["Name", 99, 0.2, 0.3],
    ["TAN AH KOW", 99, 0.25, 0.3],
    ["Date of birth", 99, 0.4, 0.3],
    ["01-01-1990", 99, 0.45, 0.3],
    ["Sex", 99, 0.4, 0.7],
    ["M", 89.84, 0.45, 0.7],
    ["Country/Place of birth", 99, 0.6, 0.3],
    ["SINGAPORE", 99, 0.65, 0.3],
];
/** A query response with these answers to one alias (GENDER by default), as Textract links them. */
const aliasAnswers = (alias, pairs) => {
    const results = pairs.map(([Text, Confidence], i) => ({ BlockType: "QUERY_RESULT", Id: `${alias}-${i}`, Text, Confidence }));
    const query = { BlockType: "QUERY", Id: `${alias}-q`, Query: { Alias: alias }, Relationships: results.length ? [{ Type: "ANSWER", Ids: results.map((r) => r.Id) }] : [] };
    return [query, ...results];
};
const answers = (...pairs) => ({ Blocks: aliasAnswers("GENDER", pairs) });
const query = (byAlias) => ({ Blocks: Object.entries(byAlias).flatMap(([alias, pairs]) => aliasAnswers(alias, pairs)) });
const lowGenderNric = () => parseDocument("NRIC", responseOf(NRIC_LINES));
const confirm = (query, parsed = lowGenderNric()) => confirmNric(parsed, query, EXPECTED_FIELDS.NRIC);

test("NRIC gender: an agreeing query answer raises the field and the overall confidence", () => {
    assert.equal(lowGenderNric().overallConfidence, 89.84);
    const result = confirm(answers(["M", 100]));
    assert.equal(result.fields.gender.value, "Male");
    assert.equal(result.fields.gender.confidence, 100);
    assert.equal(result.overallConfidence, 99);
});

test("NRIC gender: the overall confidence is still the lowest field", () => {
    const lowName = NRIC_LINES.map((l) => (l[0] === "TAN AH KOW" ? ["TAN AH KOW", 87, l[2], l[3]] : l));
    const result = confirm(answers(["M", 100]), parseDocument("NRIC", responseOf(lowName)));
    assert.equal(result.overallConfidence, 87);
});

test("NRIC gender: a different answer changes nothing", () => {
    const parsed = lowGenderNric();
    assert.deepEqual(confirm(answers(["F", 100]), parsed), parsed);
});

test("NRIC gender: an unclear or conflicting answer changes nothing", () => {
    const parsed = lowGenderNric();
    assert.deepEqual(confirm(answers(["-", 100]), parsed), parsed);
    assert.deepEqual(confirm(answers(["M", 100], ["F", 90]), parsed), parsed);
    assert.deepEqual(confirm(answers(), parsed), parsed);
    assert.deepEqual(confirm({}, parsed), parsed);
});

test("NRIC gender: a low-confidence answer never lowers or falsely raises the score", () => {
    const result = confirm(answers(["M", 45]));
    assert.equal(result.fields.gender.confidence, 89.84);
    assert.equal(result.overallConfidence, 89.84);
});

const lowNameNric = () =>
    parseDocument("NRIC", responseOf(NRIC_LINES.map((l) => (l[0] === "TAN AH KOW" ? ["TAN AH KOW", 87.88, l[2], l[3]] : l === NRIC_LINES[6] ? ["M", 99, l[2], l[3]] : l))));

test("NRIC name: an answer with the whole name raises the name parts and the overall confidence", () => {
    const parsed = lowNameNric();
    assert.equal(parsed.overallConfidence, 87.88);
    const result = confirmNric(parsed, query({ NAME: [["Tan  Ah Kow", 98]] }), EXPECTED_FIELDS.NRIC);
    for (const key of ["fullName", "firstName", "lastName"]) assert.equal(result.fields[key].confidence, 98);
    assert.equal(result.fields.gender.confidence, 99);
    assert.equal(result.overallConfidence, 98);
});

test("NRIC name: a partial, different or conflicting answer changes nothing", () => {
    const parsed = lowNameNric();
    const check = (pairs) => assert.deepEqual(confirmNric(parsed, query({ NAME: pairs }), EXPECTED_FIELDS.NRIC), parsed);
    check([["TAN", 99]]);
    check([["TAN AH KOW 01-01-1990", 99]]);
    check([["TAN AH KAW", 99]]);
    check([["TAN AH KOW", 99], ["TAN AH KAW", 90]]);
    check([]);
});

test("NRIC name: an answer to the sex question never confirms the name", () => {
    const parsed = lowNameNric();
    const result = confirmNric(parsed, query({ GENDER: [["TAN AH KOW", 99]] }), EXPECTED_FIELDS.NRIC);
    assert.equal(result.fields.fullName.confidence, 87.88);
    assert.equal(result.overallConfidence, 87.88);
});

test("NRIC query: name and gender are confirmed together, each on its own answer", () => {
    const parsed = parseDocument("NRIC", responseOf(NRIC_LINES.map((l) => (l[0] === "TAN AH KOW" ? ["TAN AH KOW", 87.88, l[2], l[3]] : l))));
    const both = confirmNric(parsed, query({ GENDER: [["M", 100]], NAME: [["TAN AH KOW", 98]] }), EXPECTED_FIELDS.NRIC);
    assert.equal(both.overallConfidence, 98);
    const genderOnly = confirmNric(parsed, query({ GENDER: [["M", 100]], NAME: [["TAN", 98]] }), EXPECTED_FIELDS.NRIC);
    assert.equal(genderOnly.fields.gender.confidence, 100);
    assert.equal(genderOnly.overallConfidence, 87.88);
});

for (const name of testIdsIn("ic")) {
    test(`Mock ${name}: every field read, above the threshold`, () => {
        const { detect, nricQuery } = savedTestId(name);
        const first = parseDocument("NRIC", detect);
        const result = nricQuery ? confirmNric(first, nricQuery, EXPECTED_FIELDS.NRIC) : first;
        assert.deepEqual(result.missing, []);
        assert.ok(result.overallConfidence >= 90, `overall ${result.overallConfidence}`);
    });
}

for (const name of [
    "fail/ic/ic-blurred.png",
    "fail/ic/ic-cropped-bottom.png",
    "fail/ic/ic-glare-over-number-and-name.png",
    "fail/ic/ic-wrong-check-letter.png",
]) {
    test(`Mock ${name}: still fails`, () => {
        const result = parseDocument("NRIC", savedTestId(name).detect);
        assert.ok(result.missing.length > 0);
        assert.equal(result.overallConfidence, 0);
    });
}

test("Passport: no MRZ found means every field is missing", () => {
    const result = parseDocument("Passport", responseOf([["SWEDEN"], ["PASSPORT"]]));
    assert.equal(result.missing.length, 6);
    assert.equal(result.overallConfidence, 0);
});

// ---------- General ----------

test("an empty Textract response gives no fields and confidence 0", () => {
    const result = parseDocument("NRIC", { Blocks: [] });
    assert.equal(result.missing.length, 5);
    assert.equal(result.overallConfidence, 0);
});

test("unsupported docType is rejected", () => {
    assert.throws(() => parseDocument("DriverLicence", { Blocks: [] }), /Unsupported docType/);
});

test("splitFullName proposes a first/last name split", () => {
    assert.deepEqual(splitFullName("TAN AH KOW", { surnameFirst: true }), { firstName: "AH KOW", lastName: "TAN" });
    assert.deepEqual(splitFullName("JOHN PETER SMITH"), { firstName: "JOHN PETER", lastName: "SMITH" });
    assert.deepEqual(splitFullName("SMITH, JOHN PETER"), { firstName: "JOHN PETER", lastName: "SMITH" });
    assert.deepEqual(splitFullName("MADONNA"), { firstName: "MADONNA", lastName: null });
    // Malay and Indian names: given name first, then the "son/daughter of" part.
    assert.deepEqual(splitFullName("KAVITHA D/O RAMASAMY", { surnameFirst: true }), { firstName: "KAVITHA", lastName: "D/O RAMASAMY" });
    assert.deepEqual(splitFullName("RAJ KUMAR S/O SUBRAMANIAM", { surnameFirst: true }), { firstName: "RAJ KUMAR", lastName: "S/O SUBRAMANIAM" });
    assert.deepEqual(splitFullName("NUR AISYAH BINTE RAHMAN", { surnameFirst: true }), { firstName: "NUR AISYAH", lastName: "BINTE RAHMAN" });
    assert.deepEqual(splitFullName("Ahmad bin Ismail", { surnameFirst: true }), { firstName: "Ahmad", lastName: "bin Ismail" });
    assert.deepEqual(splitFullName("MUTHU A/L RAJU"), { firstName: "MUTHU", lastName: "A/L RAJU" });
});

// ---------- NRIC back (address) ----------

test("NRIC back specimen: address block and postal code, upright or sideways", () => {
    for (const image of ["nric-specimen-back.png", "nric-specimen-back-sideways.png"]) {
        const fields = parseNricBack(savedResponse(image));
        assert.deepEqual(values(fields), { postalCode: "123456", address: "BLK 123 EXAMPLE AVENUE 4, #05-67" }, image);
        assert.ok(fields.address.confidence > 99, image);
    }
});

test("NRIC back: no readable postal line means no address at all", () => {
    assert.deepEqual(parseNricBack(savedResponse("nric-specimen-back-glare.png")), {});
    assert.deepEqual(parseNricBack({ Blocks: [] }), {});
});

test("NRIC back: the barcode number, ID number and date of issue never join the address", () => {
    const fields = parseNricBack(responseOf([
        ["12345678901234", 0.05, 0.05],
        ["S1234567D", 0.05, 0.12],
        ["10 EXAMPLE STREET", 0.05, 0.2],
        ["SINGAPORE 654321", 0.05, 0.26],
        ["Date of issue", 0.05, 0.4],
    ]));
    assert.deepEqual(values(fields), { postalCode: "654321", address: "10 EXAMPLE STREET" });
});

test("NRIC back: text before SINGAPORE on the postal line is part of the address", () => {
    const fields = parseNricBack(responseOf([
        ["BLK 5 EXAMPLE ROAD", 0.05, 0.2],
        ["#01-02 SINGAPORE 100005", 0.05, 0.26],
    ]));
    assert.equal(fields.address.value, "BLK 5 EXAMPLE ROAD, #01-02");
    assert.equal(fields.postalCode.value, "100005");
});
