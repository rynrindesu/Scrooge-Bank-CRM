'use strict';
/**
 * Request-scoped context (requestId, userId) that follows async calls,
 * so the logger and http-client can pick it up without passing it around.
 */
const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

/** Run fn with a fresh context. In Lambdas: runWithContext({ requestId }, () => work()). */
function runWithContext(ctx, fn) {
  return storage.run({ ...ctx }, fn);
}

/** Current context, or an empty object outside a request. */
function getContext() {
  return storage.getStore() || {};
}

/** Add a value to the current context (no-op outside a request). */
function setContextValue(key, value) {
  const store = storage.getStore();
  if (store) store[key] = value;
}

module.exports = { runWithContext, getContext, setContextValue };
