'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { COUNTRIES, ASEAN, countryKey, findCountry, toCountryName } = require('../countries');

test('the list has every ISO 3166-1 country plus Kosovo, each with unique codes', () => {
  assert.equal(COUNTRIES.length, 250);
  for (const field of ['code', 'alpha3', 'name']) {
    assert.equal(new Set(COUNTRIES.map(country => country[field])).size, COUNTRIES.length, field);
  }
  for (const country of COUNTRIES) {
    assert.match(country.code, /^[A-Z]{2}$/);
    assert.match(country.alpha3, /^[A-Z]{3}$/);
    // nationality is varchar(50), the narrowest country column.
    assert.ok(country.name.length <= 50, country.name);
  }
});

test('no spelling points at two different countries', () => {
  const seen = new Map();
  for (const country of COUNTRIES) {
    for (const spelling of [country.name, country.code, country.alpha3, ...country.aliases]) {
      const key = countryKey(spelling);
      assert.ok(!seen.has(key) || seen.get(key) === country.name, `"${spelling}" is both ${seen.get(key)} and ${country.name}`);
      seen.set(key, country.name);
    }
  }
});

test('codes, names and nationality words map to one stored name, whatever the case', () => {
  for (const spelling of ['SG', 'sg', 'SGP', 'sgp', 'Singapore', 'SINGAPORE', ' singapore ', 'Singaporean', 'S.G.']) {
    assert.equal(toCountryName(spelling), 'Singapore', spelling);
  }
  assert.equal(toCountryName('u.s.a.'), 'United States');
  assert.equal(toCountryName('uk'), 'United Kingdom');
  assert.equal(toCountryName('Viet Nam'), 'Vietnam');
  assert.equal(toCountryName('cote d’ivoire'), "Côte d'Ivoire");
  assert.equal(toCountryName('St. Lucia'), 'Saint Lucia');
  assert.equal(toCountryName('The Netherlands'), 'Netherlands');
  assert.equal(toCountryName('Bosnia & Herzegovina'), 'Bosnia and Herzegovina');
});

test('passport MRZ nationality codes resolve, including the ICAO exceptions', () => {
  assert.equal(toCountryName('D'), 'Germany');
  assert.equal(toCountryName('GBD'), 'United Kingdom');
  assert.equal(toCountryName('RKS'), 'Kosovo');
  assert.equal(toCountryName('MYS'), 'Malaysia');
});

test('values that are not on the list are rejected', () => {
  for (const value of ['Utopia', 'UTO', '', 'Korea', 'Dominican', 'XX', null, undefined, 42]) {
    assert.equal(toCountryName(value), null, String(value));
  }
  assert.equal(findCountry('Utopia'), null);
});

test('ASEAN codes are all on the list, with Singapore first', () => {
  assert.equal(ASEAN[0], 'SG');
  for (const code of ASEAN) assert.ok(COUNTRIES.some(country => country.code === code), code);
});

test('the package root exports the helpers', () => {
  assert.equal(require('@crm/shared').toCountryName, toCountryName);
  assert.equal(require('@crm/shared/countries').COUNTRIES, COUNTRIES);
});
