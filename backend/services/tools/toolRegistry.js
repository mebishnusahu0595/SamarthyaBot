/**
 * Every built-in skill. A tool is:
 *   name, description, parameters   what the AI sees
 *   execute(args, user, ctx)        returns { success, result, file?, undo? }
 *   permission                      key in PERMISSIONS, or a function of the arguments
 *   harmless(args)                  true when no question is needed
 *   alwaysAsk(args, user)           true when even "always allow" must not skip the question
 *   parallel                        only reads, so it may run next to others and viewers may use it
 */
const fsp = require('fs').promises;
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { TOOL_PACKS, say } = require('../../config/constants');
const { HOME, WORKSPACE } = require('../../config/env');
const sandbox = require('../security/sandboxService');
const security = require('../security/securityService');
const platform = require('../system/platform');
const { runShell, cleanEnv } = require('../system/shell');
const browser = require('../browser/browserService');
const memoryService = require('../memory/memoryService');
const gst = require('../system/gst');
const { extract } = require('../knowledge/extract');

const ok = (result, extra) => ({ success: true, result, ...extra });
const fail = (result) => ({ success: false, result });
const denied = (message) => Object.assign(new Error(message), { status: 400 });
const uid = (user) => String(user?._id || user?.id || 'local');
const ist = (d = new Date()) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const str = (description, required = false) => ({ type: 'string', description, required });
const num = (description, required = false) => ({ type: 'number', description, required });
const getJSON = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return res.json();
};

// ─────────── Files ───────────

function userDir(user) {
    const dir = path.join(WORKSPACE, uid(user));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

/**
 * Turns a path from the AI into an absolute one it is allowed to use.
 * "shared/..." is the team folder: everyone reads it, only admins write to it.
 */
function resolvePath(p, user, { write = false } = {}) {
    if (!p) throw denied('"path" is required.');
    const base = /^shared([\\/]|$)/.test(p) ? WORKSPACE : userDir(user);
    const full = path.resolve(base, p.replace(/^~(?=[\\/]|$)/, os.homedir()));
    const check = sandbox.validatePath(full);
    if (!check.allowed) throw denied(check.reason);
    if (user?.role !== 'admin' && !sandbox.isWithin(full, userDir(user)) && (write || !sandbox.isWithin(full, path.join(WORKSPACE, 'shared')))) {
        throw denied('You can only use your own folder' + (write ? '.' : ' and shared/.'));
    }
    return full;
}

/** Remembers a file before it is changed, so the change can be undone. */
async function backup(full) {
    const stat = await fsp.stat(full).catch(() => null);
    if (!stat) return { path: full, existed: false };
    if (stat.size > 2 * 1024 * 1024) return null; // too big to keep a copy in the audit log
    return { path: full, existed: true, content: (await fsp.readFile(full)).toString('base64') };
}

async function saveFile(user, name, data) {
    const full = resolvePath(name, user, { write: true });
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, data);
    return path.relative(userDir(user), full).split(path.sep).join('/');
}

const fileTools = {
    file_list: {
        description: 'List a folder in the workspace.',
        parameters: { path: str('Folder; default is your workspace folder') },
        permission: 'fileAccess', parallel: true, category: 'file', riskLevel: 'low',
        async execute({ path: p = '.' }, user) {
            const dir = resolvePath(p, user);
            const entries = await fsp.readdir(dir, { withFileTypes: true });
            const lines = await Promise.all(entries.slice(0, 300).map(async e => {
                const s = await fsp.stat(path.join(dir, e.name)).catch(() => null);
                return e.isDirectory() ? `${e.name}/` : `${e.name} (${s ? (s.size / 1024).toFixed(1) : '?'} KB)`;
            }));
            return ok(`${dir}\n${lines.join('\n') || '(empty)'}${entries.length > 300 ? `\n… and ${entries.length - 300} more` : ''}`);
        },
    },
    file_read: {
        description: 'Read a file from the workspace: text, PDF, Word, Excel or PowerPoint. Long files come in parts; use offset for the next part.',
        parameters: { path: str('File path', true), offset: num('First line to read, starting at 1'), limit: num('Number of lines, default 400') },
        permission: 'fileAccess', parallel: true, category: 'file', riskLevel: 'low',
        async execute({ path: p, offset = 1, limit = 400 }, user) {
            const full = resolvePath(p, user);
            const buf = await fsp.readFile(full);
            const isDocument = /\.(pdf|docx|xlsx|pptx|od[tsp])$/i.test(full);
            if (!isDocument && buf.subarray(0, 8000).includes(0)) return fail(`${p} is a binary file.`);
            const text = isDocument ? (await extract(buf, full)).map(s => `${s.where ? `[${s.where}]\n` : ''}${s.text}`).join('\n\n') : buf.toString('utf8');
            const lines = text.split('\n');
            const start = Math.max(1, offset);
            const part = lines.slice(start - 1, start - 1 + limit).join('\n').slice(0, 30000);
            return ok(`${p} (lines ${start}-${Math.min(lines.length, start - 1 + limit)} of ${lines.length})\n${part}`);
        },
    },
    file_write: {
        description: 'Create a file or replace its whole content. To change part of a file use file_edit.',
        parameters: { path: str('File path', true), content: str('Full file content', true) },
        permission: 'fileAccess', category: 'file', riskLevel: 'medium',
        async execute({ path: p, content = '' }, user) {
            const full = resolvePath(p, user, { write: true });
            const undo = await backup(full);
            const file = await saveFile(user, p, String(content));
            return ok(`${undo?.existed === false ? 'Created' : 'Saved'} ${file} (${Buffer.byteLength(String(content))} bytes)`, { undo, file });
        },
    },
    file_edit: {
        description: 'Replace an exact piece of text in a file. old_text must appear exactly once; include surrounding lines if needed.',
        parameters: { path: str('File path', true), old_text: str('Exact text to replace', true), new_text: str('New text', true) },
        permission: 'fileAccess', category: 'file', riskLevel: 'medium',
        async execute({ path: p, old_text, new_text }, user) {
            const full = resolvePath(p, user, { write: true });
            const text = await fsp.readFile(full, 'utf8');
            const count = old_text ? text.split(old_text).length - 1 : 0;
            if (count !== 1) return fail(`old_text was found ${count} times in ${p}; it must match exactly once.`);
            const undo = await backup(full);
            await fsp.writeFile(full, text.replace(old_text, () => new_text));
            return ok(`Edited ${p}`, { undo });
        },
    },
    file_delete: {
        description: 'Delete one file. Can be undone from the audit log or with /undo.',
        parameters: { path: str('File path', true) },
        permission: 'fileAccess', category: 'file', riskLevel: 'high',
        async execute({ path: p }, user) {
            const full = resolvePath(p, user, { write: true });
            if ((await fsp.stat(full)).isDirectory()) return fail('Only single files can be deleted.');
            const undo = await backup(full);
            if (!undo) return fail('This file is too large to undo, so I will not delete it.');
            await fsp.unlink(full);
            return ok(`Deleted ${p}`, { undo });
        },
    },
    file_search: {
        description: 'Find files by name, or lines containing a text, in the workspace.',
        parameters: { query: str('Text to look for (case ignored)', true), path: str('Folder to search, default all') },
        permission: 'fileAccess', parallel: true, category: 'file', riskLevel: 'low',
        async execute({ query, path: p = '.' }, user) {
            const root = resolvePath(p, user);
            const q = query.toLowerCase();
            const hits = [];
            const walk = async (dir) => {
                for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
                    if (hits.length >= 80) return;
                    const full = path.join(dir, e.name);
                    if (e.isDirectory()) { if (!/^(node_modules|\.git)$/.test(e.name)) await walk(full); continue; }
                    if (!e.isFile()) continue; // don't follow symlinks out of the workspace
                    const rel = path.relative(root, full);
                    if (e.name.toLowerCase().includes(q)) hits.push(rel);
                    if ((await fsp.stat(full)).size > 1024 * 1024) continue;
                    const text = await fsp.readFile(full, 'utf8');
                    if (text.includes('\0')) continue;
                    text.split('\n').forEach((l, i) => { if (hits.length < 80 && l.toLowerCase().includes(q)) hits.push(`${rel}:${i + 1}: ${l.trim().slice(0, 200)}`); });
                }
            };
            await walk(root);
            return ok(hits.join('\n') || `Nothing found for "${query}".`);
        },
    },
};

