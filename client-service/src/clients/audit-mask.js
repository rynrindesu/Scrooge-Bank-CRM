'use strict';

// Audit rows record that a personal field changed without storing the value itself.
// Masks keep a hint for reviewers (first character, email domain, last phone digits).
const maskers = {
  fullName: initial,
  firstName: initial,
  lastName: initial,
  address: initial,
  dateOfBirth: () => '****-**-**',
  postalCode: () => '***',
  identityNumber: value => `***${value.slice(-1)}`,
  email: value => {
    const at = value.lastIndexOf('@');
    return at > 0 ? `${value[0]}***${value.slice(at)}` : '***';
  },
  phoneNumber: value => `***${value.slice(-4)}`
};

function initial(value) {
  return `${value[0]}***`;
}

function maskAuditValue(field, value) {
  if (value === null || value === undefined) return null;
  const mask = maskers[field];
  return mask ? mask(String(value)) : value;
}

module.exports = { maskAuditValue };
