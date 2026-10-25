// Country search for the nationality, country-of-birth and address-country fields.
// The list is @crm/shared's countries.json, the one client-service validates against,
// so every spelling the form accepts is one the API accepts too.
import COUNTRIES from '../../shared/countries/countries.json' with { type: 'json' };

// Matches shared/countries/index.js: Singapore first, then the rest of ASEAN.
const ASEAN = ['SG', 'BN', 'KH', 'ID', 'LA', 'MY', 'MM', 'PH', 'TH', 'TL', 'VN'];

/** Same comparison key as client-service: case, accents and punctuation don't matter. */
export function countryKey(value) {
    return String(value)
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[.'’]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/^the /, '')
        .replace(/\bst\b/g, 'saint');
}

const entries = COUNTRIES.map(country => ({
    country,
    name: countryKey(country.name),
    codes: [country.code, country.alpha3].map(countryKey),
    aliases: country.aliases.map(countryKey),
}));
const byKey = new Map();
for (const entry of entries) {
    for (const key of [entry.name, ...entry.codes, ...entry.aliases]) byKey.set(key, entry.country);
}

const aseanRank = code => ASEAN.indexOf(code);
const isAsean = country => aseanRank(country.code) >= 0;
const byName = (a, b) => countryKey(a.name).localeCompare(countryKey(b.name));

/** Singapore, the rest of ASEAN A–Z, then every other country A–Z. */
export const COUNTRY_OPTIONS = [
    ...COUNTRIES.filter(country => country.code === 'SG'),
    ...COUNTRIES.filter(country => isAsean(country) && country.code !== 'SG').sort(byName),
    ...COUNTRIES.filter(country => !isAsean(country)).sort(byName),
];
/** How many options at the top of COUNTRY_OPTIONS are ASEAN members. */
export const ASEAN_COUNT = ASEAN.length;

const order = new Map(COUNTRY_OPTIONS.map((country, index) => [country.code, index]));

/** The stored country name for any accepted spelling ("sg", "SGP", "Singaporean"), or null. */
export function toCountryName(value) {
    if (typeof value !== 'string') return null;
    return byKey.get(countryKey(value))?.name ?? null;
}

/**
 * Countries matching what the agent typed, best match first:
 * an exact name, code or alias; a name starting with the text; a word in the name
 * starting with it; an alias starting with it; then a name containing it.
 * Ties keep the list order, so Singapore and ASEAN come before the rest.
 */
export function searchCountries(text) {
    const query = countryKey(text ?? '');
    if (!query) return COUNTRY_OPTIONS;
    const rank = entry => {
        if (entry.name === query || entry.codes.includes(query) || entry.aliases.includes(query)) return 0;
        if (entry.name.startsWith(query)) return 1;
        if (entry.name.split(' ').some(word => word.startsWith(query))) return 2;
        if (entry.aliases.some(alias => alias.startsWith(query))) return 3;
        if (entry.name.includes(query)) return 4;
        return -1;
    };
    return entries
        .map(entry => ({ country: entry.country, rank: rank(entry) }))
        .filter(match => match.rank >= 0)
        .sort((a, b) => a.rank - b.rank || order.get(a.country.code) - order.get(b.country.code))
        .map(match => match.country);
}
