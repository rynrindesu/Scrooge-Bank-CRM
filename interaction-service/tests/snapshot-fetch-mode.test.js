'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSnapshotHandler } = require('../src/snapshot');

const CLIENT_ID = 'c0000000-0000-4000-8000-000000000001';

function makeDeps() {
  const state = { active: 0, peak: 0 };
  const track = async (result) => {
    state.active += 1;
    state.peak = Math.max(state.peak, state.active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    state.active -= 1;
    return result;
  };
  return {
    state,
    deps: {
      callService: async (url) => {
        // The profile comes first and is required, so it does not count towards the sections.
        if (url.endsWith(`/api/clients/${CLIENT_ID}`)) return { data: { clientId: CLIENT_ID, assignedAgentId: 'agent-1' } };
        return track({ data: { items: [] } });
      },
      getPool: async () => ({ query: () => track({ rows: [] }) }),
      writeAudit: async () => {},
    },
  };
}

async function runSnapshot(deps) {
  const handler = createSnapshotHandler(deps);
  let body;
  await handler(
    { params: { clientId: CLIENT_ID }, user: { role: 'Agent', userId: 'agent-1' } },
    { json: (value) => { body = value; } },
  );
  return body;
}

test('fetches the four sections at the same time by default', async (t) => {
  delete process.env.SNAPSHOT_FETCH_MODE;
  t.after(() => delete process.env.SNAPSHOT_FETCH_MODE);
  const { state, deps } = makeDeps();
  const body = await runSnapshot(deps);
  assert.equal(state.peak, 4);
  assert.deepEqual(body.unavailable, []);
});

test('fetches one section at a time in the sequential baseline, with the same response', async (t) => {
  process.env.SNAPSHOT_FETCH_MODE = 'sequential';
  t.after(() => delete process.env.SNAPSHOT_FETCH_MODE);
  const { state, deps } = makeDeps();
  const body = await runSnapshot(deps);
  assert.equal(state.peak, 1);
  assert.deepEqual(body.unavailable, []);
});

test('a failed section is still reported as unavailable in the sequential baseline', async (t) => {
  process.env.SNAPSHOT_FETCH_MODE = 'sequential';
  t.after(() => delete process.env.SNAPSHOT_FETCH_MODE);
  const { deps } = makeDeps();
  const callService = deps.callService;
  deps.callService = async (url, options) => {
    if (url.includes('/accounts')) throw new Error('connection refused');
    return callService(url, options);
  };
  const body = await runSnapshot(deps);
  assert.deepEqual(body.unavailable, ['accounts']);
  assert.equal(body.accounts, null);
});
