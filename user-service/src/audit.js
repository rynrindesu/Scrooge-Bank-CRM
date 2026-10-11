'use strict';
const { AppError } = require('@crm/shared');
const v = require('./validation');

function timestamp(value, field) {
  // Explicit UTC avoids server/browser timezone differences. Retain microseconds
  // in cursors so rows sharing a millisecond are neither skipped nor repeated.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value) ||
      value.startsWith('0000-') || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,19) !== value.slice(0,19))
    v.invalid(field, 'must be a valid UTC timestamp');
  return value;
}
function instantKey(value) {
  const [seconds,fraction=''] = value.slice(0,-1).split('.');
  return `${seconds}.${fraction.padEnd(6,'0')}`;
}
function decodeCursor(value) {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) v.invalid('cursor','invalid cursor');
  try {
    const cursor = JSON.parse(Buffer.from(value,'base64url').toString());
    v.object(cursor,['at','id']);
    return {at:timestamp(cursor.at,'cursor'),id:v.uuid(cursor.id,'cursor')};
  } catch { v.invalid('cursor','invalid cursor'); }
}
const encodeCursor = row => Buffer.from(JSON.stringify({at:row.timestamp,id:row.log_id})).toString('base64url');

function createAudit(db) {
  return {
    async list(actor, filters = {}) {
      if (!actor?.userId || actor.role !== 'Admin') throw new AppError('FORBIDDEN');
      v.object(filters,['pageSize','cursor','action','actorId','targetId','from','to']);
      const pageSize = v.page(filters.pageSize,'pageSize',25,100);
      const params = [], conditions = [];
      const bind = value => { params.push(value); return `$${params.length}`; };
      if (!actor.isRootAdmin) {
        const caller = bind(actor.userId);
        conditions.push(`(a.agent_id=${caller} OR a.entity_id=${caller} OR author.role='Agent' OR target.role='Agent')`);
      }
      if (filters.action !== undefined) {
        if (!['Create','Read','Update','Delete'].includes(filters.action)) v.invalid('action','must be Create, Read, Update or Delete');
        conditions.push(`a.crud_action=${bind(filters.action)}`);
      }
      for (const [field,column] of [['actorId','a.agent_id'],['targetId','a.entity_id']]) {
        if (filters[field] !== undefined) conditions.push(`${column}=${bind(v.text(filters[field],field,160))}`);
      }
      if (filters.from !== undefined) conditions.push(`a.date_time>=${bind(timestamp(filters.from,'from'))}::timestamptz`);
      if (filters.to !== undefined) conditions.push(`a.date_time<${bind(timestamp(filters.to,'to'))}::timestamptz`);
      if (filters.from && filters.to && instantKey(filters.from) >= instantKey(filters.to)) v.invalid('to','must be after from');
      if (filters.cursor !== undefined) {
        const cursor = decodeCursor(filters.cursor);
        conditions.push(`(a.date_time,a.log_id)<(${bind(cursor.at)}::timestamptz,${bind(cursor.id)}::uuid)`);
      }
      const limit = bind(pageSize+1);
      return db.withTransaction(async tx => {
        const {rows} = await tx.query(`SELECT a.log_id,a.crud_action,a.entity_id,a.agent_id,a.attribute_name,
          a.before_value,a.after_value,
          to_char(a.date_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp,
          concat_ws(' ',author.first_name,author.last_name) AS actor_name,
          concat_ws(' ',target.first_name,target.last_name) AS target_name
          FROM audit_log a
          LEFT JOIN "user" author ON author.user_id::text=a.agent_id
          LEFT JOIN "user" target ON target.user_id::text=a.entity_id
          ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
          ORDER BY a.date_time DESC,a.log_id DESC LIMIT ${limit}`,params);
        const visible = rows.slice(0,pageSize);
        // Reading the trail is itself recorded. Cursor pagination prevents these
        // new entries pushing older records between pages as an Admin browses.
        await db.writeAudit(tx,{crudAction:'Read',entityId:'audit:list',agentId:actor.userId,
          afterValue:{event:'AUDIT_VIEWED',recordsReturned:visible.length}});
        return {
          items:visible.map(row => ({logId:row.log_id,action:row.crud_action,timestamp:row.timestamp,
            actorId:row.agent_id,actorName:row.actor_name || null,targetId:row.entity_id,targetName:row.target_name || null,
            attributeName:row.attribute_name,beforeValue:row.before_value,afterValue:row.after_value})),
          pageSize,nextCursor:rows.length>pageSize ? encodeCursor(visible[visible.length-1]) : null
        };
      });
    }
  };
}
module.exports = {createAudit};
