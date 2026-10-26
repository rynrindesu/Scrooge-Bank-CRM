'use strict';
/**
 * POST /api/transactions/ingest   Admin only: manually re-trigger ingestion (recovery).
 *
 * Puts the same message the daily schedule sends on the ingestion queue, with triggeredBy "Admin" and the Admin's own
 * user ID as requestedBy. The Lambda then does exactly what a scheduled run does: it reads every file on the SFTP
 * server, skips the ones already ingested successfully, retries the ones that failed, and records the batch with
 * triggered_by = 'Admin'. Nothing is ingested here, so the answer is 202 "queued".
 *
 * A run that finds nothing new saves no batch, so the request itself is recorded in the audit log (who asked, and the
 * request ID that also appears in the Lambda's logs). The audit row is written in the same transaction as the queue
 * send, and the send happens before the commit: if the send fails, the audit row is rolled back, so nothing is recorded
 * for a run that was never queued. In the rare case that the send succeeds but the commit then fails, the run is queued
 * without an audit row.
 */
const { randomUUID } = require('node:crypto');

/** @param {{ db: { withTransaction: Function, writeAudit: Function }, queue: { send: Function }, newRequestId?: () => string }} deps */
function createIngestionTriggerRoutes({ db, queue, newRequestId = randomUUID }) {
  async function trigger(req, res) {
    const requestId = newRequestId();
    const message = { triggeredBy: 'Admin', requestedBy: req.user.userId, requestId };

    await db.withTransaction(async (tx) => {
      await db.writeAudit(tx, {
        crudAction: 'Create',
        entityId: requestId,
        agentId: req.user.userId,
        afterValue: { action: 'IngestionRequested', triggeredBy: 'Admin' },
      });
      await queue.send(message);
    });

    res.status(202).json({ status: 'queued', requestId });
  }

  return { trigger };
}

module.exports = { createIngestionTriggerRoutes };
