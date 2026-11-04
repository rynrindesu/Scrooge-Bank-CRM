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
const { uploadKey, backKey } = require('./storage');
const { draftFields, confirmKey, maskAuditValue } = require('./draft');

/** The API view of a job row (camelCase, as in the spec's OnboardingJob). */
function toJob(row) {
  return {
    jobId: row.job_id,
    docType: row.doc_type,
    // Whether the agent asked to upload the back of the NRIC (its address is extracted).
    hasBack: row.back_object_key != null,
    status: row.status,
    manualFields: row.manual_fields,
    extractedFields: row.extracted_fields,
    // manualFields + extractedFields merged in client field names: what the
    // review form shows and the agent corrects before confirming.
    draft: draftFields(row),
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

/** Only the agent who started a job may confirm or discard it (Path 2 creates their client). */
function assertOwner(actor, row) {
  if (row.created_by !== actor.userId)
    throw new AppError('FORBIDDEN', 'This onboarding job belongs to another agent');
}

const REVIEWABLE = ['ManualReview', 'ExtractionReady'];
const TERMINAL = ['Confirmed', 'Discarded'];
const PROCESSING = ['Open', 'ExtractionPending'];
// Extraction takes seconds, so this only stops a second run while the first may still finish.
// The frontend flags a job as possibly stuck after the same time (src/onboarding-jobs.js).
const RETRY_AFTER_MS = 5 * 60 * 1000;

/**
 * @param {{ storage: { presignUpload(key: string): Promise<{url: string, expiresAt: string}> },
 *   db?: { withTransaction: Function, query: Function, writeAudit: Function } }} deps
 */
function createJobs({
  storage, db = shared, callService = shared.callService,
  clientServiceUrl = () => shared.requireEnv('CLIENT_SERVICE_URL'),
}) {
  /**
   * POST /api/onboarding/jobs: an Open job plus a URL to upload the ID image to.
   * With includeBack (NRIC), also a URL for the back of the card. The browser
   * uploads the back first: the front's upload starts extraction, which reads both.
   */
  async function create(actor, { docType, manualFields, includeBack = false }) {
    const jobId = randomUUID();
    const key = uploadKey(jobId);
    const back = includeBack ? backKey(jobId) : null;
    // Sign first: if signing fails, no job is left behind without an upload URL.
    const upload = await storage.presignUpload(key);
    const backUpload = back && await storage.presignUpload(back);
    const row = await db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, back_object_key, manual_fields, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [jobId, docType, key, back, JSON.stringify(manualFields), actor.userId],
      );
      // jobId, createdBy, docType (the row's timestamp is the audit time).
      // manualFields hold personal data (email, phone), so they stay out of the log.
      await db.writeAudit(tx, {
        crudAction: 'Create',
        entityId: jobId,
        afterValue: { jobId, createdBy: actor.userId, docType, hasBack: includeBack, status: rows[0].status },
        agentId: actor.userId,
      });
      return rows[0];
    });
    return {
      ...toJob(row), uploadUrl: upload.url, uploadUrlExpiresAt: upload.expiresAt,
      ...(backUpload && { backUploadUrl: backUpload.url, backUploadUrlExpiresAt: backUpload.expiresAt }),
    };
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

  /**
   * GET /api/onboarding/jobs/{jobId}/document: a short-lived link to view the
   * uploaded ID (or, with side 'back', the back of the NRIC) next to the review
   * form. Viewing an ID document is a client-data read, so it is audited in the
   * same transaction.
   */
  async function document(actor, jobId, { side = 'front' } = {}) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query('SELECT * FROM onboarding_job WHERE job_id = $1', [jobId]);
      if (!rows[0]) throw new AppError('NOT_FOUND', 'Onboarding job not found');
      assertCanSee(actor, rows[0]);
      if (rows[0].status === 'Open') throw new AppError('INVALID_STATE', 'No document has been uploaded for this job yet');
      if (side === 'back' && !rows[0].back_object_key) throw new AppError('NOT_FOUND', 'This job has no back of the NRIC');
      const view = await storage.presignView(side === 'back' ? rows[0].back_object_key : rows[0].s3_object_key);
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: jobId,
        afterValue: { document: 'viewed', side },
        agentId: actor.userId,
      });
      return view;
    });
  }

  /** Locks the job row for a status change, and checks who may change it. */
  async function lockOwnJob(tx, actor, jobId) {
    const { rows } = await tx.query('SELECT * FROM onboarding_job WHERE job_id = $1 FOR UPDATE', [jobId]);
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Onboarding job not found');
    assertOwner(actor, rows[0]);
    return rows[0];
  }

  /**
   * POST /api/onboarding/jobs/{jobId}/confirm (IDT-96, IDT-97). The agent's submit
   * is the verification: client-service creates the Verified client through
   * createClientRecord() (Path 2), and only then is the job Confirmed.
   *
   * The job row stays locked during the call, so a discard can't slip in between
   * creating the client and confirming the job. If client-service rejects the
   * fields (duplicate email/phone, a validation rule), the rejection is audited,
   * the job keeps its status and the error goes back to the agent to correct and
   * retry. If this transaction fails after the client was created, a retry sends
   * the same idempotency key and client-service returns the same client.
   */
  async function confirm(actor, jobId, { fields }) {
    const idempotencyKey = confirmKey(jobId);
    const outcome = await db.withTransaction(async (tx) => {
      const row = await lockOwnJob(tx, actor, jobId);
      if (row.status === 'Confirmed') throw new AppError('INVALID_STATE', 'This onboarding job is already confirmed');
      if (row.status === 'Discarded') throw new AppError('INVALID_STATE', 'A discarded onboarding job cannot be confirmed');
      if (!REVIEWABLE.includes(row.status))
        throw new AppError('INVALID_STATE', 'Extraction has not finished yet. Try again when the draft is ready.');

      let created;
      try {
        const { data } = await callService(`${clientServiceUrl().replace(/\/+$/, '')}/api/clients`, {
          method: 'POST',
          idempotencyKey,
          // An agent is waiting on this click.
          timeoutMs: 8000,
          retries: 1,
          body: {
            onboardingJobId: jobId,
            agentId: actor.userId,
            objectKey: row.s3_object_key,
            extractedFields: row.extracted_fields,
            confidenceScore: row.overall_confidence === null ? null : Number(row.overall_confidence),
            client: { ...fields, identityType: row.doc_type, reviewed: true },
          },
        });
        created = data;
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        // Client creation rejected: jobId, reason, time (the row's). Committed
        // even though the confirm fails, and the job stays unconfirmed.
        await db.writeAudit(tx, {
          crudAction: 'Update',
          entityId: jobId,
          attributeName: 'confirmation',
          afterValue: { outcome: 'Rejected', errorCode: err.code, reason: err.message, idempotencyKey },
          agentId: actor.userId,
        });
        return { error: err };
      }

      const { rows } = await tx.query(
        `UPDATE onboarding_job SET status = 'Confirmed', client_id = $2, confirmed_at = now(), updated_at = now()
         WHERE job_id = $1 RETURNING *`,
        [jobId, created.clientId],
      );
      const after = rows[0];
      // Agent confirmation: the fields corrected from the draft, before and after
      // (masked like client-service's own audit rows).
      const draft = draftFields(row);
      for (const field of Object.keys(draft)) {
        if ((draft[field] ?? null) === (fields[field] ?? null)) continue;
        await db.writeAudit(tx, {
          crudAction: 'Update',
          entityId: jobId,
          attributeName: field,
          beforeValue: maskAuditValue(field, draft[field]),
          afterValue: maskAuditValue(field, fields[field]),
          agentId: actor.userId,
        });
      }
      await db.writeAudit(tx, {
        crudAction: 'Update',
        entityId: jobId,
        attributeName: 'status',
        beforeValue: row.status,
        afterValue: after.status,
        agentId: actor.userId,
      });
      // Client created via confirm: jobId, the returned clientId and the key used.
      await db.writeAudit(tx, {
        crudAction: 'Update',
        entityId: jobId,
        attributeName: 'confirmation',
        afterValue: { outcome: 'ClientCreated', clientId: created.clientId, idempotencyKey, confirmedAt: after.confirmed_at },
        agentId: actor.userId,
      });
      return { job: toJob(after) };
    });
    if (outcome.error) throw outcome.error;
    return outcome.job;
  }

  /**
   * PUT /api/onboarding/jobs/{jobId}/discard: the agent decides not to proceed.
   * No client is created. Allowed from any non-terminal status; crm-extraction
   * only writes a draft to a job that is still ExtractionPending, so a job
   * discarded mid-extraction stays Discarded.
   */
  async function discard(actor, jobId, { reason }) {
    return db.withTransaction(async (tx) => {
      const row = await lockOwnJob(tx, actor, jobId);
      if (TERMINAL.includes(row.status))
        throw new AppError('INVALID_STATE', `A ${row.status.toLowerCase()} onboarding job cannot be discarded`);
      const { rows } = await tx.query(
        `UPDATE onboarding_job SET status = 'Discarded', discarded_reason = $2, discarded_at = now(), updated_at = now()
         WHERE job_id = $1 RETURNING *`,
        [jobId, reason],
      );
      const after = rows[0];
      // jobId, agentId, the status at the time of discard (beforeValue), the
      // reason and discardedAt.
      await db.writeAudit(tx, {
        crudAction: 'Update',
        entityId: jobId,
        attributeName: 'status',
        beforeValue: row.status,
        afterValue: { status: after.status, discardedReason: reason, discardedAt: after.discarded_at },
        agentId: actor.userId,
      });
      return toJob(after);
    });
  }

  /**
   * POST /api/onboarding/jobs/{jobId}/retry-extraction: runs extraction again for a job
   * that looks stuck. The job goes back to Open and S3 re-sends the upload's event, so
   * this is the usual S3 -> SQS -> crm-extraction path. The commit comes first: a Lambda
   * that started earlier couldn't save its draft once the job had moved back to Open.
   */
  async function retryExtraction(actor, jobId, { now = Date.now() } = {}) {
    const { key, upload } = await db.withTransaction(async (tx) => {
      const row = await lockOwnJob(tx, actor, jobId);
      if (!PROCESSING.includes(row.status))
        throw new AppError('INVALID_STATE', 'Extraction has already finished for this onboarding job');
      if (now - new Date(row.updated_at).getTime() < RETRY_AFTER_MS)
        throw new AppError('INVALID_STATE', 'This document is still being read. Try again in a few minutes.');
      let found;
      try {
        found = await storage.findUpload(row.s3_object_key);
      } catch {
        throw new AppError('DEPENDENCY_UNAVAILABLE', 'The document could not be checked. Try again.');
      }
      if (!found)
        throw new AppError('INVALID_STATE', 'The document never finished uploading. Discard this job and start again.');
      await tx.query(`UPDATE onboarding_job SET status = 'Open', updated_at = now() WHERE job_id = $1`, [jobId]);
      await db.writeAudit(tx, {
        crudAction: 'Update',
        entityId: jobId,
        attributeName: 'status',
        beforeValue: row.status,
        afterValue: { status: 'Open', extractionRetried: true },
        agentId: actor.userId,
      });
      return { key: row.s3_object_key, upload: found };
    });
    try {
      await storage.resendUploadEvent(key, upload);
    } catch {
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Extraction could not be restarted. Try again in a few minutes.');
    }
    return { status: 'queued' };
  }

  return { create, get, list, document, confirm, discard, retryExtraction };
}

module.exports = { createJobs, toJob, toSummary };
