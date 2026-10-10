'use strict';
const { AppError } = require('@crm/shared');
function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field, issue }]);
}
function object(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('body', 'must be an object');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(key, 'is not editable or supported');
  return value;
}
function text(value, field, max = 100, min = 1) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max)
    invalid(field, `must contain ${min}-${max} characters`);
  return value.trim();
}
function email(value) {
  const v = text(value, 'email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) invalid('email', 'must be a valid email address');
  return v;
}
function uuid(value, field = 'userId') {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))
    invalid(field, 'must be a UUID');
  return value;
}
function password(value, field) {
  // Never trim or log a password. Cognito enforces the actual policy.
  if (typeof value !== 'string' || value.length < 1 || value.length > 256) invalid(field, 'must contain 1-256 characters');
  return value;
}
function page(value, field, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) invalid(field, 'must be a positive integer');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > max) invalid(field, `must be at most ${max}`);
  return n;
}
function createInput(body) {
  object(body, ['firstName','lastName','email','role']);
  if (!['Admin','Agent'].includes(body.role)) invalid('role', 'must be Admin or Agent');
  return { firstName: text(body.firstName,'firstName'), lastName: text(body.lastName,'lastName'), email: email(body.email), role: body.role };
}
function updateInput(body) {
  object(body, ['firstName','lastName']);
  if (!Object.keys(body).length) invalid('body', 'provide firstName or lastName');
  return Object.fromEntries(Object.entries(body).map(([k,v]) => [k,text(v,k)]));
}
module.exports = { invalid, object, text, email, uuid, password, page, createInput, updateInput };