fileTools.knowledge_search = {
    description: 'Search inside the user\'s own documents (their knowledge folder and shared/). Use it whenever the answer may be in their files: policies, invoices, contracts, notes, manuals. Name the file and page you used in your answer.',
    parameters: { query: str('What to find, in the language of the documents if you know it', true) },
    permission: 'fileAccess', parallel: true, category: 'search', riskLevel: 'low',
    async execute({ query }, user) {
        const knowledge = require('../knowledge/knowledgeService');
        const hits = await knowledge.search(user, query);
        const { problems } = await knowledge.status(user);
        return ok([
            hits.map(h => `[${h.scope === 'shared' ? 'shared/' : ''}${h.file}${h.where ? `, ${h.where}` : ''}]\n${h.text}`).join('\n\n---\n\n') || 'No matching passage. Documents go in the "knowledge" folder (My Files in the dashboard).',
            ...problems.map(p => `Could not be read: ${p.file} (${p.reason})`),
        ].join('\n\n'));
    },
};

// ─────────── Web ───────────

const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&(apos|rsquo|lsquo);/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const strip = (html) => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', Accept: 'text/html,*/*', 'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8' };

function parseDuckDuckGo(html) {
    return html.split(/class="result__title"/).slice(1).map(block => {
        const [, href, title] = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) || [];
        const [, snippet = ''] = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/) || [];
        if (!href) return null;
        const url = new URL(decode(href), 'https://duckduckgo.com');
        return { title: strip(title), url: url.searchParams.get('uddg') || url.href, snippet: strip(snippet) };
    }).filter(r => r && !r.url.includes('duckduckgo.com/y.js')); // y.js links are ads
}

async function searchWeb(query, user) {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=in-en`;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(12000) });
            const results = parseDuckDuckGo(await res.text());
            if (results.length) return results;
        } catch { /* try again, then use the real browser */ }
        await new Promise(r => setTimeout(r, 800));
    }
    // Search sites block scripts from some networks. A real browser usually gets through.
    const text = await browser.open(user, `https://duckduckgo.com/?q=${encodeURIComponent(query)}&kl=in-en`);
    return [{ title: 'Search results page', url: '', snippet: text.slice(0, 8000) }];
}

