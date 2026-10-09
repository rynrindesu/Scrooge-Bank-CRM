'use strict';
const { AppError } = require('@crm/shared');
function canManage(actor, target) {
  if (!actor || actor.role !== 'Admin' || target.is_root_admin) return false;
  return actor.isRootAdmin
    ? target.role === 'Admin'
    : target.role === 'Agent' && target.created_by === actor.userId;
}
function canCreate(actor, role) {
  return !!actor && actor.role === 'Admin' && (actor.isRootAdmin ? role === 'Admin' : role === 'Agent');
}
<<<<<<< HEAD
function canRead(actor, target) {
  if (!actor || !target) return false;
  if (actor.userId && actor.userId === target.user_id) return true;
  return actor.role === 'Admin' && (target.role === 'Agent' || canManage(actor,target));
}
=======
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
function requireManagement(actor, target) {
  if (!canManage(actor,target)) throw new AppError('NOT_FOUND', 'User not found');
}
function publicUser(row) {
  return { userId: row.user_id, firstName: row.first_name, lastName: row.last_name,
    email: row.email, role: row.role, isRootAdmin: row.is_root_admin, status: row.status,
    disabledReason: row.disabled_reason, mfaEnabled: row.mfa_enabled,
    createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at };
}
function accessAllowed(row, payload) {
  const groups = payload?.['cognito:groups'] || [];
  const root = groups.includes('RootAdmin');
  const role = root || groups.includes('Admin') ? 'Admin' : groups.includes('Agent') ? 'Agent' : null;
  return !!row && row.status === 'Active' && Number.isInteger(payload?.iat) &&
<<<<<<< HEAD
    payload.iat > Number(row.tokens_valid_after) &&
    (!(Number(row.credentials_valid_after || 0) > 0) || (Number.isInteger(payload.auth_time) &&
      payload.auth_time > Number(row.credentials_valid_after))) && root === row.is_root_admin && role === row.role;
}
module.exports = { canManage, canRead, canCreate, requireManagement, publicUser, accessAllowed };
=======
    payload.iat > Number(row.tokens_valid_after) && root === row.is_root_admin && role === row.role;
}
module.exports = { canManage, canCreate, requireManagement, publicUser, accessAllowed };
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
