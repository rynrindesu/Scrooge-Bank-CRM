import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { COUNTRY_OPTIONS, ASEAN_COUNT, searchCountries, toCountryName } from '../src/countries.js';

const shared = createRequire(import.meta.url)('../../shared/countries');

test('the form accepts exactly the spellings client-service accepts', () => {
    for (const country of shared.COUNTRIES) {
        for (const spelling of [country.name, country.code, country.alpha3, ...country.aliases]) {
            for (const variant of [spelling, spelling.toLowerCase(), spelling.toUpperCase()]) {
                assert.equal(toCountryName(variant), shared.toCountryName(variant), variant);
            }
        }
    }
    for (const value of ['Utopia', 'UTO', '', 'Korea']) assert.equal(toCountryName(value), null, value);
});

test('the full list starts with Singapore, then the rest of ASEAN A–Z, then everyone else A–Z', () => {
    assert.equal(COUNTRY_OPTIONS.length, shared.COUNTRIES.length);
    assert.deepEqual(COUNTRY_OPTIONS.slice(0, ASEAN_COUNT).map(country => country.name), [
        'Singapore', 'Brunei', 'Cambodia', 'Indonesia', 'Laos', 'Malaysia', 'Myanmar',
        'Philippines', 'Thailand', 'Timor-Leste', 'Vietnam'
    ]);
    const rest = COUNTRY_OPTIONS.slice(ASEAN_COUNT).map(country => country.name);
    assert.equal(rest[0], 'Afghanistan');
    assert.equal(rest[1], 'Åland Islands', 'accents sort with their base letter');
    assert.equal(rest.at(-1), 'Zimbabwe');
});

test('codes, names and nationality words find the country first, whatever the case', () => {
    for (const [typed, first] of [
        ['sg', 'Singapore'], ['SGP', 'Singapore'], ['singapore', 'Singapore'], ['Singaporean', 'Singapore'],
        ['us', 'United States'], ['uk', 'United Kingdom'], ['in', 'India'], ['my', 'Malaysia'],
        ['british', 'United Kingdom'], ['filipino', 'Philippines'], ['viet', 'Vietnam'], ['cote', "Côte d'Ivoire"]
    ]) {
        assert.equal(searchCountries(typed)[0].name, first, typed);
    }
});

test('partial names suggest every country they could be, ASEAN first', () => {
    const names = searchCountries('ma').map(country => country.name);
    // "MA" is Morocco's code, so it is an exact match; then names starting with it, ASEAN first.
    assert.deepEqual(names.slice(0, 4), ['Morocco', 'Malaysia', 'Macao', 'Madagascar']);
    assert.ok(names.includes('Malta') && names.includes('Mali'));
    assert.ok(searchCountries('korea').map(country => country.name).includes('South Korea'), 'a word inside the name matches');
    assert.ok(searchCountries('guinea').map(country => country.name).includes('Papua New Guinea'));
    assert.deepEqual(searchCountries('zzz'), []);
    assert.equal(searchCountries('').length, COUNTRY_OPTIONS.length);
});
