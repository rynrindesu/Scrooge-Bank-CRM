const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

const agentId = '59ca456c-2081-70b0-b6fe-9cc5f58313c5';
const clientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const anotherClientId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('Agent task list includes linked interaction details for consistent task titles', async (t) => {
  const taskId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const queries = [];
  const pool = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('count(*)')) return { rows: [{ total: 1 }] };
      return { rows: [{
        task_id: taskId,
        interaction_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        client_id: clientId,
        assigned_agent_id: agentId,
        due_date: '2030-01-03',
        priority: 'High',
        status: 'Open',
        source: 'Agent',
        notes: 'Complaint · old-id: can u check this',
        interaction_type: 'Complaint',
        interaction_outcome: 'Follow-up Required',
        interaction_notes: 'can u check this',
        interaction_complaint_status: 'Open',
        created_at: new Date('2030-01-01T00:00:00Z'),
        updated_at: new Date('2030-01-01T00:00:00Z'),
      }] };
    },
  };
  const database = { async getPool() { return pool; } };
  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role: 'Agent' };
      next();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/agents/${agentId}/tasks`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.items[0].interactionType, 'Complaint');
  assert.equal(result.items[0].interactionOutcome, 'Follow-up Required');
  assert.equal(result.items[0].complaintStatus, 'Open');
  assert.equal(result.items[0].notes, 'can u check this');
  assert.match(queries[0], /LEFT JOIN interaction/);
});

test('Agent profile records persist with authenticated identity and client assignment checks', async (t) => {
  const originalClientServiceUrl = process.env.CLIENT_SERVICE_URL;
  process.env.CLIENT_SERVICE_URL = 'http://client-service.test';
  t.after(() => {
    if (originalClientServiceUrl === undefined) delete process.env.CLIENT_SERVICE_URL;
    else process.env.CLIENT_SERVICE_URL = originalClientServiceUrl;
  });

  const inserts = [];
  const audits = [];
  const database = {
    async withTransaction(callback) {
      return callback({
        async query(sql, params) {
          inserts.push({ sql, params });
          if (sql.includes('INSERT INTO client_goal')) return { rows: [{
            goal_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            client_id: params[0], account_id: params[1], goal_type: params[2], goal_name: params[3],
            current_amount: params[4], target_amount: params[5], target_date: params[6], status: 'Active',
            created_at: new Date('2030-01-01T00:00:00Z'), updated_at: new Date('2030-01-01T00:00:00Z'),
          }] };
          if (sql.includes('INSERT INTO interaction')) return { rows: [{
            interaction_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            client_id: params[0], agent_id: params[1], type: params[2], channel: params[3], goal_id: params[4],
            notes: params[5], outcome: params[6], complaint_status: params[7],
            created_at: new Date('2030-01-01T00:00:00Z'), updated_at: new Date('2030-01-01T00:00:00Z'),
          }] };
          return { rows: [{
            task_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            interaction_id: null,
            client_id: params[0],
            assigned_agent_id: params[1],
            due_date: params[2],
            priority: params[3],
            status: 'Open',
            source: 'Agent',
            notes: params[4],
            created_at: new Date('2030-01-01T00:00:00Z'),
            updated_at: new Date('2030-01-01T00:00:00Z'),
          }] };
        },
      });
    },
    async writeAudit(_tx, entry) { audits.push(entry); },
  };

  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role: 'Agent' };
      next();
    },
    idempotencyMiddleware: (_req, _res, next) => next(),
    lookupClient: async (url) => ({ data: { assignedAgentId: url.endsWith(clientId) ? agentId : anotherClientId } }),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const goalResponse = await fetch(`${baseUrl}/api/clients/${clientId}/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ goalType: 'Education', goalName: 'University fund', targetAmount: '50000.00', targetDate: '2035-01-01' }),
  });
  assert.equal(goalResponse.status, 201);
  const createdGoal = await goalResponse.json();
  assert.equal(createdGoal.clientId, clientId);
  assert.equal(createdGoal.goalName, 'University fund');
  assert.equal(inserts[0].params[0], clientId);
  assert.equal(audits[0].crudAction, 'Create');

  const interactionResponse = await fetch(`${baseUrl}/api/clients/${clientId}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'General Enquiry', channel: 'Phone', notes: 'Discussed account services', outcome: 'Resolved' }),
  });
  assert.equal(interactionResponse.status, 201);
  const createdInteraction = await interactionResponse.json();
  assert.equal(createdInteraction.interaction.clientId, clientId);
  assert.equal(createdInteraction.interaction.agentId, agentId);
  assert.equal(createdInteraction.interaction.type, 'General Enquiry');

  const complaintResponse = await fetch(`${baseUrl}/api/clients/${clientId}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'Complaint', channel: 'Phone', notes: 'Resolved complaint', outcome: 'Resolved' }),
  });
  assert.equal(complaintResponse.status, 201);
  const createdComplaint = await complaintResponse.json();
  assert.equal(createdComplaint.interaction.complaintStatus, 'Closed');
  assert.equal(inserts[2].params[7], 'Closed');

  const createdResponse = await fetch(`${baseUrl}/api/clients/${clientId}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: anotherClientId,
      assignedAgentId: anotherClientId,
      dueDate: '2030-02-03',
      priority: 'High',
      notes: 'Call about savings plan',
    }),
  });
  assert.equal(createdResponse.status, 201);
  const createdTask = await createdResponse.json();
  assert.equal(createdTask.clientId, clientId);
  assert.equal(createdTask.assignedAgentId, agentId);
  assert.equal(createdTask.source, 'Agent');
  assert.deepEqual(inserts[3].params, [clientId, agentId, '2030-02-03', 'High', 'Call about savings plan']);
  assert.equal(audits.length, 4);

  const forbiddenResponse = await fetch(`${baseUrl}/api/clients/${anotherClientId}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dueDate: '2030-02-03', priority: 'High' }),
  });
  assert.equal(forbiddenResponse.status, 403);
  assert.equal(inserts.length, 4);
});

