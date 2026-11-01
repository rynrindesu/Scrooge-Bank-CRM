'use strict';

const fs = require('node:fs');
const path = require('node:path');
const image = fs.readFileSync(path.join(__dirname,
  '../../documents-service/lambdas/extraction/fixtures/images/nric-specimen-front.png'));
function input(overrides = {}) {
  return {
    fullName: 'Example Client', firstName: '', lastName: '', identityType: 'NRIC',
    identityNumber: 'S1234567D', dateOfBirth: '1990-01-02', gender: 'Female',
    countryOfBirth: '', nationality: 'Singapore', email: 'manual@example.test', phoneNumber: '+6591112222',
    address: '123 Example Road', city: 'Singapore', state: 'Singapore', country: 'Singapore',
    postalCode: '123456', employmentStatus: 'Student', occupation: '', employerName: '',
    sourceOfIncome: 'Family Support', annualIncomeBracket: 'Below SGD 30,000', expiryDate: '',
    reviewed: true, ...overrides
  };
}
function form(payload = input(), bytes = image) {
  const data = new FormData();
  data.append('payload', JSON.stringify(payload));
  // Intentionally misleading name/type: the server must use the file bytes.
  if (bytes !== null) data.append('document', new Blob([bytes], { type: 'text/plain' }), 'specimen.txt');
  return data;
}
module.exports = { input, image, form };
