// Phone numbers on the client forms: a country picker plus a local number, stored
// together as one "+<country code><number>" string, the format client-service keeps.
// Calling codes and valid lengths come from libphonenumber-js (Google's phone metadata).
import { Metadata, getCountries, getCountryCallingCode, parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { COUNTRY_OPTIONS, searchCountries } from './countries.js';

export const DEFAULT_PHONE_COUNTRY = 'SG';

const supported = new Set(getCountries());

/** COUNTRY_OPTIONS in the same order, with each dial code. Places with no phone plan are left out. */
export const PHONE_COUNTRIES = COUNTRY_OPTIONS
    .filter(country => supported.has(country.code))
    .map(country => ({ code: country.code, name: country.name, dial: `+${getCountryCallingCode(country.code)}` }));

const byCode = new Map(PHONE_COUNTRIES.map(country => [country.code, country]));
const metadata = new Metadata();

/** What the closed country box shows. The code comes first so a long name can't hide it. */
export function phoneCountryLabel(code) {
    const country = byCode.get(code);
    return country ? `${country.dial} ${country.name}` : '';
}

/** Countries matching a name, ISO code or nationality, or a dial code ("65", "+65"). */
export function searchPhoneCountries(text) {
    const typed = String(text ?? '').trim();
    if (typed === '' || typed === '+') return PHONE_COUNTRIES;
    if (/^\+?[\d\s]+$/.test(typed)) {
        const dial = `+${typed.replace(/\D/g, '')}`;
        const matches = PHONE_COUNTRIES.filter(country => country.dial.startsWith(dial));
        return [...matches.filter(country => country.dial === dial), ...matches.filter(country => country.dial !== dial)];
    }
    return searchCountries(typed).map(country => byCode.get(country.code)).filter(Boolean);
}

const onlyDigits = text => String(text ?? '').replace(/\D/g, '');

/**
 * The number without its trunk prefix, as it follows the country code:
 * UK "07911 123456" is 7911123456. A number too short to parse stays as typed.
 */
function nationalDigits(code, text) {
    const digits = onlyDigits(text);
    if (!digits) return '';
    return parsePhoneNumberFromString(digits, code)?.nationalNumber ?? digits;
}

/** The stored form: "+6591234567", or just "+65" while the number is empty. */
export function joinPhone(code, text) {
    return `${byCode.get(code).dial}${nationalDigits(code, text)}`;
}

/** Which country and local number a stored value holds. Shared codes such as +1 use the number, then the code's main country. */
export function splitPhone(value) {
    const digits = onlyDigits(value);
    if (!String(value ?? '').trim().startsWith('+') || !digits) return { code: DEFAULT_PHONE_COUNTRY, national: digits };
    const parsed = parsePhoneNumberFromString(`+${digits}`);
    if (parsed?.country && byCode.has(parsed.country) && parsed.number === `+${digits}`) {
        return { code: parsed.country, national: String(parsed.nationalNumber) };
    }
    const dial = PHONE_COUNTRIES.map(country => country.dial.slice(1))
        .filter(candidate => digits.startsWith(candidate))
        .sort((a, b) => b.length - a.length)[0];
    if (!dial) return { code: DEFAULT_PHONE_COUNTRY, national: digits };
    const main = metadata.getCountryCodesForCallingCode(dial)?.find(code => byCode.has(code));
    const code = main ?? PHONE_COUNTRIES.find(country => country.dial === `+${dial}`).code;
    return { code, national: digits.slice(dial.length) };
}

/** Lengths of mobile and landline numbers. Toll-free ones don't count: a client can't use one. */
export function phoneLengths(code) {
    metadata.selectNumberingPlan(code);
    const lengths = new Set(['MOBILE', 'FIXED_LINE'].flatMap(type => metadata.type(type)?.possibleLengths?.() ?? []));
    return [...(lengths.size ? lengths : metadata.numberingPlan.possibleLengths())].sort((a, b) => a - b);
}

function describeLengths(lengths) {
    const last = lengths[lengths.length - 1];
    if (lengths.length === 1) return `${last} digits`;
    if (last - lengths[0] === lengths.length - 1 && lengths.length > 2) return `${lengths[0]}–${last} digits`;
    return `${lengths.slice(0, -1).join(', ')} or ${last} digits`;
}

/** Why this number can't be saved for this country, or '' if it can. An empty number is left to `required`. */
export function phoneIssue(code, text) {
    const national = nationalDigits(code, text);
    if (!national) return '';
    const country = byCode.get(code);
    const lengths = phoneLengths(code);
    if (!lengths.includes(national.length)) return `${country.name} numbers have ${describeLengths(lengths)}.`;
    // Matches client-service, which accepts 10–15 digits including the country code.
    const total = country.dial.length - 1 + national.length;
    if (total < 10 || total > 15) return 'This number can’t be saved: phone numbers must have 10–15 digits including the country code.';
    return '';
}
