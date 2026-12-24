const LABELS = require('./labels.json'); // [English, Hindi], shared with the dashboard

/** What the agent may do without asking. Users can change each one in Settings or with /allow and /ask. */
const PERMISSIONS = {
    fileAccess: { label: LABELS.permissions.fileAccess[0], default: 'allow_always' },
    browserAccess: { label: LABELS.permissions.browserAccess[0], default: 'allow_always' },
    shellAccess: { label: LABELS.permissions.shellAccess[0], default: 'ask' },
    emailAccess: { label: LABELS.permissions.emailAccess[0], default: 'ask' },
    networkAccess: { label: LABELS.permissions.networkAccess[0], default: 'ask' },
    screenAccess: { label: LABELS.permissions.screenAccess[0], default: 'ask' },
    mcpAccess: { label: LABELS.permissions.mcpAccess[0], default: 'ask' },
};

/**
 * What each role may ever use. The user's own permission settings apply on top.
 * An admin can grant single extra rights to a member. Viewers only get tools that read.
 */
const ROLES = {
    admin: { allows: Object.keys(PERMISSIONS) },
    member: { allows: ['fileAccess', 'browserAccess', 'networkAccess'] },
    viewer: { allows: ['fileAccess'], readOnly: true },
};

const CORE = [
    'web_search', 'web_read', 'browser_open', 'browser_act', 'browser_read', 'browser_screenshot',
    'file_list', 'file_read', 'file_write', 'file_edit', 'file_delete', 'file_search', 'knowledge_search',
    'memory_save', 'memory_delete', 'note_take', 'reminder_set', 'calendar_schedule', 'schedule_background_task', 'manage_jobs',
    'calculate', 'weather_info', 'currency_convert', 'timezone_now', 'send_email', 'open_path', 'run_command', 'system_info',
    'capture_desktop_screenshot', 'qr_generate',
];

const TOOL_PACKS = {
    student: {
        tools: [...CORE],
        description: 'Research, notes, exam reminders, calculations',
    },
    business: {
        tools: [...CORE, 'gst_reminder', 'upi_generate', 'http_request', 'url_shorten', 'password_generate'],
        description: 'GST reminders, email, UPI links with QR, files',
    },
    developer: {
        tools: [...CORE, 'http_request', 'ssh_deploy', 'hash_text', 'base64_tool', 'password_generate', 'ip_geolocate', 'url_shorten', 'clipboard_copy', 'crypto_price', 'upi_generate', 'gst_reminder'],
        description: 'Everything: shell, SSH deploys, APIs, browser control',
    },
    personal: {
        tools: [...CORE, 'upi_generate', 'crypto_price', 'clipboard_copy', 'password_generate', 'url_shorten'],
        description: 'Reminders, notes, UPI, email, browsing, files',
    },
};

const SENSITIVE_PATTERNS = {
    PAN: /\b[A-Z]{3}[ABCFGHLJPT][A-Z][0-9]{4}[A-Z]\b/g,
    AADHAAR: /(?<!\d)[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\d)/g, // candidates only; the checksum decides
};

/** Text in the user's language. Automatic ("hinglish") uses English here. */
const say = (user, english, hindi) => user?.language === 'hindi' ? hindi : english;

module.exports = { LABELS, say, PERMISSIONS, ROLES, TOOL_PACKS, SENSITIVE_PATTERNS };
