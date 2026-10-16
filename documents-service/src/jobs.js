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

  /**
   * GET /api/onboarding/jobs: the "Pending verification" dashboard list (IDT-95),
   * e.g. ?status=ManualReview,ExtractionReady. Agents list only their own jobs
   * (agentId defaults to them); Admins may list any agent's jobs, or everyone's.
   * Oldest first, so the job that has waited longest is at the top.
   */
  async function list(actor, { statuses, agentId, page, pageSize }) {
    if (actor.role !== 'Admin') {
      if (agentId && agentId !== actor.userId)
        throw new AppError('FORBIDDEN', 'Agents can only list their own onboarding jobs');
      agentId = actor.userId;
    }
    const params = [];
    const where = [];
    if (agentId) where.push(`created_by = $${params.push(agentId)}`);
    if (statuses) where.push(`status = ANY($${params.push(statuses)}::text[])`);
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    // count(*) OVER () gives the total before LIMIT in the same query, so the
    // page and totalItems come from one snapshot.
    const { rows } = await db.query(
      `SELECT *, count(*) OVER () AS total_items FROM onboarding_job ${filter}
       ORDER BY created_at, job_id
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize],
    );
    let totalItems = rows.length ? Number(rows[0].total_items) : 0;
    // A page past the end has no row to carry the total, so count it separately.
    if (!rows.length && page > 1) {
      const count = await db.query(`SELECT count(*)::integer AS total FROM onboarding_job ${filter}`, params);
      totalItems = count.rows[0].total;
    }
    return { items: rows.map(toJob), page, pageSize, totalItems };
  }

  return { create, get, list };
}

module.exports = { createJobs, toJob };
