'use strict';

const shared = require('@crm/shared');
const { createApp } = require('./app');

async function main() {
  if (process.env.DB_SCHEMA !== 'clients') {
    throw new Error('Client Service requires DB_SCHEMA=clients');
  }
  const port = Number(process.env.PORT || 3002);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be between 1 and 65535');
  }
  await shared.query('SELECT client_id FROM clients.client LIMIT 0');
  await shared.query('SELECT log_id FROM clients.audit_log LIMIT 0');
  await shared.query('SELECT document_id FROM clients.client_document LIMIT 0');
  await shared.query('SELECT key_value FROM clients.command_result LIMIT 0');

  const app = createApp();
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, process.env.HOST || '127.0.0.1', error => {
      if (error) return reject(error);
      shared.logger.info('Client service started', { port });
      resolve(listener);
    });
    listener.once('error', reject);
  });

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 15000);
    deadline.unref();
    server.close(async () => {
      try {
        await shared.closePool();
      } catch {
        process.exitCode = 1;
      } finally {
        clearTimeout(deadline);
      }
    });
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// main().catch(async () => {
//   shared.logger.error('Client service startup failed; check database and authentication configuration');
//   process.exitCode = 1;
//   await shared.closePool().catch(() => {});
// });

main().catch(async (err) => {
  shared.logger.error('Client service startup failed', {
    errorName: err.name,
    errorCode: err.code,
    errorMessage: err.message,
  });

  process.exitCode = 1;
  await shared.closePool().catch(() => {});
});
