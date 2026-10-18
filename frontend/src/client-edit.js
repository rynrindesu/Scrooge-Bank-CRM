// Edit-form logic kept free of React so it can be tested directly.

// Matches client-service: identity fields stay tied to the uploaded document.
export const EDITABLE_FIELDS = ['fullName', 'firstName', 'lastName', 'dateOfBirth', 'gender',
    'countryOfBirth', 'nationality', 'email', 'phoneNumber', 'address', 'city', 'state',
    'country', 'postalCode', 'employmentStatus', 'occupation', 'employerName',
    'sourceOfIncome', 'annualIncomeBracket'];
export const LOCKED_FIELDS = ['identityType', 'identityNumber'];

/** Form values prefilled from the client profile; empty optional fields become ''. */
export function editValues(client) {
    return Object.fromEntries([...EDITABLE_FIELDS, ...LOCKED_FIELDS]
        .map(field => [field, client[field] ?? '']));
}

/** Only the fields the agent changed, trimmed, as the API expects. */
export function changedFields(client, values) {
    const changes = {};
    for (const field of EDITABLE_FIELDS) {
        const value = (values[field] ?? '').trim();
        if (value !== (client[field] ?? '')) changes[field] = value;
    }
    return changes;
}

/** Where to show a failed save: a form-level message and/or per-field issues. */
export function editFailure(failure) {
    if (failure?.code === 'DUPLICATE') {
        // The API does not say which one clashed, so flag both contact fields.
        const issue = failure.message;
        return { message: '', details: [{ field: 'email', issue }, { field: 'phoneNumber', issue }] };
    }
    if (failure?.status === 401) return { message: 'Sign in again, then save your changes.', details: [] };
    if (failure?.status === 403) return { message: 'Only the assigned Agent can edit this client.', details: [] };
    if (failure?.status === 404) return { message: 'This client is no longer assigned to you.', details: [] };
    if (failure?.status === 400 || failure?.status === 409) {
        return { message: failure.message, details: failure.details || [] };
    }
    return { message: 'The update could not be confirmed. Reload the client and check before trying again.', details: [] };
}
