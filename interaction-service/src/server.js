'use strict';
const db = require('@crm/shared');
const { getConfig, logger } = db;
const { createApp } = require('./app');

const config = getConfig();
const app = createApp({ database: db });
const server = db.createServer(app).listen(config.port, '0.0.0.0', () => logger.info('Interaction service started', { port: config.port }));

async function shutdown() {
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  await new Promise((resolve) => server.close(resolve));
  await db.closePool();
  clearTimeout(deadline);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
