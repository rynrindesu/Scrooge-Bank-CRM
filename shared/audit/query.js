'use strict';

/**
 * Build pg query configurations from parseAuditLogQuery()'s validated output.
 * This function only prepares SQL; it does not query, audit, or log anything.
 * Execute with the service's getPool(): its search_path selects its own schema.
 * Table names, column names, and operators are fixed here, never request input.
 */
function buildAuditLogQueries(filters) {
  const params = [];
  const conditions = [];

  function bind(value) {
    params.push(value);
    return `$${params.length}`;
  }

  if (!filters.includeAuditReads) {
    conditions.push(`entity_id <> ${bind('audit_log')}`);
  }

  // These mappings are application constants, not request-supplied SQL names.
  const exactFilters = [
    ['entityId', 'entity_id'],
    ['agentId', 'agent_id'],
    ['crudAction', 'crud_action'],
    ['attributeName', 'attribute_name'],
  ];
  for (const [field, column] of exactFilters) {
    // An empty string is a supplied exact-match filter, so do not test truthiness.
    if (filters[field] !== undefined) {
      conditions.push(`${column} = ${bind(filters[field])}`);
    }
  }

  if (filters.from !== undefined) {
    conditions.push(`date_time >= ${bind(filters.from)}::timestamptz`);
  }
  if (filters.to !== undefined) {
    conditions.push(`date_time <= ${bind(filters.to)}::timestamptz`);
  }

  // Construct this once so list and count cannot disagree about filtering.
  const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
  const count = {
    text: `SELECT COUNT(*) AS total_items FROM audit_log${where}`,
    values: [...params],
  };

  // A valid page is a safe integer, but multiplying it by pageSize may not be.
  // Use exact integer arithmetic and pass a decimal string, which pg accepts.
  const offset = ((BigInt(filters.page) - 1n) * BigInt(filters.pageSize)).toString();
  const limitParam = bind(filters.pageSize);
  const offsetParam = bind(offset);
  const list = {
    text: `SELECT log_id, crud_action, entity_id, attribute_name,
      before_value, after_value, agent_id, date_time
      FROM audit_log${where}
      ORDER BY date_time DESC, log_id DESC
      LIMIT ${limitParam} OFFSET ${offsetParam}`,
    values: [...params],
  };

  return { list, count };
}

module.exports = { buildAuditLogQueries };
