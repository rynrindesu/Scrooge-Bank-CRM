'use strict';

const { AGENT_A } = require('./helpers');

const CLIENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function storedClient(overrides = {}) {
  return {
    clientId: CLIENT_ID, fullName: 'Example Client', assignedAgentId: AGENT_A,
    email: 'old@example.test', phoneNumber: '+6591112222', status: 'Active',
    verificationStatus: 'Verified', createdAt: '2026-01-01T00:00:00.000Z',
    firstName: null, lastName: null, createdBy: AGENT_A, onboardingJobId: null,
    identityType: 'NRIC', identityNumber: 'S1234567D', dateOfBirth: '1990-01-02',
    gender: 'Female', countryOfBirth: null, nationality: null, address: '123 Example Road',
    city: 'Singapore', state: 'Singapore', country: 'Singapore', postalCode: '123456',
    employmentStatus: 'Student', occupation: null, employerName: null,
    sourceOfIncome: 'Family Support', annualIncomeBracket: 'Below SGD 30,000', deactivationReason: null,
    updatedAt: '2026-01-01T00:00:00.000Z', ...overrides
  };
}

module.exports = { CLIENT_ID, storedClient };
