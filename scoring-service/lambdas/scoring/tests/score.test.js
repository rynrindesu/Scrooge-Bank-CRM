"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../src/model/model.json");
const parity = require("./fixtures/parity.json");
const { scoreClient, createScorer, FACTOR_LABELS } = require("../src/model/score");
const { FEATURES } = require("../src/model/features");

const logit = (p) => Math.log(p / (1 - p));

/** A model whose probability is exactly `p` for any input (all coefficients 0). */
function constantModel(p, thresholds = model.thresholds) {
    return {
        ...model,
        coefficients: model.features.map(() => 0),
        intercept: logit(p),
        thresholds,
    };
}
const anyFeatures = Object.fromEntries(FEATURES.map((f) => [f, 0]));

test("model.json has every field the spec and the ticket need", () => {
    for (const key of ["modelVersion", "trainedAt", "features", "mean", "std", "coefficients", "intercept", "thresholds", "metrics"]) {
        assert.ok(key in model, key);
    }
    assert.deepEqual(model.features, FEATURES, "model and features.js agree on the features and their order");
    assert.ok(model.thresholds.medium < model.thresholds.high);
    assert.ok(model.metrics.auc >= 0.8, `held-out AUC ${model.metrics.auc} must be at least 0.80`);
});

test("Node matches scikit-learn's predict_proba to within 1e-6 on held-out clients", () => {
    assert.equal(parity.modelVersion, model.modelVersion, "parity fixture comes from this model.json");
    assert.ok(parity.rows.length >= 100);
    let worst = 0;
    for (const row of parity.rows) {
        worst = Math.max(worst, Math.abs(scoreClient(row.features).riskScore - row.probability));
    }
    assert.ok(worst < 1e-6, `largest difference ${worst}`);
});

test("a client with no active accounts is Unscored, with no riskScore", () => {
    const s = scoreClient(null);
    assert.equal(s.riskLevel, "Unscored");
    assert.equal(s.riskScore, null);
    assert.deepEqual(s.topFactors, []);
    assert.equal(s.modelVersion, model.modelVersion);
});

test("probabilities just below and above each threshold map to the right level", () => {
    const { medium, high } = model.thresholds;
    const eps = 1e-9;
    const cases = [
        [0.001, "Low"],
        [medium - eps, "Low"],
        [medium, "Med"],
        [medium + eps, "Med"],
        [high - eps, "Med"],
        [high, "High"],
        [high + eps, "High"],
        [0.999, "High"],
    ];
    for (const [p, expected] of cases) {
        const { riskScore, riskLevel } = createScorer(constantModel(p)).scoreClient(anyFeatures);
        assert.ok(Math.abs(riskScore - p) < 1e-12);
        // riskLevel is decided on the probability itself, so check it against p directly too.
        assert.equal(createScorer(model).riskLevelFor(p), expected, `p=${p}`);
        assert.equal(riskLevel, createScorer(model).riskLevelFor(riskScore));
    }
});

test("topFactors: the 3 largest positive contributions, largest first, in plain language", () => {
    const toy = {
        ...model,
        features: FEATURES,
        mean: [0, 0, 0, 0],
        std: [1, 1, 1, 1],
        coefficients: [1, 1, 1, 1],
        intercept: 0,
    };
    const s = createScorer(toy).scoreClient({
        days_since_last_txn: 2,
        txn_frequency_trend: 5,
        net_flow_trend: -1, // negative contribution: never listed
        failed_txn_rate: 3,
    });
    assert.deepEqual(s.topFactors.map((f) => f.feature), ["txn_frequency_trend", "failed_txn_rate", "days_since_last_txn"]);
    assert.deepEqual(s.topFactors.map((f) => f.label), [
        FACTOR_LABELS.txn_frequency_trend,
        FACTOR_LABELS.failed_txn_rate,
        FACTOR_LABELS.days_since_last_txn,
    ]);
    assert.deepEqual(s.topFactors.map((f) => f.contribution), [5, 3, 2]);
});

test("topFactors lists fewer than 3 when fewer features push the score up", () => {
    const toy = { ...model, mean: [0, 0, 0, 0], std: [1, 1, 1, 1], coefficients: [1, 1, 1, 1], intercept: 0 };
    const s = createScorer(toy).scoreClient({ days_since_last_txn: 1, txn_frequency_trend: -1, net_flow_trend: -1, failed_txn_rate: 0 });
    assert.deepEqual(s.topFactors.map((f) => f.feature), ["days_since_last_txn"]);
});

test("every feature has a plain-language label", () => {
    for (const f of FEATURES) assert.ok(FACTOR_LABELS[f], f);
});

test("missing or non-numeric features are rejected, not silently scored", () => {
    assert.throws(() => scoreClient({ ...anyFeatures, failed_txn_rate: undefined }), /failed_txn_rate/);
    assert.throws(() => scoreClient({ ...anyFeatures, net_flow_trend: Number.NaN }), /net_flow_trend/);
});

test("a malformed model is refused at load time", () => {
    assert.throws(() => createScorer({ ...model, coefficients: [1] }), /coefficients/);
    assert.throws(() => createScorer({ ...model, thresholds: { medium: 0.8, high: 0.5 } }), /thresholds/);
});

test("churn-lr-v1 ignores complaint_count_90d: same score with or without complaints", () => {
    const base = { ...anyFeatures, days_since_last_txn: 4, txn_frequency_trend: 0.6 };
    const withComplaints = scoreClient({ ...base, complaint_count_90d: 7 });
    assert.deepEqual(withComplaints, scoreClient(base));
    assert.ok(!model.features.includes("complaint_count_90d"));
    assert.ok(FACTOR_LABELS.complaint_count_90d, "label ready for a model that uses it");
});