const webTools = {
    web_search: {
        description: 'Search the web. Returns titles, links and snippets. Open the best link with web_read before relying on details.',
        parameters: { query: str('Search words', true) },
        parallel: true, category: 'search', riskLevel: 'low',
        async execute({ query }, user) {
            const results = await searchWeb(query, uid(user));
            return ok(results.slice(0, 8).map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n'));
        },
    },
    web_read: {
        description: 'Read the text of a web page or PDF-free document by URL. Fast. If the page needs JavaScript or a login, use browser_open instead.',
        parameters: { url: str('Page address', true), offset: num('Character to continue from') },
        parallel: true, category: 'search', riskLevel: 'low',
        async execute({ url, offset = 0 }) {
            const res = await sandbox.safeFetch(url, { headers: UA });
            if (!res.ok) return fail(`${url} answered ${res.status}. Try browser_open.`);
            const type = res.headers.get('content-type') || '';
            if (!/text|json|xml/.test(type)) return fail(`Not a text page (${type}).`);
            let text = await res.text();
            if (/html/.test(type)) {
                const title = strip(text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
                const body = text.replace(/<(script|style|noscript|svg|nav|footer|header|template)\b[\s\S]*?<\/\1>/gi, ' ');
                const main = body.match(/<(main|article)\b[\s\S]*<\/\1>/i)?.[0] || body;
                text = `${title}\n\n${decode(main.replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ''))}`.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n');
                if (text.length < 300) return fail(`Only this came back, so the page probably needs JavaScript. Use browser_open.\n${text}`);
            }
            const more = text.length - offset - 12000;
            return ok(`${url}\n${text.slice(offset, offset + 12000)}${more > 0 ? `\n… (${more} more characters; continue with offset ${offset + 12000})` : ''}`);
        },
    },
    http_request: {
        description: 'Call a REST API. GET runs freely; POST, PUT, PATCH and DELETE need permission.',
        parameters: { url: str('Full URL', true), method: str('GET (default), POST, PUT, PATCH, DELETE'), headers: { type: 'object', description: 'Request headers' }, body: str('Request body; JSON as text') },
        permission: ({ method }) => /^(GET|HEAD)?$/i.test(method || '') ? null : 'networkAccess',
        category: 'tool', riskLevel: 'medium',
        async execute({ url, method = 'GET', headers = {}, body }) {
            method = method.toUpperCase();
            if (typeof headers === 'string') headers = JSON.parse(headers || '{}');
            const send = body && !/^(GET|HEAD)$/.test(method) ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
            if (send && !Object.keys(headers).some(h => /^content-type$/i.test(h))) headers = { ...headers, 'Content-Type': /^\s*[[{]/.test(send) ? 'application/json' : 'text/plain' };
            const res = await sandbox.safeFetch(url, { method, headers, body: send });
            const text = await res.text();
            return { success: res.ok, result: `${method} ${url} → ${res.status} ${res.statusText}\n${text.slice(0, 12000) || '(empty)'}${text.length > 12000 ? '\n… (cut)' : ''}` };
        },
    },
    browser_open: {
        description: 'Open a page in a real browser. Returns the page as a tree where each element has a ref like [ref=e12]. Stays open and logged in between calls.',
        parameters: { url: str('Address to open', true) },
        permission: 'browserAccess', category: 'browser', riskLevel: 'medium',
        execute: async ({ url }, user) => ok(await browser.open(uid(user), url)),
    },
    browser_act: {
        description: 'Do one or more things on the open page, using refs from the latest page tree. Returns the new page tree, so check it to confirm the result. Send several actions together when they do not depend on what appears in between (for example, filling a form).',
        parameters: {
            actions: {
                type: 'array', required: true, description: 'Actions, done in order',
                items: {
                    type: 'object', required: ['type'],
                    properties: {
                        type: { type: 'string', enum: ['click', 'type', 'select', 'check', 'uncheck', 'hover', 'press', 'scroll', 'back', 'wait'] },
                        ref: { type: 'string', description: 'Element ref, e.g. e12' },
                        text: { type: 'string', description: 'Text to type; option to select; key to press (Enter); "up" or "down" to scroll; milliseconds or a text to wait for' },
                        submit: { type: 'boolean', description: 'With "type": press Enter afterwards' },
                    },
                },
            },
        },
        permission: 'browserAccess', category: 'browser', riskLevel: 'high',
        alwaysAsk: ({ actions }, user) => browser.isRisky(uid(user), asArray(actions)),
        async execute({ actions }, user) {
            const r = await browser.act(uid(user), asArray(actions));
            return { success: r.success, result: r.text };
        },
    },
    browser_read: {
        description: 'Read the text of the open page, or list elements that contain a word (with their refs) when the page tree was too long.',
        parameters: { search: str('Only elements containing this text'), offset: num('Character to continue from') },
        permission: 'browserAccess', category: 'browser', riskLevel: 'low',
        execute: async (args, user) => ok(await browser.read(uid(user), args)),
    },
    browser_screenshot: {
        description: 'Save a picture of the open page and show it to the user.',
        parameters: {},
        permission: 'browserAccess', category: 'browser', riskLevel: 'low',
        async execute(_, user) {
            const file = `screenshots/page_${Date.now()}.png`;
            const full = resolvePath(file, user);
            await fsp.mkdir(path.dirname(full), { recursive: true });
            const url = await browser.screenshot(uid(user), full);
            return ok(`Screenshot of ${url} saved as ${file}`, { file });
        },
    },
    weather_info: {
        description: 'Current weather and 3-day forecast for a city.',
        parameters: { city: str('City in English by its current official name, e.g. Bengaluru, not Bangalore', true) },
        parallel: true, category: 'search', riskLevel: 'low',
        async execute({ city }) {
            const geo = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10`);
            const place = geo.results?.sort((a, b) => (b.population || 0) - (a.population || 0))[0]; // the city, not a village of the same name
            if (!place) return fail(`City "${city}" not found.`);
            const w = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&forecast_days=3&timezone=auto`);
            const sky = (c) => c === 0 ? 'clear' : c <= 2 ? 'partly cloudy' : c === 3 ? 'overcast' : c <= 48 ? 'fog' : c <= 57 ? 'drizzle' : c <= 67 ? 'rain' : c <= 77 ? 'snow' : c <= 82 ? 'showers' : c <= 86 ? 'snow showers' : 'thunderstorm';
            const c = w.current;
            const d = w.daily;
            return ok(`${[place.name, place.admin1, place.country].filter(Boolean).join(', ')}: ${c.temperature_2m}°C (feels ${c.apparent_temperature}°C), ${sky(c.weather_code)}, humidity ${c.relative_humidity_2m}%, wind ${c.wind_speed_10m} km/h\n` +
                d.time.map((t, i) => `${t}: ${d.temperature_2m_min[i]}–${d.temperature_2m_max[i]}°C, ${sky(d.weather_code[i])}, rain ${d.precipitation_probability_max[i] ?? '?'}%`).join('\n'));
        },
    },
    currency_convert: {
        description: 'Convert money between currencies at the latest daily rate.',
        parameters: { amount: num('Amount', true), from: str('Currency code, e.g. USD', true), to: str('Currency code, e.g. INR', true) },
        parallel: true, category: 'search', riskLevel: 'low',
        async execute({ amount, from, to }) {
            [from, to] = [from, to].map(c => String(c).toUpperCase());
            if (!Number.isFinite(Number(amount))) return fail('"amount" must be a number.');
            const data = await getJSON(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`);
            const rate = data.rates?.[to];
            if (!rate) return fail(`No rate for ${from} to ${to}.`);
            return ok(`${amount} ${from} = ${(amount * rate).toFixed(2)} ${to} (1 ${from} = ${rate} ${to}, updated ${data.time_last_update_utc})`);
        },
    },
    crypto_price: {
        description: 'Price of a cryptocurrency.',
        parameters: { coin: str('CoinGecko id, e.g. bitcoin', true), currency: str('Default inr') },
        parallel: true, category: 'search', riskLevel: 'low',
        async execute({ coin, currency = 'inr' }) {
            const id = coin.toLowerCase().trim().replace(/\s+/g, '-');
            const cur = currency.toLowerCase();
            const row = (await getJSON(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=${encodeURIComponent(cur)}&include_24hr_change=true`))[id];
            if (row?.[cur] === undefined) return fail(`"${coin}" not found. Use an id such as bitcoin, ethereum or solana.`);
            return ok(`${id}: ${row[cur].toLocaleString('en-IN')} ${cur.toUpperCase()} (24h ${row[`${cur}_24h_change`]?.toFixed(2)}%)`);
        },
    },
    url_shorten: {
        description: 'Make a short link.',
        parameters: { url: str('Long URL', true) },
        category: 'tool', riskLevel: 'low',
        async execute({ url }) {
            if (!/^https?:\/\//i.test(url)) return fail('Give a full http(s) URL.');
            const res = await fetch(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(15000) });
            const short = (await res.text()).trim();
            return short.startsWith('http') ? ok(`${short}`) : fail(`${short.slice(0, 200)}`);
        },
    },
    ip_geolocate: {
        description: 'Approximate location and network of an IP address (this machine when empty).',
        parameters: { ip: str('IP address') },
        parallel: true, category: 'search', riskLevel: 'low',
        async execute({ ip = '' }) {
            const d = await getJSON(`https://get.geojs.io/v1/ip/geo${ip ? `/${encodeURIComponent(ip)}` : ''}.json`);
            return ok(`${d.ip}: ${[d.city, d.region, d.country].filter(Boolean).join(', ')} | ${d.organization_name || d.organization || 'unknown network'} | ${d.timezone}`);
        },
    },
    send_email: {
        description: 'Send an email, optionally with files from the workspace attached.',
        parameters: { to: str('Recipient; several separated by commas', true), subject: str('Subject', true), body: str('Message as plain text', true), attachments: { type: 'array', items: { type: 'string' }, description: 'File paths in the workspace' } },
        permission: 'emailAccess', category: 'email', riskLevel: 'high',
        async execute({ to, subject, body, attachments }, user) {
            const { SMTP_EMAIL, SMTP_PASSWORD, SMTP_HOST, SMTP_PORT } = process.env;
            if (!SMTP_EMAIL || !SMTP_PASSWORD) return fail('Email is not set up. Run "samarthya email" (for Gmail you need an App Password from https://myaccount.google.com/apppasswords).');
            const files = asArray(attachments).map(p => ({ path: resolvePath(p, user), filename: path.basename(p) }));
            const auth = { user: SMTP_EMAIL, pass: SMTP_PASSWORD };
            const transport = require('nodemailer').createTransport(SMTP_HOST ? { host: SMTP_HOST, port: Number(SMTP_PORT) || 465, secure: (Number(SMTP_PORT) || 465) === 465, auth } : { service: 'gmail', auth });
            const info = await transport.sendMail({ from: SMTP_EMAIL, to, subject, text: body, attachments: files });
            return ok(`Email sent to ${info.accepted?.join(', ') || to}${info.rejected?.length ? `; refused: ${info.rejected.join(', ')}` : ''}`);
        },
    },
};

function asArray(v) {
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = v ? [v] : []; } } // some models send arrays as text
    return Array.isArray(v) ? v : v ? [v] : [];
}

