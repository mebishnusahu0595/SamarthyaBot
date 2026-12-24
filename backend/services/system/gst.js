/** GST return due dates. Standard dates for regular filers; the government sometimes extends them. */
const RETURNS = {
    'GSTR-1': { day: 11, about: 'Outward supplies (monthly filers)' },
    'GSTR-3B': { day: 20, about: 'Summary return and tax payment (monthly filers)' },
    'CMP-08': { day: 18, months: [1, 4, 7, 10], about: 'Composition scheme quarterly payment' },
    'GSTR-4': { day: 30, months: [6], about: 'Composition scheme annual return' },
    'GSTR-9': { day: 31, months: [12], about: 'Annual return' },
};

/** Next due date on or after `now`, as the end of that day in India. */
function nextDueDate(type, now = new Date()) {
    const r = RETURNS[type];
    if (!r) return null;
    const ist = new Date(now.getTime() + 330 * 60000); // read with getUTC* to get Indian time
    for (let i = 0; i <= 12; i++) {
        const y = ist.getUTCFullYear();
        const m = ist.getUTCMonth() + i;
        if (r.months && !r.months.includes((m % 12) + 1)) continue;
        const due = new Date(Date.UTC(y, m, r.day, 23, 59) - 330 * 60000);
        if (due >= now) return due;
    }
    return null;
}

module.exports = { RETURNS, nextDueDate };