test('logging a Follow-up Required interaction creates and audits a linked task', async (t) => {
  const originalClientServiceUrl = process.env.CLIENT_SERVICE_URL;
  process.env.CLIENT_SERVICE_URL = 'http://client-service.test';
  t.after(() => {
    if (originalClientServiceUrl === undefined) delete process.env.CLIENT_SERVICE_URL;
    else process.env.CLIENT_SERVICE_URL = originalClientServiceUrl;
  });

  const queries = [];
  const audits = [];
  const interaction = {
    interaction_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    client_id: clientId,
    agent_id: agentId,
    type: 'General Enquiry',
    channel: 'Phone',
    goal_id: null,
    notes: 'Discussed account services',
    outcome: 'Follow-up Required',
    complaint_status: null,
    created_at: new Date('2030-01-01T00:00:00Z'),
    updated_at: new Date('2030-01-01T00:00:00Z'),
  };
  const task = {
    task_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    interaction_id: interaction.interaction_id,
    client_id: clientId,
    assigned_agent_id: agentId,
    due_date: '2030-01-04',
    priority: 'High',
    status: 'Open',
    source: 'Agent',
    notes: 'Discussed account services',
    created_at: new Date('2030-01-01T00:00:00Z'),
    updated_at: new Date('2030-01-01T00:00:00Z'),
  };
  const database = {
    async withTransaction(callback) {
      return callback({
        async query(sql, params) {
          queries.push({ sql, params });
          if (sql.includes('INSERT INTO interaction')) return { rows: [interaction] };
          if (sql.includes('INSERT INTO task')) return { rows: [task] };
          throw new Error('Unexpected query');
        },
      });
    },
    async writeAudit(_tx, entry) { audits.push(entry); },
  };
  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role: 'Agent' };
      next();
    },
    idempotencyMiddleware: (_req, _res, next) => next(),
    lookupClient: async () => ({ data: { assignedAgentId: agentId } }),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/clients/${clientId}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'General Enquiry', channel: 'Phone', notes: interaction.notes, outcome: 'Follow-up Required', followUpPriority: 'High', followUpDueDate: '2030-01-04' }),
  });

  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.task.interactionId, interaction.interaction_id);
  assert.equal(result.task.clientId, clientId);
  assert.equal(result.task.assignedAgentId, agentId);
  assert.equal(result.task.priority, 'High');
  assert.equal(result.task.dueDate, '2030-01-04');
  assert.equal(result.task.notes, interaction.notes);
  const taskInserts = queries.filter(query => query.sql.includes('INSERT INTO task'));
  assert.equal(taskInserts.length, 1);
  assert.equal(taskInserts[0].params[3], '2030-01-04');
  assert.equal(taskInserts[0].params[4], 'High');
  assert.deepEqual(audits.map(entry => entry.entityId), [interaction.interaction_id, task.task_id]);
});

