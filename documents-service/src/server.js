'use strict';
const { getConfig, logger, closePool, createServer } = require('@crm/shared');
const { createApp } = require('./app');

// ECS sends SIGTERM on every deployment; in-flight requests get 30 s (STD-CTR-03).
const SHUTDOWN_TIMEOUT_MS = 30000;

function main() {
  const { port } = getConfig();
  const server = createServer(createApp()).listen(port, () => logger.info('Documents service started', { port }));

  let stopping = false;
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down', { signal });
    const deadline = setTimeout(() => {
      logger.error('Shutdown timed out, exiting');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    deadline.unref();
    // Stops new connections and waits for in-flight requests to finish.
    await new Promise((resolve) => server.close(resolve));
    await closePool();
    clearTimeout(deadline);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  main();
} catch (err) {
  // e.g. missing COGNITO_USER_POOL_ID or USER_SERVICE_URL
  logger.error('Startup failed', { errorName: err.name, messageHint: err.message });
  process.exitCode = 1;
}
