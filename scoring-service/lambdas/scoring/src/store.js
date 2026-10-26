"use strict";

/**
 * Every query the scoring Lambda runs (IDT-74). All of them are on the scoring schema
 * (scoring_svc's search_path); nothing here reads another service's schema.
 *
 * Each function takes `db`: the tx from withTransaction(), or anything with query().
 * Rows are returned in camelCase.
 */

function runFromRow(row) {
    if (!row) return null;
    return {
        runId: row.run_id,
        runDate: row.run_date,
        asOf: row.as_of.toISOString(),
        triggeredBy: row.triggered_by,
        requestedBy: row.requested_by,
        clientId: row.client_id,
        totalClients: row.total_clients,
        totalPages: row.total_pages,
        pagesDone: row.pages_done,
        clientsProcessed: row.clients_processed,
        riskLevelChanges: row.risk_level_changes,
        status: row.status,
        startedAt: row.started_at.toISOString(),
        finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    };
}

function scoreFromRow(row) {
    if (!row) return null;
    return {
        scoreId: row.score_id,
        clientId: row.client_id,
        runId: row.run_id,
        assignedAgentId: row.assigned_agent_id,
        riskScore: row.risk_score === null ? null : Number(row.risk_score),
        riskLevel: row.risk_level,
        previousRiskLevel: row.previous_risk_level,
        basedOnAccountCount: row.based_on_account_count,
        topFactors: row.top_factors,
        reasons: row.reasons,
        suggestedActions: row.suggested_actions,
        modelVersion: row.model_version,
        calculatedAt: row.calculated_at.toISOString(),
        reasoning: row.reasoning,
        reasoningGeneratedAt: row.reasoning_generated_at ? row.reasoning_generated_at.toISOString() : null,
        reasoningReasons: row.reasoning_reasons,
        reasoningRiskScore: row.reasoning_risk_score === null ? null : Number(row.reasoning_risk_score),
        reasoningModel: row.reasoning_model,
        reasoningReused: row.reasoning_reused,
        taskId: row.task_id,
        taskCreated: row.task_created,
    };
}

// run_date is a date column; read it as text so it never shifts with the time zone.
const RUN_COLUMNS = "run_id, run_date::text AS run_date, as_of, triggered_by, requested_by, client_id, total_clients, total_pages, pages_done, clients_processed, risk_level_changes, status, started_at, finished_at";

async function findRun(db, runId) {
    const { rows } = await db.query(`SELECT ${RUN_COLUMNS} FROM scoring_run WHERE run_id = $1`, [runId]);
    return runFromRow(rows[0]);
}

/** Inserts the run; returns it, or null when it already existed (a retried trigger message). */
async function insertRun(db, run) {
    const { rows } = await db.query(
        `INSERT INTO scoring_run (run_id, run_date, as_of, triggered_by, requested_by, client_id, total_clients, total_pages)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (run_id) DO NOTHING
         RETURNING ${RUN_COLUMNS}`,
        [run.runId, run.runDate, run.asOf, run.triggeredBy, run.requestedBy, run.clientId, run.totalClients, run.totalPages],
    );
    return runFromRow(rows[0]);
}

/** The page's row if it has already been scored, else null. */
async function findPage(db, runId, page) {
    const { rows } = await db.query(
        "SELECT page, client_ids::text[] AS client_ids FROM scoring_run_page WHERE run_id = $1 AND page = $2",
        [runId, page],
    );
    return rows[0] ? { page: rows[0].page, clientIds: rows[0].client_ids } : null;
}

/** Marks the page done; false if another delivery of the same message got there first. */
async function insertPage(db, runId, page, clientIds) {
    const { rowCount } = await db.query(
        `INSERT INTO scoring_run_page (run_id, page, client_ids) VALUES ($1, $2, $3::uuid[])
         ON CONFLICT (run_id, page) DO NOTHING`,
        [runId, page, clientIds],
    );
    return rowCount === 1;
}

