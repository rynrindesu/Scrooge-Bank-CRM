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

/**
 * A dashboard list item: enough to pick a job, without the draft. The name is
 * the extracted fullName (null until extraction finishes); ID numbers, dates of
 * birth and contact details stay in the single-job view.
 */
function toSummary(row) {
  return {
    jobId: row.job_id,
    docType: row.doc_type,
    status: row.status,
    clientName: row.client_name,
    overallConfidence: row.overall_confidence === null ? null : Number(row.overall_confidence),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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

  /**
   * GET /api/onboarding/jobs/{jobId}: current status and the draft (polled while
   * extracting). The draft is client data, so each read is audited (STD-AUDIT-03),
   * in the same transaction as the read.
   */
  async function get(actor, jobId) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query('SELECT * FROM onboarding_job WHERE job_id = $1', [jobId]);
      if (!rows[0]) throw new AppError('NOT_FOUND', 'Onboarding job not found');
      assertCanSee(actor, rows[0]);
      await db.writeAudit(tx, { crudAction: 'Read', entityId: jobId, agentId: actor.userId });
      return toJob(rows[0]);
    });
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
    return db.withTransaction(async (tx) => {
      // count(*) OVER () gives the total before LIMIT in the same query, so the
      // page and totalItems come from one snapshot.
      const { rows } = await tx.query(
        `SELECT job_id, doc_type, status, extracted_fields->'fullName'->>'value' AS client_name,
           overall_confidence, created_by, created_at, updated_at, count(*) OVER () AS total_items
         FROM onboarding_job ${filter}
         ORDER BY created_at, job_id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, (page - 1) * pageSize],
      );
      let totalItems = rows.length ? Number(rows[0].total_items) : 0;
      // A page past the end has no row to carry the total, so count it separately.
      if (!rows.length && page > 1) {
        const count = await tx.query(`SELECT count(*)::integer AS total FROM onboarding_job ${filter}`, params);
        totalItems = count.rows[0].total;
      }
      // One Read row per list request (as client-service does), recording the
      // filter that was applied. agentId is null when an Admin lists everyone.
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'onboarding_jobs:list',
        agentId: actor.userId,
        afterValue: { statuses, agentId: agentId || null, page, pageSize },
      });
      return { items: rows.map(toSummary), page, pageSize, totalItems };
    });
  }

  return { create, get, list };
}

module.exports = { createJobs, toJob, toSummary };
