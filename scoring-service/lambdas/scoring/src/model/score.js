"use strict";
/**
 * Churn scoring with the exported logistic regression model (Feature 4, IDT-109).
 *
 *   scoreClient(features) -> { riskScore, riskLevel, topFactors, modelVersion }
 *
 *   features     the object from computeFeatures(), or null for a client with no active accounts.
 *                Only the model's own features are read; anything else (such as complaint_count_90d
 *                under churn-lr-v1) is ignored.
 *   riskScore    model probability 0-1 (null when Unscored)
 *   riskLevel    "Low" | "Med" | "High", or "Unscored" when features is null
 *   topFactors   up to 3 features pushing this client's score up the most, largest first:
 *                [{ feature, label, contribution }], where contribution = coefficient x standardised
 *                value (in log-odds). Only positive contributions are listed, so a low-risk client
 *                may have fewer than 3, or none. The Bedrock step uses these, so its reasoning matches
 *                what the model actually saw.
 *   modelVersion stored with every ClientRiskScore (spec)
 *
 * Scoring is z = (x - mean) / std per feature, then sigmoid(intercept + sum(coefficient * z)), the
 * same arithmetic as scikit-learn's StandardScaler + LogisticRegression.predict_proba. Plain
 * JavaScript: no ML library, no network, no database.
 */

// Plain-language names for topFactors (what a high contribution means for this client).
const FACTOR_LABELS = Object.freeze({
    days_since_last_txn: "No recent transactions",
    txn_frequency_trend: "Fewer transactions than usual",
    net_flow_trend: "More money going out than coming in",
    failed_txn_rate: "Many failed transactions",
    complaint_count_90d: "Recent complaints", // used once a model is trained with complaints
});
const TOP_FACTORS = 3;

function sigmoid(x) {
    // Written so that very large |x| never overflows.
    if (x >= 0) return 1 / (1 + Math.exp(-x));
    const e = Math.exp(x);
    return e / (1 + e);
}

function validateModel(model) {
    const n = model.features.length;
    for (const key of ["mean", "std", "coefficients"]) {
        if (!Array.isArray(model[key]) || model[key].length !== n) {
            throw new Error(`model.json: "${key}" must have one value per feature (${n})`);
        }
    }
    if (!(model.thresholds.medium < model.thresholds.high)) {
        throw new Error("model.json: thresholds.medium must be below thresholds.high");
    }
}

/** A scorer for a given model; tests use this with small hand-made models. */
function createScorer(model) {
    validateModel(model);
    const { features, mean, std, coefficients, intercept, thresholds, modelVersion } = model;

    function riskLevelFor(probability) {
        if (probability >= thresholds.high) return "High";
        if (probability >= thresholds.medium) return "Med";
        return "Low";
    }

    function scoreClient(input) {
        if (input === null || input === undefined) {
            return { riskScore: null, riskLevel: "Unscored", topFactors: [], modelVersion };
        }
        const contributions = features.map((name, i) => {
            const value = input[name];
            if (typeof value !== "number" || !Number.isFinite(value)) {
                throw new TypeError(`feature "${name}" must be a finite number`);
            }
            return { feature: name, contribution: coefficients[i] * ((value - mean[i]) / std[i]) };
        });
        const logit = contributions.reduce((sum, c) => sum + c.contribution, intercept);
        const riskScore = sigmoid(logit);
        const topFactors = contributions
            .filter((c) => c.contribution > 0)
            .sort((a, b) => b.contribution - a.contribution)
            .slice(0, TOP_FACTORS)
            .map((c) => ({ feature: c.feature, label: FACTOR_LABELS[c.feature] || c.feature, contribution: c.contribution }));
        return { riskScore, riskLevel: riskLevelFor(riskScore), topFactors, modelVersion };
    }

    return { scoreClient, riskLevelFor, model };
}

const defaultScorer = createScorer(require("./model.json"));

module.exports = {
    scoreClient: defaultScorer.scoreClient,
    riskLevelFor: defaultScorer.riskLevelFor,
    createScorer,
    FACTOR_LABELS,
};