// ─────────── Computer ───────────

const systemTools = {
    run_command: {
        description: `Run a shell command and return its output. This computer runs ${platform.describe()}, so use commands for ${platform.OS}. Starts in the workspace folder. Not interactive: pass flags such as --yes.`,
        parameters: { command: str('Command', true), dir: str('Folder inside the workspace to run in'), timeout: num('Seconds, default 60, at most 900') },
        permission: 'shellAccess', category: 'system', riskLevel: 'critical',
        harmless: ({ command = '' }) => /^(ls|dir|pwd|date|uptime|df|free|whoami|uname|ver|hostname)(\s+-[a-zA-Z]+)*$/.test(command.trim()),
        async execute({ command, dir = '.', timeout = 60 }, user, ctx = {}) {
            const cwd = resolvePath(dir, user, { write: true });
            const check = sandbox.validateCommand(command, { cwd });
            if (!check.allowed) return fail(check.reason);
            const r = await runShell(command, { cwd, timeout: Math.min(Math.max(Number(timeout) || 60, 1), 900) * 1000, signal: ctx.signal, onData: ctx.onOutput });
            const out = r.output.length > 8000 ? `${r.output.slice(0, 2000)}\n… (cut) …\n${r.output.slice(-6000)}` : r.output;
            return { success: r.success, result: `$ ${command}\n${out || '(no output)'}\n[exit code ${r.exitCode}, ${(r.elapsed / 1000).toFixed(1)}s]` };
        },
    },
    ssh_deploy: {
        description: 'Run a command on a remote server over SSH. Uses your SSH key or agent.',
        parameters: { host: str('Server name or IP', true), username: str('User', true), command: str('Command to run there', true), port: num('Default 22'), privateKeyPath: str('Key file; default is ~/.ssh/id_ed25519 or id_rsa'), password: str('Only if the server has no key login') },
        permission: 'shellAccess', category: 'system', riskLevel: 'critical',
        async execute({ host, username, command, port = 22, privateKeyPath, password }, user, ctx = {}) {
            const check = sandbox.validateCommand(command, { remote: true });
            if (!check.allowed) return fail(check.reason);
            const keyFile = privateKeyPath ? privateKeyPath.replace(/^~/, os.homedir())
                : ['id_ed25519', 'id_rsa'].map(k => path.join(os.homedir(), '.ssh', k)).find(f => fs.existsSync(f));
            const known = path.join(HOME, 'known_hosts.json');
            const id = `${host}:${port}`;
            let changedKey = false;
            const config = {
                host, port, username, password, readyTimeout: 15000, agent: password ? undefined : process.env.SSH_AUTH_SOCK,
                privateKey: !password && keyFile ? await fsp.readFile(keyFile) : undefined,
                // Trust a server the first time, then refuse if its key ever changes.
                hostVerifier: (key) => {
                    const print = crypto.createHash('sha256').update(key).digest('base64');
                    const hosts = fs.existsSync(known) ? JSON.parse(fs.readFileSync(known, 'utf8')) : {};
                    if (hosts[id]) { changedKey = hosts[id] !== print; return !changedKey; }
                    fs.writeFileSync(known, JSON.stringify({ ...hosts, [id]: print }, null, 2), { mode: 0o600 });
                    return true;
                },
            };
            return new Promise((resolve) => {
                const conn = new (require('ssh2').Client)();
                let out = '';
                const done = (r) => { clearTimeout(timer); conn.end(); resolve(r); };
                const timer = setTimeout(() => done(fail(`Stopped after 10 minutes.\n${out.slice(-6000)}`)), 600000);
                ctx.signal?.addEventListener('abort', () => done(fail('Stopped by user.')), { once: true });
                conn.on('error', (e) => done(fail(changedKey ? `The identity of ${id} has changed. This can mean an attack. If you reinstalled the server, remove it from ${known}.` : `SSH to ${id}: ${e.message}`)));
                conn.on('ready', () => conn.exec(command, (err, stream) => {
                    if (err) return done(fail(`${err.message}`));
                    const add = (d) => { out = (out + d).slice(-200000); ctx.onOutput?.(String(d)); };
                    stream.on('data', add).stderr.on('data', add);
                    stream.on('close', (code) => done({ success: code === 0, result: `${username}@${host}$ ${command}\n${out.slice(-8000) || '(no output)'}\n[exit code ${code}]` }));
                }));
                conn.connect(config);
            });
        },
    },
    system_info: {
        description: 'CPU, memory, disk and uptime of this computer.',
        parameters: {}, parallel: true, category: 'system', riskLevel: 'low',
        async execute() {
            const gb = (n) => (n / 2 ** 30).toFixed(1);
            const disk = await fsp.statfs(os.homedir()).catch(() => null);
            return ok(`${platform.describe()}, host ${os.hostname()}\n${os.cpus()[0]?.model} (${os.cpus().length} cores), load ${os.loadavg()[0].toFixed(2)}\nRAM ${gb(os.totalmem() - os.freemem())} of ${gb(os.totalmem())} GB used\n` +
                `${disk ? `Disk ${gb(disk.bavail * disk.bsize)} of ${gb(disk.blocks * disk.bsize)} GB free\n` : ''}Up ${(os.uptime() / 3600).toFixed(1)} hours`);
        },
    },
    capture_desktop_screenshot: {
        description: 'Take a screenshot of the desktop and answer a question about what is on it. The picture is sent to the AI provider.',
        parameters: { question: str('What to look for') },
        permission: 'screenAccess', category: 'system', riskLevel: 'high',
        async execute({ question }, user) {
            const png = await require('screenshot-desktop')({ format: 'png' });
            const file = await saveFile(user, `screenshots/desktop_${Date.now()}.png`, png);
            const { content } = await require('../llm/llmService').analyzeImage(png.toString('base64'), question, { language: user?.language });
            return ok(content, { file });
        },
    },
    open_path: {
        description: 'Open a web address, or a document or folder from the workspace, with the default app on this computer.',
        parameters: { target: str('http(s) URL or workspace path', true) },
        permission: 'screenAccess', harmless: () => true, category: 'system', riskLevel: 'medium',
        async execute({ target }, user) {
            if (!/^https?:\/\//i.test(target)) {
                target = resolvePath(target, user);
                // Opening a script or program would run it.
                if (!fs.statSync(target).isDirectory() && !/\.(pdf|txt|md|csv|png|jpe?g|gif|webp|svg|mp[34]|wav|docx?|xlsx?|pptx?|ics|json|log)$/i.test(target)) return fail('Only documents, pictures and folders can be opened.');
            } else target = new URL(target).href;
            const [bin, args] = platform.isWindows ? ['rundll32', ['url.dll,FileProtocolHandler', target]] : [platform.isMac ? 'open' : 'xdg-open', [target]];
            return new Promise((resolve) => {
                const child = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
                const timer = setTimeout(() => resolve(ok(`Opened ${target}`)), 3000); // some openers stay running
                child.on('error', e => { clearTimeout(timer); resolve(fail(`Could not open it: ${e.message}`)); });
                child.on('exit', code => { clearTimeout(timer); resolve(code ? fail(`Could not open it (exit code ${code}).`) : ok(`Opened ${target}`)); });
            });
        },
    },
    clipboard_copy: {
        description: 'Copy text to the clipboard of this computer.',
        parameters: { text: str('Text', true) },
        permission: 'screenAccess', harmless: () => true, category: 'system', riskLevel: 'low',
        async execute({ text }) {
            const tools = platform.isWindows ? [['clip']] : platform.isMac ? [['pbcopy']] : [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']];
            for (const [bin, ...args] of tools) {
                const done = await new Promise(resolve => {
                    const p = spawn(bin, args, { stdio: ['pipe', 'ignore', 'ignore'], env: cleanEnv() });
                    p.on('error', () => resolve(false));
                    p.on('exit', c => resolve(c === 0));
                    p.stdin.on('error', () => { });
                    p.stdin.end(text);
                });
                if (done) return ok(`Copied ${text.length} characters.`);
            }
            return fail('No clipboard program worked. On Linux install wl-clipboard or xclip.');
        },
    },
};

// ─────────── India and everyday work ───────────

/** A time from the AI. Without a timezone it means Indian time. */
function parseWhen({ isoDate, delayInSeconds }) {
    if (Number(delayInSeconds) > 0) return new Date(Date.now() + delayInSeconds * 1000);
    if (!isoDate) return null;
    const d = new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(isoDate) ? isoDate : `${isoDate.includes('T') ? isoDate : `${isoDate}T09:00:00`}+05:30`);
    return isNaN(d) ? null : d;
}
const WHEN = { isoDate: str('Exact time as ISO 8601 with offset, e.g. 2027-01-05T18:00:00+05:30'), delayInSeconds: num('Instead of isoDate, for "in 10 minutes": seconds from now') };

