'use strict';
/**
 * Service settings, read once at startup by server.js.
 * Wraps the shared getConfig() and stops the service early if it points at the wrong
 * schema, or (in production) connects to the database without a verified SSL certificate.
 */
const { getConfig } = require('@crm/shared');

/** Service settings. Shared settings (database, auth, CORS) come from getConfig(). */
function settings() {
  const c = getConfig();

  // Guard 1: wrong schema
  if (c.db.schema !== 'transactions') throw new Error('DB_SCHEMA must be transactions');

  // Guard 2: unsafe database connection in production
  if (process.env.NODE_ENV === 'production' && (!c.db.ssl || !c.db.sslCaPath))
    throw new Error('Production requires DB_SSL=true and DB_SSL_CA');
  return { region: c.region, port: c.port, host: process.env.HOST || '0.0.0.0' };
}

module.exports = { settings };
