import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDITABLE_FIELDS, changedFields, editFailure, editValues } from '../src/client-edit.js';

const client = {
    clientId: 'id', fullName: 'Example Client', firstName: null, lastName: null, dateOfBirth: '1990-01-02',
    gender: 'Female', countryOfBirth: null, nationality: null, email: 'old@example.test', phoneNumber: '+6591112222',
    address: '123 Example Road', city: 'Singapore', state: 'Singapore', country: 'Singapore', postalCode: '123456',
    employmentStatus: 'Student', occupation: null, employerName: null, sourceOfIncome: 'Salary',
    annualIncomeBracket: 'Below SGD 30,000', identityType: 'NRIC', identityNumber: 'S1234567D', status: 'Active'
};

test('the edit form is prefilled with the current values, empty strings for nulls', () => {
    const values = editValues(client);
    assert.equal(values.email, 'old@example.test');
    assert.equal(values.dateOfBirth, '1990-01-02');
    assert.equal(values.occupation, '');
    assert.equal(values.identityNumber, 'S1234567D');
    assert.equal(values.status, undefined, 'status is shown read-only, not as a form value');
});

test('save sends only changed editable fields, trimmed', () => {
    const values = { ...editValues(client), city: ' Jurong ', occupation: '', identityNumber: 'S7654321A' };
    assert.deepEqual(changedFields(client, values), { city: 'Jurong' });
    assert.deepEqual(changedFields(client, editValues(client)), {});
    assert.ok(!EDITABLE_FIELDS.includes('identityNumber'));
    assert.deepEqual(changedFields(client, { ...editValues(client), employerName: 'Example Pte Ltd' }), { employerName: 'Example Pte Ltd' });
});

test('validation errors are shown per field, DUPLICATE on email and phone, INVALID_STATE at the top', () => {
    const details = [{ field: 'email', issue: 'Enter a valid email address.' }];
    assert.deepEqual(editFailure({ status: 400, code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', details }),
        { message: 'Check the highlighted fields.', details });
    const duplicate = 'A client already uses this email address or phone number.';
    assert.deepEqual(editFailure({ status: 409, code: 'DUPLICATE', message: duplicate }), {
        message: '', details: [{ field: 'email', issue: duplicate }, { field: 'phoneNumber', issue: duplicate }]
    });
    assert.deepEqual(editFailure({ status: 409, code: 'INVALID_STATE', message: 'A deactivated client cannot be updated.' }),
        { message: 'A deactivated client cannot be updated.', details: [] });
    assert.equal(editFailure({ status: 404 }).message, 'This client is no longer assigned to you.');
    assert.match(editFailure(new Error('network')).message, /could not be confirmed/);
});
