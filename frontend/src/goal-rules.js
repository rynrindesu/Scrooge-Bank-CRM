export const GOAL_TYPES = ['Property', 'Retirement', 'Education', 'Other'];
export const GOAL_STATUSES = ['Active', 'Completed', 'Cancelled'];

export function goalProgress({ currentAmount, targetAmount }) {
    if (!Number.isFinite(currentAmount) || !Number.isFinite(targetAmount) || targetAmount <= 0) return 0;
    return Math.min(100, Math.max(0, (currentAmount / targetAmount) * 100));
}

export function validateGoalInput(input) {
    if (!GOAL_TYPES.includes(input.goalType)) return 'Choose a valid goal type.';
    if (typeof input.goalName !== 'string' || input.goalName.trim().length === 0) return 'Goal name is required.';
    if (!Number.isFinite(input.targetAmount) || input.targetAmount <= 0) return 'Target amount must be greater than zero.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.targetDate)) return 'Target date must use YYYY-MM-DD format.';
    if (Number.isNaN(Date.parse(`${input.targetDate}T00:00:00Z`))) return 'Target date is invalid.';
    if (input.currentAmount !== undefined && (!Number.isFinite(input.currentAmount) || input.currentAmount < 0)) return 'Current amount cannot be negative.';
    return null;
}

export function createGoalRecord(input, id, createdAt) {
    const error = validateGoalInput(input);
    if (error) throw new Error(error);
    return {
        id,
        clientId: input.clientId,
        accountId: input.accountId ?? null,
        goalType: input.goalType,
        goalName: input.goalName.trim(),
        currentAmount: input.currentAmount ?? 0,
        targetAmount: input.targetAmount,
        targetDate: input.targetDate,
        status: 'Active',
        createdAt,
    };
}

export function updateGoalProgress(goal, patch) {
    const next = { ...goal, ...patch };
    const error = validateGoalInput(next);
    if (error) throw new Error(error);
    if (patch.status !== undefined && !GOAL_STATUSES.includes(patch.status)) throw new Error('Choose a valid goal status.');
    return {
        ...goal,
        ...(patch.currentAmount === undefined ? {} : { currentAmount: patch.currentAmount }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
    };
}

/** Goals have no currency of their own; they use the funding account's currency, SGD when none is linked. */
export const DEFAULT_GOAL_CURRENCY = 'SGD';
export function goalCurrency(accountId, accounts = []) {
    const account = accountId ? accounts.find((item) => item.accountId === accountId) : undefined;
    return account?.currency || DEFAULT_GOAL_CURRENCY;
}
