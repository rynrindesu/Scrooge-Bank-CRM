'use strict';
/**
 * Onboarding jobs (Feature 6). A job exists before any client does: the agent
 * starts it with the fields an ID document won't provide, uploads the image
 * to the presigned URL, crm-extraction fills in the draft, and the agent
 * confirms or discards it.
 */
const { randomUUID } = require('node:crypto');
const shared = require('@crm/shared');
const { AppError } = shared;
const { uploadKey } = require('./storage');

/** The API view of a job row (camelCase, as in the spec's OnboardingJob). */
function toJob(row) {
  return {
    jobId: row.job_id,
    docType: row.doc_type,
    status: row.status,
    manualFields: row.manual_fields,
    extractedFields: row.extracted_fields,
    overallConfidence: row.overall_confidence === null ? null : Number(row.overall_confidence),
    extractionError: row.extraction_error,
    discardedReason: row.discarded_reason,
    clientId: row.client_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    confirmedAt: row.confirmed_at,
    discardedAt: row.discarded_at,
  };
}

/** Agents see only the jobs they started; Admins see every job. */
function assertCanSee(actor, row) {
  if (actor.role !== 'Admin' && row.created_by !== actor.userId)
    throw new AppError('FORBIDDEN', 'This onboarding job belongs to another agent');
}

/**
 * @param {{ storage: { presignUpload(key: string): Promise<{url: string, expiresAt: string}> },
 *   db?: { withTransaction: Function, query: Function, writeAudit: Function } }} deps
 */
function createJobs({ storage, db = shared }) {
  /** POST /api/onboarding/jobs: an Open job plus a URL to upload the ID image to. */
  async function create(actor, { docType, manualFields }) {
    const jobId = randomUUID();
    const key = uploadKey(jobId);
    // Sign first: if signing fails, no job is left behind without an upload URL.
    const upload = await storage.presignUpload(key);
    const row = await db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, manual_fields, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [jobId, docType, key, JSON.stringify(manualFields), actor.userId],
      );
      // jobId, createdBy, docType (the row's timestamp is the audit time).
      // manualFields hold personal data (email, phone), so they stay out of the log.
      await db.writeAudit(tx, {
        crudAction: 'Create',
        entityId: jobId,
        afterValue: { jobId, createdBy: actor.userId, docType, status: rows[0].status },
        agentId: actor.userId,
      });
      return rows[0];
    });
    return { ...toJob(row), uploadUrl: upload.url, uploadUrlExpiresAt: upload.expiresAt };
  }

  /** GET /api/onboarding/jobs/{jobId}: current status and the draft (polled while extracting). */
  async function get(actor, jobId) {
    const { rows } = await db.query('SELECT * FROM onboarding_job WHERE job_id = $1', [jobId]);
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Onboarding job not found');
    assertCanSee(actor, rows[0]);
    return toJob(rows[0]);
  }

  return { create, get };
}

module.exports = { createJobs, toJob };
