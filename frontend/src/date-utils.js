export function formatDateOnly(value) {
    const date = value.slice(0, 10);
    return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
    });
}