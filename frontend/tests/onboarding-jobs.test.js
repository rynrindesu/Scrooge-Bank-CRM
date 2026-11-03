import test from 'node:test';
import assert from 'node:assert/strict';
import { OUTSTANDING_STATUSES, STUCK_AFTER_MS, isJobProcessing, isJobStuck, jobNote, manualValuesFromJob, shouldRefreshJobs } from '../src/onboarding-jobs.js';

const now = Date.parse('2026-11-03T06:00:00.000Z');
const ago = ms => new Date(now - ms).toISOString();
const job = (status, age = 0) => ({ status, updatedAt: ago(age), createdAt: '2026-11-03T05:24:00.000Z' });

test('the lists cover every job the agent can still act on, and no closed ones', () => {
    assert.deepEqual([...OUTSTANDING_STATUSES].sort(), ['ExtractionPending', 'ExtractionReady', 'ManualReview', 'Open']);
});

test('a job is flagged only once it has been processing for the whole wait', () => {
    assert.equal(isJobStuck(job('Open', STUCK_AFTER_MS - 1), now), false);
    assert.equal(isJobStuck(job('Open', STUCK_AFTER_MS), now), true);
    assert.equal(isJobStuck(job('ExtractionPending', STUCK_AFTER_MS), now), true);
});

test('finished, closed or undated jobs are never flagged', () => {
    for (const status of ['ExtractionReady', 'ManualReview', 'Confirmed', 'Discarded']) {
        assert.equal(isJobStuck(job(status, STUCK_AFTER_MS * 10), now), false, status);
    }
    assert.equal(isJobStuck({ status: 'Open' }, now), false);
    assert.equal(isJobProcessing(null), false);
});

test('lists keep refreshing only while a job could still change by itself', () => {
    assert.equal(shouldRefreshJobs([job('Open')], now), true);
    assert.equal(shouldRefreshJobs([job('ExtractionReady'), job('Open', STUCK_AFTER_MS)], now), false);
    assert.equal(shouldRefreshJobs([], now), false);
});

test('each kind of job gets its own note', () => {
    assert.match(jobNote(job('Open', STUCK_AFTER_MS), now), /^Extraction hasn’t finished · started 3 Nov/);
    assert.match(jobNote(job('ExtractionPending'), now), /^Reading the document · started 3 Nov/);
    assert.equal(jobNote(job('ManualReview'), now), 'Low confidence, check carefully');
    assert.equal(jobNote(job('ExtractionReady'), now), 'Fields ready for review');
    assert.equal(jobNote({ status: 'Open' }, now), 'Reading the document');
});

test('switching to manual keeps what was typed and the document type', () => {
    const values = manualValuesFromJob({ docType: 'Passport', draft: { email: 'a@example.test', fullName: null, city: '' } });
    assert.deepEqual(values, { email: 'a@example.test', identityType: 'Passport' });
});