/** Each client's latest score from an earlier run: Map clientId -> score. */
async function previousScores(db, clientIds, runId) {
    if (clientIds.length === 0) return new Map();
    const { rows } = await db.query(
        `SELECT DISTINCT ON (client_id) *
           FROM client_risk_score
          WHERE client_id = ANY($1::uuid[]) AND run_id <> $2
          ORDER BY client_id, calculated_at DESC`,
        [clientIds, runId],
    );
    return new Map(rows.map((row) => [row.client_id, scoreFromRow(row)]));
}

/** Inserts one score; returns it, or null if this run already scored the client. */
async function insertScore(db, score) {
    const { rows } = await db.query(
        `INSERT INTO client_risk_score
           (client_id, run_id, assigned_agent_id, risk_score, risk_level, previous_risk_level,
            based_on_account_count, top_factors, reasons, suggested_actions, model_version,
            reasoning, reasoning_generated_at, reasoning_reasons, reasoning_risk_score, reasoning_model, reasoning_reused)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (client_id, run_id) DO NOTHING
         RETURNING *`,
        [
            score.clientId, score.runId, score.assignedAgentId, score.riskScore, score.riskLevel, score.previousRiskLevel,
            score.basedOnAccountCount,
            JSON.stringify(score.topFactors), score.reasons ? JSON.stringify(score.reasons) : null,
            score.suggestedActions ? JSON.stringify(score.suggestedActions) : null, score.modelVersion,
            score.reasoning ?? null, score.reasoningGeneratedAt ?? null,
            score.reasoningReasons ? JSON.stringify(score.reasoningReasons) : null, score.reasoningRiskScore ?? null,
            score.reasoningModel ?? null, score.reasoningReused ?? null,
        ],
    );
    return scoreFromRow(rows[0]);
}

/** The scores this run wrote for these clients (a retried page reads them back). */
async function scoresForRun(db, runId, clientIds) {
    if (clientIds.length === 0) return [];
    const { rows } = await db.query(
        "SELECT * FROM client_risk_score WHERE run_id = $1 AND client_id = ANY($2::uuid[]) ORDER BY client_id",
        [runId, clientIds],
    );
    return rows.map(scoreFromRow);
}

/** Records the follow-up task on a score; false if a task was already recorded (IDT-77). */
async function recordTask(db, scoreId, { taskId, created }) {
    const { rowCount } = await db.query(
        `UPDATE client_risk_score SET task_id = $2, task_created = $3, updated_at = now()
          WHERE score_id = $1 AND task_id IS NULL`,
        [scoreId, taskId, created],
    );
    return rowCount === 1;
}

/**
 * Adds a finished page to the run's totals. Locks the run row, so pages finishing at the same
 * time are counted one after the other. Returns the run as it is now.
 */
async function addPageToRun(db, runId, { clients, changes }) {
    const { rows } = await db.query(
        `UPDATE scoring_run
            SET pages_done = pages_done + 1,
                clients_processed = clients_processed + $2,
                risk_level_changes = risk_level_changes + $3,
                updated_at = now()
          WHERE run_id = $1
         RETURNING ${RUN_COLUMNS}`,
        [runId, clients, changes],
    );
    return runFromRow(rows[0]);
}

/** Marks a Running run Completed; returns it, or null if it was already completed. */
async function completeRun(db, runId) {
    const { rows } = await db.query(
        `UPDATE scoring_run SET status = 'Completed', finished_at = now(), updated_at = now()
          WHERE run_id = $1 AND status = 'Running'
         RETURNING ${RUN_COLUMNS}`,
        [runId],
    );
    return runFromRow(rows[0]);
}

module.exports = {
    findRun,
    insertRun,
    findPage,
    insertPage,
    previousScores,
    insertScore,
    scoresForRun,
    recordTask,
    addPageToRun,
    completeRun,
};
