const crypto = require('crypto');
const { SENSITIVE_PATTERNS, PERMISSIONS, ROLES } = require('../../config/constants');

// Verhoeff checksum: tells real Aadhaar numbers from other 12-digit numbers.
const D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];
const isAadhaar = (s) => [...s.replace(/\D/g, '')].reverse().reduce((c, n, i) => D[c][P[i % 8][+n]], 0) === 0;

const LABELS = { PAN: ['PAN Card', 'high'], AADHAAR: ['Aadhaar Number', 'critical'] };
const SECRET_KEY = /pass(word|wd|phrase)?$|secret|token|api_?key|authorization|cookie|private_?key$/i;

class SecurityService {
    scanForSensitiveData(text) {
        if (typeof text !== 'string') return [];
        return Object.entries(LABELS).flatMap(([key, [type, risk]]) => {
            let hits = text.match(SENSITIVE_PATTERNS[key]) || [];
            if (key === 'AADHAAR') hits = hits.filter(isAadhaar);
            return hits.length ? [{ type, risk, count: hits.length }] : [];
        });
    }

    /** Masks PAN and Aadhaar numbers, leaving links, UPI IDs and code alone. */
    maskSensitiveData(text) {
        if (!text) return text;
        return text.split(/(```[\s\S]*?```|`[^`]*`|\b(?:https?|upi):\/\/[^\s)"'>]+|[\w.+-]+@[\w.-]+)/g).map((part, i) => i % 2 ? part : part
            .replace(SENSITIVE_PATTERNS.PAN, m => m.slice(0, 2) + '******' + m.slice(-2))
            .replace(SENSITIVE_PATTERNS.AADHAAR, m => isAadhaar(m) ? 'XXXX XXXX ' + m.slice(-4) : m)
        ).join('');
    }

    /** Copy of tool arguments that is safe to log and store. */
    redact(value, key = '') {
        if (SECRET_KEY.test(key) && value) return '••••••';
        if (key === 'headers') return '••••••';
        if (Array.isArray(value)) return value.map(v => this.redact(v));
        if (value && typeof value === 'object') {
            const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.redact(v, k)]));
            if (value.ref && typeof value.text === 'string') out.text = `(${value.text.length} characters)`; // typed into a web page
            return out;
        }
        return typeof value === 'string' && value.length > 2000 ? value.slice(0, 2000) + '…' : value;
    }

    /** Whether the user's role lets them use a tool at all. */
    roleAllows(tool, user, key = typeof tool.permission === 'function' ? null : tool.permission) {
        if (tool.source) key ||= 'mcpAccess'; // plugins and MCP servers can do anything, so treat them all alike
        const role = ROLES[user?.role] || ROLES.viewer;
        if (role.readOnly && !tool.parallel) return false;
        return !key || role.allows.includes(key) || !!user.grants?.includes(key);
    }

    /**
     * Decides whether a tool call may run now.
     * @returns {Promise<'allow'|'ask'|'deny'>}
     */
    async checkPermission(tool, args, user) {
        const key = typeof tool.permission === 'function' ? tool.permission(args) : tool.permission;
        if (!this.roleAllows(tool, user, key)) return 'deny';
        const setting = key ? (user?.permissions?.[key] || PERMISSIONS[key]?.default || 'ask') : 'allow_always';
        if (setting === 'never') return 'deny';
        if (await tool.alwaysAsk?.(args, user)) return 'ask'; // payments and deletions: no setting skips this
        if (setting === 'allow_always' || process.env.AUTONOMY === 'full') return 'allow';
        return tool.harmless?.(args) ? 'allow' : 'ask';
    }

    timingSafeEqual(a, b) {
        const h = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest();
        return crypto.timingSafeEqual(h(a), h(b));
    }
}

module.exports = new SecurityService();
