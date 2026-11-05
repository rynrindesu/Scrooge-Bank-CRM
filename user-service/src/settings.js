'use strict';
const { getConfig, requireEnv } = require('@crm/shared');
function settings() {
  const c = getConfig();
  const clientId = requireEnv('COGNITO_CLIENT_ID');
  if (clientId.includes(',')) throw new Error('user-service needs one frontend COGNITO_CLIENT_ID');
  const domain = new URL(requireEnv('COGNITO_DOMAIN'));
  if (domain.protocol !== 'https:') throw new Error('COGNITO_DOMAIN must use HTTPS');
  const callback = requireEnv('AUTH_CALLBACK_URL');
  const logout = requireEnv('AUTH_LOGOUT_URL');
  for (const value of [callback,logout]) {
    const u = new URL(value);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === 'localhost'))
      throw new Error('Auth redirect URLs must use HTTPS or http://localhost');
  }
  if (c.db.schema !== 'users') throw new Error('DB_SCHEMA must be users');
  if (process.env.NODE_ENV === 'production' && (!c.db.ssl || !c.db.sslCaPath))
    throw new Error('Production requires DB_SSL=true and DB_SSL_CA');
  if (process.env.NODE_ENV === 'production' && process.env.WORKER_ENABLED !== 'false' && !process.env.IDENTITY_JOB_QUEUE_URL)
    throw new Error('Production worker requires IDENTITY_JOB_QUEUE_URL');
  if (process.env.NODE_ENV === 'production' && process.env.WORKER_ENABLED !== 'false') {
    if (!process.env.MAINTENANCE_QUEUE_URL) throw new Error('Production worker requires MAINTENANCE_QUEUE_URL');
    if (process.env.CLOUDTRAIL_AUDIT_ENABLED !== 'false' && !process.env.AUTH_AUDIT_QUEUE_URL)
      throw new Error('Production audit worker requires AUTH_AUDIT_QUEUE_URL');
  }
  return { region: c.region, poolId: requireEnv('COGNITO_USER_POOL_ID'), clientId,
    domain: domain.origin, callback, logout, port: c.port, host: process.env.HOST || '0.0.0.0',
    trustedProxyCidrs: (process.env.TRUST_PROXY_CIDRS || '').split(',').map(x => x.trim()).filter(Boolean),
    mfaExemptSubjects: new Set((process.env.MFA_EXEMPT_SUBJECTS || '').split(',').map(x => x.trim()).filter(Boolean)),
    identityQueueUrl: process.env.IDENTITY_JOB_QUEUE_URL || '',
    maintenanceQueueUrl: process.env.MAINTENANCE_QUEUE_URL || '',
    auditQueueUrl: process.env.AUTH_AUDIT_QUEUE_URL || '',
    recoveryQueueUrl: process.env.RECOVERY_AUDIT_QUEUE_URL || '' };
}
module.exports = { settings };