function addJob(user, ctx, job) {
    return require('../../models/BackgroundJob').create({ userId: user._id, source: ctx?.source, ...job });
}

const calendarLink = (title, start, minutes) => {
    const f = (d) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${f(start)}/${f(new Date(start.getTime() + minutes * 60000))}`;
};

/** A QR code as a PNG (1 bit per pixel). PNG because WhatsApp does not accept GIF. */
function qrImage(data, scale = 8, margin = 4) {
    const qrcode = require('qrcode-generator');
    qrcode.stringToBytes = (s) => [...Buffer.from(s, 'utf8')];
    const qr = qrcode(0, 'M');
    qr.addData(data);
    qr.make();
    const modules = qr.getModuleCount() + margin * 2;
    const size = modules * scale;
    const rowBytes = Math.ceil(size / 8);
    const pixels = Buffer.alloc((rowBytes + 1) * size, 0xff);
    for (let y = 0; y < size; y++) {
        const row = y * (rowBytes + 1);
        pixels[row] = 0; // filter: none
        for (let x = 0; x < size; x++) {
            const r = Math.floor(y / scale) - margin;
            const c = Math.floor(x / scale) - margin;
            if (r >= 0 && c >= 0 && r < modules - margin * 2 && c < modules - margin * 2 && qr.isDark(r, c)) pixels[row + 1 + (x >> 3)] &= ~(0x80 >> (x & 7));
        }
    }
    const part = (type, body) => {
        const out = Buffer.alloc(body.length + 12);
        out.writeUInt32BE(body.length, 0);
        out.write(type, 4, 'latin1');
        body.copy(out, 8);
        out.writeUInt32BE(zlib.crc32(out.subarray(4, body.length + 8)), body.length + 8);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = 1; // bit depth, greyscale
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', header), part('IDAT', zlib.deflateSync(pixels)), part('IEND', Buffer.alloc(0))]);
}

const MATH = { sqrt: 1, cbrt: 1, pow: 1, abs: 1, round: 1, floor: 1, ceil: 1, min: 1, max: 1, log: 1, log10: 1, log2: 1, exp: 1, sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, pi: 1, e: 1 };
function calculate(expression) {
    const src = String(expression).replace(/[₹$,](?=\s*\d)/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/\^/g, '**')
        .replace(/(\d+(?:\.\d+)?)\s*%(?!\s*[\d(a-z])/gi, '($1/100)');
    if (/[^\d+\-*/%().,\sa-z]/i.test(src)) throw new Error('only numbers, + - * / % ^ ( ) and functions such as sqrt() are supported');
    const js = src.replace(/\d+(?:\.\d+)?(?:e[+-]?\d+)?|[a-z][a-z\d]*/gi, (t) => {
        if (/^\d/.test(t)) return t;
        const n = t.toLowerCase();
        if (!Object.hasOwn(MATH, n)) throw new Error(`unknown name "${t}"`);
        return n === 'pi' ? 'Math.PI' : n === 'e' ? 'Math.E' : `Math.${n}`;
    });
    const value = Function(`"use strict"; return (${js})`)(); // only digits, operators and Math.* can reach this line
    if (!Number.isFinite(value)) throw new Error('the result is not a finite number');
    return Number(value.toPrecision(15));
}

const everydayTools = {
    calculate: {
        description: 'Exact arithmetic. Use it for every calculation. Example: 50000 * 18% or sqrt(2) * 10^3',
        parameters: { expression: str('Expression', true) },
        parallel: true, category: 'tool', riskLevel: 'low',
        async execute({ expression }) {
            try { return ok(`${expression} = ${calculate(expression)}`); } catch (e) { return fail(`Cannot calculate "${expression}": ${e.message}`); }
        },
    },
    note_take: {
        description: 'Save a note as a Markdown file in the notes folder.',
        parameters: { title: str('Title', true), content: str('Text', true) },
        permission: 'fileAccess', category: 'file', riskLevel: 'low',
        async execute({ title, content }, user) {
            const slug = title.replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'note';
            const file = await saveFile(user, `notes/${slug}_${Date.now()}.md`, `# ${title}\n\n_${ist()}_\n\n${content}\n`);
            return ok(`Note saved: ${file}`, { file });
        },
    },
    reminder_set: {
        description: 'Remind the user at a time, once or repeatedly. Delivered on the channel they are using, even if no tab is open.',
        parameters: { message: str('What to say', true), ...WHEN, repeatMinutes: num('Repeat every N minutes (1440 = daily, 10080 = weekly)') },
        category: 'calendar', riskLevel: 'low',
        async execute({ message, repeatMinutes = 0, ...when }, user, ctx) {
            const at = parseWhen(when);
            if (!at) return fail('Give the time as isoDate or delayInSeconds.');
            if (at < Date.now() - 60000) return fail(`${ist(at)} is in the past. It is now ${ist()} IST.`);
            await addJob(user, ctx, { kind: 'notify', taskName: message.slice(0, 80), prompt: message, nextRunAt: at, intervalMinutes: Math.max(0, Number(repeatMinutes) || 0) });
            return ok(`Reminder set for ${ist(at)} IST${repeatMinutes ? `, then every ${repeatMinutes} minutes` : ''}: ${message}`);
        },
    },
    calendar_schedule: {
        description: 'Create a calendar event: an .ics file, a Google Calendar link and a reminder before it starts.',
        parameters: { title: str('Title', true), ...WHEN, durationMinutes: num('Default 60'), remindMinutesBefore: num('Default 30; 0 for none') },
        category: 'calendar', riskLevel: 'low',
        async execute({ title, durationMinutes = 60, remindMinutesBefore = 30, ...when }, user, ctx) {
            const start = parseWhen(when);
            if (!start) return fail('Give the time as isoDate or delayInSeconds.');
            const f = (d) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
            const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SamarthyaBot//EN', 'BEGIN:VEVENT', `UID:${crypto.randomUUID()}`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(start)}`, `DTEND:${f(new Date(start.getTime() + durationMinutes * 60000))}`, `SUMMARY:${title.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n')}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
            const file = await saveFile(user, `calendar/event_${Date.now()}.ics`, ics);
            const remindAt = new Date(start.getTime() - remindMinutesBefore * 60000);
            const remind = remindMinutesBefore > 0 && remindAt > new Date();
            if (remind) await addJob(user, ctx, { kind: 'notify', taskName: title.slice(0, 80), prompt: say(user, `${title} starts at ${ist(start)}`, `${title}, शुरू होने का समय: ${ist(start)}`), nextRunAt: remindAt });
            return ok(`${title}: ${ist(start)} IST, ${durationMinutes} min${remind ? `. Reminder ${remindMinutesBefore} min before` : ''}.\n[Add to Google Calendar](${calendarLink(title, start, durationMinutes)})`, { file });
        },
    },
    gst_reminder: {
        description: `Set a reminder before the next GST due date. Returns: ${Object.keys(gst.RETURNS).join(', ')}.`,
        parameters: { gstType: str('Return type', true), daysBefore: num('Days before the due date, default 3') },
        category: 'calendar', riskLevel: 'low',
        async execute({ gstType, daysBefore = 3 }, user, ctx) {
            const type = gstType.toUpperCase().replace(/\s+/g, '').replace(/^GSTR-?/, 'GSTR-').replace(/^CMP-?/, 'CMP-');
            const due = gst.nextDueDate(type);
            if (!due) return fail(`Unknown return "${gstType}". Known: ${Object.keys(gst.RETURNS).join(', ')}`);
            const at = new Date(Math.max(due.getTime() - daysBefore * 86400000 - 14 * 3600000, Date.now() + 60000)); // about 10 in the morning
            const day = due.toLocaleDateString(say(user, 'en-IN', 'hi-IN'), { timeZone: 'Asia/Kolkata', dateStyle: 'long' });
            await addJob(user, ctx, { kind: 'notify', taskName: say(user, `${type} due`, `${type} की अंतिम तारीख़`), prompt: say(user, `${type} is due on ${day}. ${gst.RETURNS[type].about}.`, `${type} भरने की अंतिम तारीख़ ${day} है।`), nextRunAt: at });
            return ok(`${type} is due on ${day} (${gst.RETURNS[type].about}). Reminder set for ${ist(at)} IST. Dates are sometimes extended, so confirm on gst.gov.in.`);
        },
    },
    upi_generate: {
        description: 'Make a UPI payment link and QR code to receive money. Made on this computer; nothing is sent anywhere.',
        parameters: { upiId: str('UPI ID that receives the money', true), amount: num('Rupees', true), name: str('Payee name'), note: str('Payment note') },
        category: 'tool', riskLevel: 'low',
        async execute({ upiId, amount, name, note }, user) {
            if (!/^[\w.-]{2,}@[a-zA-Z][\w.-]+$/.test(upiId)) return fail(`"${upiId}" is not a valid UPI ID.`);
            if (!(Number(amount) > 0)) return fail('The amount must be more than 0.');
            const q = Object.entries({ pn: name || upiId.split('@')[0], am: Number(amount).toFixed(2), cu: 'INR', tn: note }).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
            const link = `upi://pay?pa=${upiId}&${q}`;
            const file = await saveFile(user, `qr/upi_${Date.now()}.png`, qrImage(link));
            return ok(`₹${Number(amount).toFixed(2)} to ${upiId}\n${link}\nQR code: ${file}`, { file });
        },
    },
    qr_generate: {
        description: 'Make a QR code picture for any text or link. Made on this computer.',
        parameters: { data: str('Text or link', true) },
        category: 'tool', riskLevel: 'low',
        async execute({ data }, user) {
            const file = await saveFile(user, `qr/qr_${Date.now()}.png`, qrImage(data));
            return ok(`QR code saved: ${file}`, { file });
        },
    },
    memory_save: {
        description: 'Remember a lasting fact or preference about the user for future chats. Use the same key to update it. Never store passwords, PINs, OTPs or card numbers.',
        parameters: { key: str('Short name, e.g. home_city', true), value: str('The fact', true) },
        category: 'tool', riskLevel: 'low',
        async execute({ key, value }, user) {
            if (/pass(word|code)|\bpin\b|\botp\b|cvv|card.?number/i.test(key)) return fail('I do not store passwords, PINs or card details.');
            await memoryService.store(uid(user), key, value);
            return ok(`Remembered: ${key}`);
        },
    },
    memory_delete: {
        description: 'Forget a remembered fact.',
        parameters: { key: str('Its key', true) },
        category: 'tool', riskLevel: 'low',
        execute: async ({ key }, user) => await memoryService.delete(uid(user), key) ? ok(`Forgot: ${key}`) : fail(`Nothing is remembered as "${key}".`),
    },
    schedule_background_task: {
        description: 'Have the AI do a task by itself later or on a schedule, for example "every morning summarise the news". The result is sent to the user. For a plain reminder use reminder_set.',
        parameters: { taskName: str('Short name', true), prompt: str('Complete instructions for the task; it will not see this chat', true), ...WHEN, intervalMinutes: num('Repeat every N minutes, at least 5; 0 = once (default)') },
        category: 'system', riskLevel: 'medium',
        async execute({ taskName, prompt, intervalMinutes = 0, ...when }, user, ctx) {
            const every = Number(intervalMinutes) || 0;
            if (every && every < 5) return fail('The shortest interval is 5 minutes.');
            const at = parseWhen(when) || new Date();
            if (at < Date.now() - 60000) return fail(`${ist(at)} is in the past. It is now ${ist()} IST.`);
            const job = await addJob(user, ctx, { kind: 'agent', taskName, prompt, intervalMinutes: every, nextRunAt: at });
            return ok(`"${taskName}" (id ${String(job._id).slice(-6)}) first runs ${ist(at)} IST${every ? `, then every ${every} minutes` : ', once'}. It cannot ask questions while running: anything set to "ask" is skipped and reported.`);
        },
    },
    manage_jobs: {
        description: 'List or cancel reminders and scheduled tasks.',
        parameters: { action: { type: 'string', enum: ['list', 'cancel'], description: 'list or cancel', required: true }, id: str('For cancel: the job id, or "all"') },
        category: 'system', riskLevel: 'low',
        async execute({ action, id }, user) {
            const BackgroundJob = require('../../models/BackgroundJob');
            const jobs = await BackgroundJob.find({ userId: uid(user), isActive: true }).sort({ nextRunAt: 1 });
            if (action === 'list') return ok(jobs.map(j => `${String(j._id).slice(-6)} | ${j.kind === 'notify' ? 'reminder:' : 'task:'} ${j.taskName} | next ${ist(j.nextRunAt)}${j.intervalMinutes ? ` | every ${j.intervalMinutes} min` : ''}`).join('\n') || 'No reminders or scheduled tasks.');
            const chosen = id === 'all' ? jobs : jobs.filter(j => id && String(j._id).endsWith(id));
            if (!chosen.length) return fail(`No job with id "${id}".`);
            await BackgroundJob.updateMany({ _id: { $in: chosen.map(j => j._id) } }, { isActive: false });
            return ok(`Cancelled: ${chosen.map(j => j.taskName).join(', ')}`);
        },
    },
    password_generate: {
        description: 'Make a strong random password.',
        parameters: { length: num('Default 20'), symbols: { type: 'boolean', description: 'Include symbols, default true' } },
        category: 'tool', riskLevel: 'low', secretResult: true,
        async execute({ length = 20, symbols = true }) {
            const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789' + (symbols ? '!@#$%^&*()-_=+[]{}' : '');
            const n = Math.min(Math.max(parseInt(length) || 20, 12), 128);
            return ok(Array.from({ length: n }, () => chars[crypto.randomInt(chars.length)]).join(''));
        },
    },
    hash_text: {
        description: 'Hash a text.',
        parameters: { text: str('Text', true), algorithm: { type: 'string', enum: ['sha256', 'sha512', 'sha1', 'md5'], description: 'Default sha256' } },
        parallel: true, category: 'tool', riskLevel: 'low',
        execute: async ({ text, algorithm = 'sha256' }) => ['sha256', 'sha512', 'sha1', 'md5'].includes(algorithm) ? ok(crypto.createHash(algorithm).update(text).digest('hex')) : fail('Use sha256, sha512, sha1 or md5.'),
    },
    base64_tool: {
        description: 'Encode text to Base64 or decode it.',
        parameters: { text: str('Input', true), mode: { type: 'string', enum: ['encode', 'decode'], description: 'Default encode' } },
        parallel: true, category: 'tool', riskLevel: 'low',
        execute: async ({ text, mode = 'encode' }) => ok(mode === 'decode' ? Buffer.from(text, 'base64').toString('utf8') : Buffer.from(text).toString('base64')),
    },
    timezone_now: {
        description: 'Current date and time in a timezone.',
        parameters: { timezone: str('IANA name, default Asia/Kolkata') },
        parallel: true, category: 'tool', riskLevel: 'low',
        async execute({ timezone = 'Asia/Kolkata' }) {
            try { return ok(`${timezone}: ${new Date().toLocaleString('en-IN', { timeZone: timezone, dateStyle: 'full', timeStyle: 'long' })}`); } catch { return fail(`Unknown timezone "${timezone}".`); }
        },
    },
};

