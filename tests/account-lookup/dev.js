'use strict';

/**
 * LOCAL ONLY. Starts the stand-ins from servers.js on fixed ports and prints the settings for the ingestion Lambda's
 * `api` account lookup. Leave it running while you run the Lambda; stop it with Ctrl+C.
 *   node tests/account-lookup/dev.js
 */
const { startLocalServices } = require('./servers');

startLocalServices({
  clientServicePort: Number(process.env.LOCAL_CLIENT_SERVICE_PORT || 3902),
  tokenPort: Number(process.env.LOCAL_TOKEN_PORT || 3903),
  onLookup: size => console.log(`lookup call: ${size} account(s)`)
}).then(services => {
  console.log('Local client-service (fixture accounts) and token endpoint are running.\n');
  console.log('Put these in transaction-service/lambdas/ingestion/.env (replace the stub settings):\n');
  for (const [name, value] of Object.entries(services.lambdaEnv)) console.log(`${name}=${value}`);
  console.log('\nThen run the Lambda as usual. Each lookup the Lambda makes is printed here.');
  process.once('SIGINT', () => services.stop().then(() => process.exit(0)));
}).catch(error => {
  console.error(`Could not start: ${error.message}`);
  process.exit(1);
});
