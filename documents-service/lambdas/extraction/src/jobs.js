"use strict";
/**
 * All SQL the Lambda runs against documents.onboarding_job. Every update is
 * conditional on the job's current status and reports whether it changed a row,
 * so a duplicate event, or a job the agent discarded mid-extraction, is never
 * overwritten.
 */

async function findJob(db, jobId) {
    const { rows } = await db.query(
        "SELECT job_id, doc_type, s3_object_key, back_object_key, status, created_by FROM onboarding_job WHERE job_id = $1",
        [jobId],
    );
    return rows[0] || null;
}

/** Open -> ExtractionPending. */
async function markPending(tx, jobId) {
    const { rowCount } = await tx.query(
        `UPDATE onboarding_job SET status = 'ExtractionPending', updated_at = now()
         WHERE job_id = $1 AND status = 'Open'`,
        [jobId],
    );
    return rowCount === 1;
}

/** ExtractionPending -> ExtractionReady | ManualReview, with the draft. */
async function saveDraft(tx, jobId, { extractedFields, overallConfidence, status }) {
    const { rowCount } = await tx.query(
        `UPDATE onboarding_job
         SET extracted_fields = $2, overall_confidence = $3, status = $4,
             extraction_error = NULL, updated_at = now()
         WHERE job_id = $1 AND status = 'ExtractionPending'`,
        [jobId, JSON.stringify(extractedFields), overallConfidence, status],
    );
    return rowCount === 1;
}

/** ExtractionPending -> ManualReview, when extraction can't produce a draft. */
async function markManualReview(tx, jobId, extractionError) {
    const { rowCount } = await tx.query(
        `UPDATE onboarding_job
         SET status = 'ManualReview', extraction_error = $2, updated_at = now()
         WHERE job_id = $1 AND status = 'ExtractionPending'`,
        [jobId, extractionError],
    );
    return rowCount === 1;
}

module.exports = { findJob, markPending, saveDraft, markManualReview };
