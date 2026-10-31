"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    parseDocument,
    decideStatus,
    splitFullName,
    isValidNric,
    mrzCheckDigit,
    parseNricBack,
} = require("../../src/parser");
const { savedResponse, responseOf, turned } = require("./helpers");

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
    assert.equal(result.fields.fullName.confidence, 94.03);
    assert.equal(result.fields.idNumber.confidence, 99.93);
    assert.deepEqual(result.missing, []);
    // Lowest expected field: the name line (94.03).
    assert.equal(result.overallConfidence, 94.03);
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
        nationality: "UTO",
        expiryDate: "2012-04-15",
        firstName: "ANNA MARIA",
        lastName: "ERIKSSON",
    });
    assert.deepEqual(result.missing, []);
    // MRZ line 1 was read at 82.55%: lowest field, below the default threshold of 90.
    assert.equal(result.fields.fullName.confidence, 82.55);
    assert.equal(result.overallConfidence, 82.55);
});

test("NRIC specimen photographed sideways: same values as upright, still ExtractionReady", () => {
    const upright = parseDocument("NRIC", savedResponse("nric-specimen-front.png"));
    const result = parseDocument("NRIC", savedResponse("nric-specimen-sideways.png"));

    assert.deepEqual(values(result.fields), values(upright.fields));
    assert.deepEqual(result.missing, []);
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
            ["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<"],
            ["L898902C46UTO7408122F1204159ZE184226B<<<<<10"],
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
            ["L898902C36UTO74O8122F12O4159ZE184226B<<<<<10"],
        ]),
    );
    assert.equal(result.fields.lastName.value, "ERIKSSON");
    assert.equal(result.fields.dateOfBirth.value, "1974-08-12");
    assert.equal(result.fields.expiryDate.value, "2012-04-15");
});

test("Passport: no MRZ found means every field is missing", () => {
    const result = parseDocument("Passport", responseOf([["UTOPIA"], ["PASSPORT"]]));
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
