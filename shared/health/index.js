"use strict";
/**
 * GET /health. No auth, no data, no database check, so an Aurora
 * failover doesn't make every container fail its ALB health check at once.
 *
 *   app.get('/health', health());
 */
function health() {
    return (req, res) => {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ status: "ok" }));
    };
}

module.exports = { health };
