import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { getExampleNumber } from 'libphonenumber-js/max';
import { COUNTRY_OPTIONS } from '../src/countries.js';
import { PHONE_COUNTRIES, joinPhone, phoneCountryLabel, phoneIssue, phoneLengths, searchPhoneCountries, splitPhone } from '../src/phone.js';

const examples = createRequire(import.meta.url)('libphonenumber-js/examples.mobile.json');
// client-service/src/clients/validation.js, which this form must never contradict.
const API_PHONE = /^\+[1-9]\d{9,14}$/;

test('the country list keeps the nationality field order, without places that have no phone plan', () => {
    const missing = COUNTRY_OPTIONS.filter(country => !PHONE_COUNTRIES.some(item => item.code === country.code)).map(country => country.code);
    assert.deepEqual(missing.sort(), ['AQ', 'BV', 'GS', 'HM', 'PN', 'TF', 'UM']);
    const allowed = COUNTRY_OPTIONS.filter(country => !missing.includes(country.code)).map(country => country.code);
    assert.deepEqual(PHONE_COUNTRIES.map(country => country.code), allowed);
    assert.equal(PHONE_COUNTRIES[0].code, 'SG');
    assert.equal(phoneCountryLabel('SG'), '+65 Singapore');
});

test('search finds a country by name, ISO code, nationality or dial code', () => {
    const first = text => searchPhoneCountries(text)[0]?.name;
    assert.equal(first('mal'), 'Malaysia');
    assert.equal(first('gb'), 'United Kingdom');
    assert.equal(first('Singaporean'), 'Singapore');
    assert.equal(first('65'), 'Singapore');
    assert.equal(first('+65'), 'Singapore');
    assert.ok(searchPhoneCountries('1').some(country => country.code === 'US'));
    assert.ok(searchPhoneCountries('+1').every(country => country.dial.startsWith('+1')));
    assert.equal(searchPhoneCountries('Utopia').length, 0);
    assert.equal(searchPhoneCountries('Antarctica').length, 0);
    assert.equal(searchPhoneCountries(''), PHONE_COUNTRIES);
});

test('values are stored exactly as before: + code and digits, nothing else', () => {
    assert.equal(joinPhone('SG', '91234567'), '+6591234567');
    assert.equal(joinPhone('SG', '9123 4567'), '+6591234567');
    assert.equal(joinPhone('SG', '9123-4567'), '+6591234567');
    assert.equal(joinPhone('SG', ''), '+65');
    assert.equal(joinPhone('US', '(415) 555-2671'), '+14155552671');
});

test('a trunk prefix is not stored after the country code', () => {
    assert.equal(joinPhone('GB', '07911 123456'), '+447911123456');
    assert.equal(joinPhone('MY', '012 345 6789'), '+60123456789');
    assert.equal(phoneIssue('GB', '07911 123456'), '');
});

test('a stored value splits into its country and local number', () => {
    assert.deepEqual(splitPhone('+6591234567'), { code: 'SG', national: '91234567' });
    assert.deepEqual(splitPhone('+65'), { code: 'SG', national: '' });
    assert.deepEqual(splitPhone(''), { code: 'SG', national: '' });
    assert.deepEqual(splitPhone('+14155552671'), { code: 'US', national: '4155552671' });
    assert.deepEqual(splitPhone('+1'), { code: 'US', national: '' });
    assert.deepEqual(splitPhone('+447400123456'), { code: 'GB', national: '7400123456' });
    // Shared code: +44 7911 is a Guernsey range. The stored value is unaffected either way.
    assert.deepEqual(splitPhone('+447911123456'), { code: 'GG', national: '7911123456' });
    assert.deepEqual(splitPhone('+60'), { code: 'MY', national: '' });
});

test('Singapore numbers must have exactly 8 digits; toll-free lengths do not count', () => {
    assert.deepEqual(phoneLengths('SG'), [8]);
    assert.equal(phoneIssue('SG', '91234567'), '');
    for (const wrong of ['9123456', '912345678', '9123456789', '18001234567']) {
        assert.equal(phoneIssue('SG', wrong), 'Singapore numbers have 8 digits.', wrong);
    }
});

test('the length follows the selected country', () => {
    assert.equal(phoneIssue('MY', '123456789'), '');
    assert.equal(phoneIssue('MY', '91234567'), '');
    assert.match(phoneIssue('MY', '1234567'), /^Malaysia numbers have 8–10 digits\.$/);
    assert.equal(phoneIssue('US', '4155552671'), '');
    assert.equal(phoneIssue('US', '91234567'), 'United States numbers have 10 digits.');
    assert.equal(phoneIssue('SG', '4155552671'), 'Singapore numbers have 8 digits.');
    assert.equal(phoneIssue('SG', ''), '', 'an empty number is left to the required check');
});

test('every number the form accepts is also accepted by client-service', () => {
    let checked = 0;
    for (const { code } of PHONE_COUNTRIES) {
        const example = getExampleNumber(code, examples);
        if (!example) continue;
        const national = String(example.nationalNumber);
        if (phoneIssue(code, national)) continue;
        checked += 1;
        assert.match(joinPhone(code, national), API_PHONE, code);
    }
    assert.ok(checked > 200, `only ${checked} countries checked`);
});

test('every country accepts its own example mobile number, unless the API limit rules it out', () => {
    const blockedByApi = [];
    for (const { code, dial } of PHONE_COUNTRIES) {
        const example = getExampleNumber(code, examples);
        if (!example) continue;
        const national = String(example.nationalNumber);
        const issue = phoneIssue(code, national);
        if (issue) {
            assert.match(issue, /10–15 digits including the country code/, `${code} ${national}: ${issue}`);
            blockedByApi.push(code);
            continue;
        }
        const stored = joinPhone(code, national);
        assert.equal(stored, `${dial}${national}`, code);
        const split = splitPhone(stored);
        assert.equal(joinPhone(split.code, split.national), stored, code);
    }
    for (const code of ['CK', 'FK', 'FO', 'GL', 'NC', 'NF', 'SH']) assert.ok(blockedByApi.includes(code), code);
});
