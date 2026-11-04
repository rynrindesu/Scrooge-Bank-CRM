export function formatDateOnly(value) {
    const date = value.slice(0, 10);
    return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
    });
}

const SEGMENT_LENGTH = { day: 2, month: 2, year: 4 };
// Largest first digit that can still start a two-digit value (30 for days, 10 for months).
const LARGEST_FIRST_DIGIT = { day: 3, month: 1 };

export function parseIsoDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
    return match ? { day: match[3], month: match[2], year: match[1] } : { day: '', month: '', year: '' };
}

// Returns yyyy-mm-dd, or '' until the parts form a complete, real calendar date.
export function datePartsToIso({ day, month, year }) {
    if (year.length !== 4 || !day || !month) return '';
    const date = new Date(Date.UTC(2000, Number(month) - 1, Number(day)));
    date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
    const isReal = date.getUTCFullYear() === Number(year)
        && date.getUTCMonth() === Number(month) - 1
        && date.getUTCDate() === Number(day);
    return isReal ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : '';
}

// Digits past a segment's length push off the oldest digit, so a year stays at four.
export function enterDateDigits(segment, raw, previous = '') {
    const value = raw.replace(/\D/g, '').slice(-SEGMENT_LENGTH[segment]);
    if (segment === 'year' || value === previous || raw.length < previous.length) return { value, advance: false };
    if (value.length === 1 && Number(value) > LARGEST_FIRST_DIGIT[segment]) return { value: `0${value}`, advance: true };
    return { value, advance: value.length === 2 };
}

export function padDatePart(segment, value) {
    return segment !== 'year' && value.length === 1 && value !== '0' ? `0${value}` : value;
}

// Accepts the dd/mm/yyyy and yyyy-mm-dd forms people copy from other screens.
export function parsePastedDate(text) {
    const value = text.trim();
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
    if (iso) return { day: iso[3].padStart(2, '0'), month: iso[2].padStart(2, '0'), year: iso[1] };
    const local = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4})$/.exec(value);
    return local ? { day: local[1].padStart(2, '0'), month: local[2].padStart(2, '0'), year: local[3] } : null;
}

export function formatDateNumeric(iso) {
    const { day, month, year } = parseIsoDate(iso);
    return `${day}/${month}/${year}`;
}

// Empty is left to `required`; anything partly typed or out of range blocks the form.
export function dateValidityMessage(parts, { min, max } = {}) {
    if (!parts.day && !parts.month && !parts.year) return '';
    const iso = datePartsToIso(parts);
    if (!iso) return 'Enter a valid date as dd/mm/yyyy.';
    if (min && iso < min) return `Enter a date on or after ${formatDateNumeric(min)}.`;
    if (max && iso > max) return `Enter a date on or before ${formatDateNumeric(max)}.`;
    return '';
}
