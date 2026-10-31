"use strict";
/**
 * The standard country list (ISO 3166-1, plus Kosovo) for every country field:
 * nationality, countryOfBirth and the address country. The stored value is
 * always the list's `name`, so "SG", "sgp", "singapore" and "Singaporean" all
 * become "Singapore". The frontend reads the same countries.json, so the form
 * and the API agree on what each spelling means.
 */
const COUNTRIES = require("./countries.json");

// Singapore first, then the rest of ASEAN, then everything else A–Z.
const ASEAN = ["SG", "BN", "KH", "ID", "LA", "MY", "MM", "PH", "TH", "TL", "VN"];

/**
 * Comparison key: case, accents, punctuation and spacing are ignored,
 * "St" means "Saint" and a leading "The" is dropped.
 */
function countryKey(value) {
    return String(value)
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[.'’]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/^the /, "")
        .replace(/\bst\b/g, "saint");
}

const byKey = new Map();
for (const country of COUNTRIES) {
    for (const spelling of [country.name, country.code, country.alpha3, ...country.aliases]) {
        byKey.set(countryKey(spelling), country);
    }
}

/** The country a spelling refers to, or null when it isn't on the list. */
function findCountry(value) {
    if (typeof value !== "string") return null;
    return byKey.get(countryKey(value)) || null;
}

/** The stored name for a spelling, or null when it isn't on the list. */
function toCountryName(value) {
    const country = findCountry(value);
    return country ? country.name : null;
}

module.exports = { COUNTRIES, ASEAN, countryKey, findCountry, toCountryName };