test('Admins can read interaction audit logs and the read is audited', async (t) => {
  const queries = [];
  const auditRow = {
    log_id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
    crud_action: 'Create',
    entity_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    attribute_name: null,
    before_value: null,
    after_value: '{"type":"General Enquiry"}',
    agent_id: agentId,
    date_time: new Date('2030-01-01T00:00:00Z'),
  };
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (sql.startsWith('SELECT COUNT(*)')) return { rows: [{ total_items: '1' }] };
      if (sql.startsWith('SELECT log_id,')) return { rows: [auditRow] };
      if (sql.startsWith('INSERT INTO')) return { rows: [{ log_id: 'read-entry' }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const database = { getPool: async () => pool };
  let role = 'Agent';
  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role };
      next();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/admin/interactions/audit-logs?pageSize=20`;

  const forbidden = await fetch(url);
  assert.equal(forbidden.status, 403);
  assert.equal(queries.length, 0);

  role = 'Admin';
  const response = await fetch(url);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, {
    items: [{
      logId: auditRow.log_id,
      crudAction: 'Create',
      entityId: auditRow.entity_id,
      attributeName: null,
      beforeValue: null,
      afterValue: auditRow.after_value,
      agentId,
      dateTime: '2030-01-01T00:00:00.000Z',
    }],
    page: 1,
    pageSize: 20,
    totalItems: 1,
  });
  assert.ok(queries.some(query => query.sql.startsWith('INSERT INTO') && query.values.includes(agentId)));
});

test('Agents can complete only their own tasks and completion closes linked complaints', async (t) => {
  const otherAgentId = '22222222-2222-4222-8222-222222222222';
  const taskId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const interactionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const audits = [];
  const queries = [];
  let currentTask = {
    task_id: taskId,
    interaction_id: interactionId,
    client_id: clientId,
    assigned_agent_id: agentId,
    due_date: '2030-02-03',
    priority: 'High',
    status: 'Open',
    source: 'Agent',
    notes: 'Call about savings plan',
    created_at: new Date('2030-01-01T00:00:00Z'),
    updated_at: new Date('2030-01-01T00:00:00Z'),
  };
  let linkedInteraction = {
    interaction_id: interactionId,
    client_id: clientId,
    agent_id: agentId,
    type: 'Complaint',
    channel: 'Email',
    goal_id: null,
    notes: 'Fee dispute',
    outcome: 'Follow-up Required',
    complaint_status: 'Investigating',
    created_at: new Date('2030-01-01T00:00:00Z'),
    updated_at: new Date('2030-01-01T00:00:00Z'),
  };
  const database = {
    async withTransaction(callback) {
      return callback({
        async query(sql, params) {
          queries.push(sql);
          if (sql.startsWith('SELECT * FROM task WHERE interaction_id')) return { rows: [] };
          if (sql.startsWith('SELECT * FROM task')) return { rows: [{ ...currentTask }] };
          if (sql.startsWith('UPDATE task')) {
            currentTask = { ...currentTask, status: params[0], notes: params[1] || currentTask.notes };
            return { rows: [{ ...currentTask }] };
          }
          if (sql.startsWith('SELECT * FROM interaction')) return { rows: [{ ...linkedInteraction }] };
          if (sql.startsWith('UPDATE interaction')) {
            linkedInteraction = { ...linkedInteraction, complaint_status: params[0] ? 'Closed' : linkedInteraction.complaint_status, outcome: 'Resolved' };
            return { rows: [{ ...linkedInteraction }] };
          }
          throw new Error('Unexpected query');
        },
      });
    },
    async auditChanges(_tx, entry) { audits.push(entry); },
  };
  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role: 'Agent' };
      next();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/tasks/${taskId}/status`;

  const assignedResponse = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Done' }),
  });
  assert.equal(assignedResponse.status, 200);
  const completed = await assignedResponse.json();
  assert.equal(completed.task.status, 'Done');
  assert.equal(completed.cascadedInteraction.complaintStatus, 'Closed');
  assert.equal(completed.cascadedInteraction.outcome, 'Resolved');
  assert.equal(linkedInteraction.complaint_status, 'Closed');
  assert.equal(audits.length, 2);

  currentTask = { ...currentTask, assigned_agent_id: otherAgentId, status: 'Open' };
  const queryCount = queries.length;
  const auditCount = audits.length;
  const unassignedResponse = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Done' }),
  });
  assert.equal(unassignedResponse.status, 404);
  assert.equal(queries.length, queryCount + 1);
  assert.equal(audits.length, auditCount);
  assert.equal(currentTask.status, 'Open');
});