// ─────────── Registry ───────────

class ToolRegistry {
    constructor() {
        this.tools = {};
        for (const [name, t] of Object.entries({ ...fileTools, ...webTools, ...systemTools, ...everydayTools })) this.tools[name] = { name, ...t };
        this.ready = this.loadPlugins();
    }

    /** Each .js file in <workspace>/plugins adds one tool. Only the user can put files there. */
    async loadPlugins() {
        const dir = path.join(WORKSPACE, 'plugins');
        await fsp.mkdir(dir, { recursive: true });
        for (const file of (await fsp.readdir(dir)).filter(f => f.endsWith('.js'))) {
            try {
                const plugin = require(path.join(dir, file));
                if (!plugin?.name || typeof plugin.execute !== 'function') throw new Error('needs "name" and "execute"');
                this.registerTool(plugin.name, { category: 'tool', riskLevel: 'medium', ...plugin, source: 'plugin' });
                console.log(`Plugin loaded: ${plugin.name}`);
            } catch (e) { console.error(`Plugin ${file}: ${e.message}`); }
        }
    }

    registerTool(name, definition) { this.tools[name] = { source: 'plugin', ...definition, name }; }
    getTool(name) { return Object.hasOwn(this.tools, name) ? this.tools[name] : null; }
    getAllTools() { return Object.values(this.tools); }

