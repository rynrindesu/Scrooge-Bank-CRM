'use strict';
/**
 * Entry point: `node src/server.js` (also the container's CMD).
 * Checks the settings and the transaction table, starts the HTTP server built by app.js,
 * and shuts down cleanly on SIGTERM. Business logic lives in routes/, not here.
 */
const db = require('@crm/shared');
const { settings } = require('./settings');
const { createApp } = require('./app');

async function main() {
  const config = settings();
  // A fail-fast check. It runs a harmless query against the transaction table.
  // Fail at startup, not on the first request, when the tables have not been created.
  await db.query('SELECT 1 FROM transaction LIMIT 1');
  const server = db.createServer(createApp()).listen(config.port, config.host, () =>
    db.logger.info('Transaction service started', { port: config.port }));

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 15000);
    deadline.unref();
    await new Promise((resolve) => server.close(resolve));
    await db.closePool();
    clearTimeout(deadline);
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  db.logger.error('Startup failed', { errorName: e.name, messageHint: e.message });
  process.exitCode = 1;
});
