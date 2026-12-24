/**
 * Loads configuration. Must be required before anything reads process.env.
 *
 * Config lives in ~/.samarthya/.env (not inside the npm package), so it
 * survives `npm update -g` and is never published by accident.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { parseEnv } = require('util');

// Node gives each address of a site only 250 ms to connect, which fails on slow connections.
require('net').setDefaultAutoSelectFamilyAttemptTimeout(3000);

const HOME = process.env.SAMARTHYA_HOME || path.join(os.homedir(), '.samarthya');
const ENV_PATH = path.join(HOME, '.env');
const LEGACY_ENV_PATH = path.join(__dirname, '..', '.env');

// Values copied from .env.example are not real settings.
const isPlaceholder = (v) => !v || /^(your_|generate_|dummy$)/i.test(v);

function readEnvFile(file = ENV_PATH) {
    let parsed;
    try { parsed = parseEnv(fs.readFileSync(file, 'utf8')); } catch { return {}; }
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => !isPlaceholder(v)));
}

function writeEnvFile(vars) {
    const quote = (v) => {
        const s = String(v).replace(/[\r\n]/g, '');
        return /[#\s"'`]/.test(s) ? (s.includes("'") ? `"${s}"` : `'${s}'`) : s;
    };
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    const body = Object.entries(vars).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${quote(v)}`).join('\n');
    fs.writeFileSync(ENV_PATH, body + '\n', { mode: 0o600 });
    fs.chmodSync(ENV_PATH, 0o600); // mode above only applies to new files
}

function loadEnv() {
    let vars = readEnvFile();
    let dirty = false;

    if (!fs.existsSync(ENV_PATH)) { // first run: adopt a pre-3.0 config if there is one
        vars = readEnvFile(LEGACY_ENV_PATH);
        dirty = true;
    }
    if (!vars.MEMORY_ENCRYPTION_KEY && !process.env.MEMORY_ENCRYPTION_KEY) {
        vars.MEMORY_ENCRYPTION_KEY = crypto.randomBytes(16).toString('hex');
        dirty = true;
    }
    if (!vars.ACCESS_TOKEN && !process.env.ACCESS_TOKEN) {
        vars.ACCESS_TOKEN = crypto.randomBytes(24).toString('hex');
        dirty = true;
    }
    if (dirty) writeEnvFile(vars);

    for (const [k, v] of Object.entries(vars)) if (process.env[k] === undefined) process.env[k] = v;
}

loadEnv();

module.exports = {
    HOME, ENV_PATH, readEnvFile, writeEnvFile,
    WORKSPACE: path.resolve(process.env.WORKSPACE_PATH || path.join(os.homedir(), 'SamarthyaBot_Files')),
    VERSION: require('../../package.json').version,
};
