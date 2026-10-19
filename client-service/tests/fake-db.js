'use strict';

// A scripted stand-in for withTransaction(). Each test answers the service's
// queries with `respond(sql, params)`; audit inserts are recorded automatically.
// A thrown error leaves `committed` false, like a rolled-back transaction.
function fakeDb(respond) {
  const state = { queries: [], audits: [], committed: 0 };
  state.db = {
    query: async () => { throw new Error('Use withTransaction'); },
    withTransaction: async fn => {
      const audits = [];
      const tx = { query: async (sql, params = []) => {
        state.queries.push({ sql, params });
        if (sql.includes('INSERT INTO clients.audit_log')) {
          const [crudAction, entityId, attributeName, beforeValue, afterValue, agentId] = params;
          audits.push({ crudAction, entityId, attributeName, beforeValue, afterValue, agentId });
          return { rows: [{ log_id: `log-${state.audits.length + audits.length}` }] };
        }
        return (await respond(sql, params)) || { rows: [] };
      } };
      const result = await fn(tx);
      state.audits.push(...audits);
      state.committed += 1;
      return result;
    }
  };
  return state;
}

// Applies "UPDATE ... SET a = $2, b = $3" to a camelCase row, as PostgreSQL would.
function applyUpdate(row, sql, params) {
  const next = { ...row };
  for (const [, column, index] of sql.matchAll(/(\w+) = \$(\d+)/g)) {
    next[column.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())] = params[Number(index) - 1];
  }
  return next;
}

module.exports = { fakeDb, applyUpdate };