test('Closing a complaint resolves its interaction and linked tasks; resolved complaints can resume', async (t) => {
  const originalClientServiceUrl = process.env.CLIENT_SERVICE_URL;
  process.env.CLIENT_SERVICE_URL = 'http://client-service.test';
  t.after(() => {
    if (originalClientServiceUrl === undefined) delete process.env.CLIENT_SERVICE_URL;
    else process.env.CLIENT_SERVICE_URL = originalClientServiceUrl;
  });
  const interactionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const taskId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const audits = [];
  let interaction = {
    interaction_id: interactionId,
    client_id: clientId,
    agent_id: agentId,
    type: 'Complaint',
    channel: 'Email',
    goal_id: null,
    notes: 'Fee dispute',
    outcome: 'Resolved',
    complaint_status: 'Resolved',
    created_at: new Date('2030-01-01T00:00:00Z'),
    updated_at: new Date('2030-01-01T00:00:00Z'),
  };
  let linkedTasksClosed = 0;
  const database = {
    async withTransaction(callback) {
      return callback({
        async query(sql, params) {
          if (sql.startsWith('SELECT * FROM interaction')) return { rows: [{ ...interaction }] };
          if (sql.startsWith('UPDATE interaction')) {
            interaction = { ...interaction, complaint_status: params[0], outcome: params[0] === 'Closed' || params[0] === 'Resolved' ? 'Resolved' : params[1] ? 'Follow-up Required' : interaction.outcome };
            return { rows: [{ ...interaction }] };
          }
          if (sql.startsWith('SELECT * FROM task')) {
            return { rows: [{ task_id: taskId, status: 'Open' }] };
          }
          if (sql.startsWith('UPDATE task')) {
            linkedTasksClosed += 1;
            return { rows: [{ task_id: params[0], status: 'Done' }] };
          }
          throw new Error('Unexpected query');
        },
      });
    },
    async auditChanges(_tx, entry) { audits.push(entry); },
  };
  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role: 'Agent' };
      next();
    },
    lookupClient: async () => ({ data: { assignedAgentId: agentId } }),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/clients/${clientId}/interactions/${interactionId}/complaint-status`;

  const closedResponse = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ complaintStatus: 'Closed' }),
  });
  assert.equal(closedResponse.status, 200);
  const closed = await closedResponse.json();
  assert.equal(closed.complaintStatus, 'Closed');
  assert.equal(closed.outcome, 'Resolved');
  assert.equal(linkedTasksClosed, 1);
  assert.equal(audits.length, 2);

  interaction = { ...interaction, complaint_status: 'Resolved', outcome: 'Resolved' };
  const resumedResponse = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ complaintStatus: 'Investigating' }),
  });
  assert.equal(resumedResponse.status, 200);
  const resumed = await resumedResponse.json();
  assert.equal(resumed.complaintStatus, 'Investigating');
  assert.equal(resumed.outcome, 'Follow-up Required');
  assert.equal(linkedTasksClosed, 1);
});

test('list routes reject bad paging values with a 400 and never reach the database', async (t) => {
  const queries = [];
  const database = {
    isUniqueViolation: () => false,
    getPool: async () => ({
      query: async (sql, params) => {
        queries.push({ sql, params });
        return { rows: sql.includes('count(*)') ? [{ total: 0 }] : [] };
      },
    }),
    writeAudit: async () => {},
  };
  const agentId = '22222222-2222-4222-8222-222222222222';
  const app = createApp({
    database,
    authenticateMiddleware: (req, _res, next) => {
      req.user = { userId: agentId, role: 'Agent', isRootAdmin: false, username: 'agent' };
      next();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const get =(query) => fetch(`http://127.0.0.1:${server.address().port}/api/agents/${agentId}/tasks?${query}`);

  // These are the values that returned 500 in the ZAP scan, plus the other ways to send them.
  for (const query of ['page=abc', 'pageSize=abc', 'page=1e5', 'page=1%3Bdrop', 'page=53303763794039600000', 'pageSize=99999999999999999999', 'page=1&page=2']) {
    const response = await get(query);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).error.code, 'VALIDATION_FAILED', query);
  }
  assert.equal(queries.length, 0);
  assert.equal(await get('page=abc').then((response) => response.headers.get('x-powered-by')), null);

  // Valid values, and the clamping callers already rely on, still work.
  for (const [query, page, pageSize] of [['', 1, 20], ['page=2&pageSize=50', 2, 50], ['page=0&pageSize=0', 1, 1], ['page=-3', 1, 20], ['pageSize=500', 1, 100]]) {
    const response = await get(query);
    assert.equal(response.status, 200, query);
    const body = await response.json();
    assert.deepEqual([body.page, body.pageSize], [page, pageSize], query);
  }
});