    /** The tools of the user's pack that their role allows, plus plugins and MCP tools. */
    getToolsForUser(user) {
        const names = new Set((TOOL_PACKS[user.activePack] || TOOL_PACKS.personal).tools);
        return this.getAllTools().filter(t => (names.has(t.name) || t.source) && security.roleAllows(t, user));
    }

    async executeTool(name, args, user, ctx) {
        const tool = this.getTool(name);
        if (!tool) return fail(`There is no tool "${name}".`);
        const started = Date.now();
        const missing = Object.entries(tool.parameters?.type === 'object' ? {} : tool.parameters || {}).filter(([k, p]) => p.required && (args[k] === undefined || args[k] === null)).map(([k]) => k);
        if (missing.length) return fail(`${name} needs: ${missing.join(', ')}`);
        try {
            const r = await tool.execute(args, user, ctx);
            return { ...r, result: typeof r?.result === 'string' ? r.result : JSON.stringify(r?.result ?? r), success: r?.success !== false, executionTime: Date.now() - started };
        } catch (e) {
            const reason = e.code === 'ENOENT' ? `not found: ${path.relative(WORKSPACE, e.path || '') || e.message}` : e.message.split('\n')[0];
            return fail(reason);
        }
    }

    /** Puts a file back as it was before a tool changed it. */
    async undo({ path: full, existed, content }) {
        const check = sandbox.validatePath(full);
        if (!check.allowed) throw new Error(check.reason);
        if (!existed) return fsp.rm(full, { force: true });
        await fsp.mkdir(path.dirname(full), { recursive: true });
        await fsp.writeFile(full, Buffer.from(content, 'base64'));
    }
}

module.exports = Object.assign(new ToolRegistry(), { calculate, parseWhen, parseDuckDuckGo, userDir, resolvePath, saveFile });
