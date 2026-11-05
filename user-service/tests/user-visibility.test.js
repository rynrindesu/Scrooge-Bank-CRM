'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUsers } = require('../src/users');
const { canRead, canManage } = require('../src/policy');
const admin = { userId: 'admin-a', role: 'Admin', isRootAdmin: false };
const root = { userId: 'root', role: 'Admin', isRootAdmin: true };
const otherAgent = { user_id: 'agent-b', created_by: 'admin-b', role: 'Agent', status: 'Active', is_root_admin: false };
function fixture() {
    const calls = [], audits = [];
    const db = { withTransaction: async fn => fn(db), writeAudit: async (_, event) => audits.push(event),
        query: async (sql, args) => {
            calls.push({ sql, args });
            if (sql.includes('count(*)')) return { rows: [{ count: 2 }] };
            if (sql.includes('WHERE user_id=$1')) return { rows: [args[0] === admin.userId ?
                { user_id: admin.userId, role: 'Admin', status: 'Active', is_root_admin: false } : otherAgent] };
            if (sql.startsWith('SELECT *')) return { rows: [{ ...otherAgent, user_id: 'agent-a', created_by: 'admin-a' }, otherAgent] };
            return { rows: [], rowCount: 0 };
        } };
    return { users: createUsers(db), calls, audits };
}
test('all Admins may read Agent profiles, but cross-manager writes remain forbidden', async () => {
    assert.equal(canRead(admin, otherAgent), true);
    assert.equal(canRead(root, otherAgent), true);
    assert.equal(canManage(admin, otherAgent), false);
    assert.equal(canRead({ userId: 'agent-a', role: 'Agent' }, otherAgent), false);
    assert.equal(canRead(admin, { user_id: 'admin-b', role: 'Admin' }), false);
    const f = fixture();
    assert.equal((await f.users.get(admin, 'agent-b')).userId, 'agent-b');
    assert.equal(f.audits.length, 1);
    await assert.rejects(f.users.update(admin, 'agent-b', { firstName: 'Changed' }), { code: 'NOT_FOUND' });
    await assert.rejects(f.users.disable(admin, 'agent-b', { reason: 'Not authorized' }), { code: 'NOT_FOUND' });
    assert.equal(f.calls.some(call => call.sql.startsWith('UPDATE')), false);
});
test('Agent listing and count share the broad visibility scope and preserve filters/pagination', async () => {
    for (const actor of [admin, root]) {
        const f = fixture();
        const result = await f.users.list(actor, { role: 'Agent', status: 'Active', page: '2', pageSize: '1' });
        assert.equal(result.totalItems, 2);
        const reads = f.calls.filter(call => call.sql.startsWith('SELECT'));
        for (const call of reads) {
            assert.ok(call.sql.includes("role='Agent'"));
            assert.equal(call.sql.includes('created_by='), false);
        }
        assert.deepEqual(reads[0].args, ['Agent', 'Active']);
        assert.deepEqual(reads[1].args, ['Agent', 'Active', 1, 1]);
        assert.deepEqual(f.audits[0].afterValue, {
            resource: 'users-directory', role: 'Agent', status: 'Active', page: 2, pageSize: 1,
        });
    }
    await assert.rejects(fixture().users.list({ role: 'Agent' }, {}), { code: 'FORBIDDEN' });
});

test('directory audit records use the actual role scope when the role filter is omitted', async () => {
    for (const [actor, role] of [[root, 'Admin'], [admin, 'Agent']]) {
        const f = fixture();
        await f.users.list(actor, {});
        assert.deepEqual(f.audits[0].afterValue, {
            resource: 'users-directory', role, status: null, page: 1, pageSize: 20,
        });
    }
});

test('pending registration is a supported directory filter', async () => {
    const f = fixture();
    await f.users.list(admin, { status: 'PendingRegistration' });
    const reads = f.calls.filter(call => call.sql.startsWith('SELECT'));
    assert.deepEqual(reads[0].args, ['PendingRegistration']);
    assert.deepEqual(reads[1].args, ['PendingRegistration', 20, 0]);
    assert.equal(f.audits[0].afterValue.status, 'PendingRegistration');
});

test('directory search matches name or email in both the count and the page, and is audited', async () => {
    const f = fixture();
    await f.users.list(admin, { status: 'Active', search: '  Tan  ', page: '2', pageSize: '1' });
    const reads = f.calls.filter(call => call.sql.startsWith('SELECT'));
    for (const call of reads) {
        assert.ok(call.sql.includes("first_name||' '||last_name ILIKE $2 OR email ILIKE $2"));
        assert.ok(call.sql.includes("role='Agent'"), 'search stays inside the visibility scope');
    }
    assert.deepEqual(reads[0].args, ['Active', '%Tan%']);
    assert.deepEqual(reads[1].args, ['Active', '%Tan%', 1, 1]);
    assert.equal(f.audits[0].afterValue.search, 'Tan');
});

test('directory search treats wildcards as literal text, ignores blanks and rejects invalid values', async () => {
    const f = fixture();
    await f.users.list(admin, { search: '50%_a\\b' });
    assert.deepEqual(f.calls.filter(call => call.sql.startsWith('SELECT'))[0].args, ['%50\\%\\_a\\\\b%']);

    const blank = fixture();
    await blank.users.list(admin, { search: '   ' });
    const read = blank.calls.filter(call => call.sql.startsWith('SELECT'))[0];
    assert.equal(read.sql.includes('ILIKE'), false);
    assert.deepEqual(read.args, []);
    assert.equal('search' in blank.audits[0].afterValue, false);

    await assert.rejects(fixture().users.list(admin, { search: 'x'.repeat(101) }), { code: 'VALIDATION_FAILED' });
    await assert.rejects(fixture().users.list(admin, { search: ['a', 'b'] }), { code: 'VALIDATION_FAILED' });
});
