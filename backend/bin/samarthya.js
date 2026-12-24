#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 19)) {
    console.error(`SamarthyaBot needs Node.js 20.19 or newer. You have ${process.version}. Get it at https://nodejs.org`);
    process.exit(1);
}

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { parseArgs } = require('util');
const { Writable } = require('stream');
const { HOME, ENV_PATH, WORKSPACE, VERSION, readEnvFile, writeEnvFile } = require('../config/env');
const { PROVIDERS, activeProvider } = require('../config/providers');

const STATE_FILE = path.join(HOME, 'server.json');
const LOG_FILE = path.join(HOME, 'server.log');

const color = (code) => (s) => process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : String(s);
const bold = color(1);
const dim = color(2);
const red = color(31);
const green = color(32);
const orange = color('38;5;208');
const pass = (s) => console.log(`${green('✓')} ${s}`);
const warn = (s) => console.log(`${orange('!')} ${s}`);
const failed = (s) => console.log(`${red('✗')} ${s}`);

// ─────────── Questions ───────────

let rl;
let muted = false;
function terminal() {
    if (!process.stdin.isTTY) throw new Error('This needs a terminal. For scripts, pass the values as options; see "samarthya help".');
    const output = new Writable({ write(chunk, _, done) { if (!muted) process.stdout.write(chunk); done(); } });
    rl ||= require('readline/promises').createInterface({ input: process.stdin, output, terminal: true });
    return rl;
}
const ask = async (question, fallback = '') => (await terminal().question(`${question}${fallback ? dim(` [${fallback}]`) : ''}: `)).trim() || fallback;
/** The typed or pasted value is not shown. */
async function askSecret(question) {
    terminal();
    process.stdout.write(`${question} ${dim('(hidden)')}: `);
    muted = true;
    try { return (await rl.question('')).trim(); } finally { muted = false; process.stdout.write('\n'); }
}
async function choose(title, options, fallback = 0) {
    console.log(`\n${bold(title)}`);
    options.forEach((o, i) => console.log(`  ${String(i + 1).padStart(2)}. ${o}`));
    for (;;) {
        const n = Number(await ask('Number', String(fallback + 1)));
        if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
    }
}
const confirm = async (question, yes = true) => /^y/i.test(await ask(`${question} (y/n)`, yes ? 'y' : 'n'));

function save(values) {
    const all = { ...readEnvFile(), ...values };
    for (const k of Object.keys(values)) { if (values[k] === null) { delete all[k]; delete process.env[k]; } else process.env[k] = values[k]; }
    writeEnvFile(all);
}

// ─────────── The running server ───────────

async function call(route, { method = 'GET', body, port } = {}) {
    port ||= JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).port;
    const res = await fetch(`http://127.0.0.1:${port}/api${route}`, {
        method, headers: { Authorization: `Bearer ${process.env.ACCESS_TOKEN}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message);
    return data;
}

/** The running server, or null. Asks it for its name, so another program on the port is never mistaken for it. */
async function running() {
    try {
        const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        const health = await call('/health', { port: state.port });
        return health.name === 'SamarthyaBot' ? { ...state, version: health.version } : null;
    } catch { return null; }
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function start({ detach }) {
    const server = await running();
    if (server) return pass(`Already running: http://localhost:${server.port}`);
    if (!detach) { rl?.close(); require('../server'); return new Promise(() => { }); }
    const log = fs.openSync(LOG_FILE, 'w', 0o600);
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { detached: true, stdio: ['ignore', log, log], windowsHide: true });
    child.unref();
    let exited = false;
    child.on('exit', () => { exited = true; });
    for (let i = 0; i < 600 && !exited; i++) { // the first start may download the database
        await wait(500);
        const up = await running();
        if (up) return pass(`Running: http://localhost:${up.port}   ${dim(`log: ${LOG_FILE}`)}`);
        if (i === 20) console.log(dim('Still starting. The first start downloads the database (about 100 MB)...'));
    }
    throw new Error(`The server did not start:\n${fs.readFileSync(LOG_FILE, 'utf8').slice(-1500)}`);
}

async function stop() {
    const server = await running();
    if (!server) { console.log('SamarthyaBot is not running.'); return false; }
    await call('/platform/shutdown', { method: 'POST' }).catch(() => process.kill(server.pid, 'SIGTERM'));
    for (let i = 0; i < 40; i++) {
        try { process.kill(server.pid, 0); } catch { pass('Stopped.'); return true; }
        await wait(500);
    }
    process.kill(server.pid, 'SIGKILL');
    pass('Stopped (forced).');
    return true;
}

async function applyChanges() {
    if (!await running()) return console.log(dim('Start the bot with: samarthya gateway'));
    if (!process.stdin.isTTY || await confirm('Restart the bot now to use the new settings?')) { await stop(); await start({ detach: true }); }
}

async function linkCode() {
    if (!await running()) return console.log(`Start the bot, then run ${bold('samarthya link')} to connect your chat account.`);
    const { code, minutes } = await call('/channels/link-code', { method: 'POST' });
    console.log(`\nNow send this message to the bot in the chat app, within ${minutes} minutes:\n\n    ${bold(`link ${code}`)}\n`);
}

// ─────────── AI ───────────

async function testAI() {
    const llm = require('../services/llm/llmService');
    const started = Date.now();
    try {
        const r = await llm.chat([{ role: 'user', content: 'Call the ping tool.' }], { system: 'You test tools.', tools: [{ name: 'ping', description: 'Replies pong.', parameters: {} }] });
        const p = activeProvider();
        pass(`${p.name}: ${r.model} answered in ${((Date.now() - started) / 1000).toFixed(1)} s${r.toolCalls.length ? ' and can use tools' : ''}`);
        if (!r.toolCalls.length) warn('This model did not call the test tool. Automation needs a model that supports tools.');
        if (r.notice) warn(r.notice);
        return true;
    } catch (e) { failed(llm.explain(e)); return false; }
}

async function onboard(o) {
    console.log(`\n${bold('SamarthyaBot setup')}   ${dim(`settings are saved in ${ENV_PATH}`)}`);
    const ids = Object.keys(PROVIDERS);
    let id = o.provider?.toLowerCase();
    if (id && !PROVIDERS[id]) throw new Error(`Unknown provider "${id}". Use one of: ${ids.join(', ')}`);
    id ||= ids[await choose('Which AI should the bot use?', ids.map(i => `${PROVIDERS[i].name} ${dim(PROVIDERS[i].tag)}`), Math.max(0, ids.indexOf(readEnvFile().ACTIVE_PROVIDER)))];
    const p = PROVIDERS[id];
    const values = { ACTIVE_PROVIDER: id, USE_OLLAMA: null, OLLAMA_MODEL: null, ACTIVE_MODEL: o.model || p.defaultModel };

    if (id === 'custom') values.CUSTOM_BASE_URL = o.url || await ask('Server address, e.g. http://localhost:1234/v1', process.env.CUSTOM_BASE_URL);
    if (id === 'ollama') {
        values.OLLAMA_URL = o.url || process.env.OLLAMA_URL || 'http://localhost:11434';
        const installed = await fetch(`${values.OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(4000) }).then(r => r.json()).then(d => d.models.map(m => m.name)).catch(() => null);
        if (!installed) warn('Ollama is not running. Install it from https://ollama.com and start it.');
        else if (!installed.length) warn(`No model downloaded yet. Run: ollama pull ${p.defaultModel}`);
        else if (!o.model) values.ACTIVE_MODEL = installed.includes(p.defaultModel) ? p.defaultModel : process.stdin.isTTY ? installed[await choose('Which model?', installed)] : installed[0];
    }
    if (id === 'custom' && !o.model) values.ACTIVE_MODEL = await ask('Model name');
    if (p.envKey) {
        let key = o.key;
        if (!key && process.stdin.isTTY) {
            if (p.keyUrl) console.log(`\nGet a key at ${bold(p.keyUrl)}`);
            key = await askSecret(`${p.name} API key${process.env[p.envKey] ? ', Enter keeps the current one' : ''}`);
        }
        if (key) values[p.envKey] = key;
    }
    save(values);
    console.log('');
    const ok = await testAI();
    if (process.stdin.isTTY && !o.provider) {
        for (const [name, title] of [['telegram', 'Telegram'], ['discord', 'Discord'], ['slack', 'Slack'], ['whatsapp', 'WhatsApp']]) {
            if (!CHANNELS[name].keys.every(([k]) => process.env[k]) && await confirm(`Connect ${title}?`, false)) await channel(name, {}, true);
        }
    }
    console.log(ok ? `\nReady. Start the bot with: ${bold('samarthya gateway')}\n` : `\nThe settings are saved, but the AI did not answer. Fix that first, then run: ${bold('samarthya doctor')}\n`);
    if (!ok) process.exitCode = 1;
}

async function model(o, [wanted]) {
    const llm = require('../services/llm/llmService');
    const p = activeProvider();
    if (!wanted) {
        const models = await llm.listModels();
        console.log(`\n${p.name}, now using ${bold(p.model)}`);
        if (!process.stdin.isTTY) return console.log(models.join('\n'));
        wanted = models[await choose('Models available with your key', models, Math.max(0, models.indexOf(p.model)))];
    }
    save({ ACTIVE_MODEL: wanted });
    if (await testAI()) await applyChanges();
}

// ─────────── Channels ───────────

const CHANNELS = {
    telegram: {
        steps: ['In Telegram, open @BotFather and send /newbot.', 'Copy the token it gives you.'],
        keys: [['TELEGRAM_BOT_TOKEN', 'Bot token', true]],
    },
    discord: {
        steps: ['Open https://discord.com/developers/applications and create an application.', 'Bot: copy the token and turn on "Message Content Intent".', 'OAuth2 > URL Generator: choose "bot" with "Send Messages" and "Attach Files", then open the link to invite it.'],
        keys: [['DISCORD_BOT_TOKEN', 'Bot token', true]],
    },
    slack: {
        steps: ['Open https://api.slack.com/apps, choose Create New App > From a manifest, and paste docs/slack-manifest.yml from the project page.', 'Basic Information > App-Level Tokens: create one with the scope connections:write (starts with xapp-).', 'Install App: install it and copy the Bot User OAuth Token (starts with xoxb-).'],
        keys: [['SLACK_BOT_TOKEN', 'Bot token (xoxb-)', true], ['SLACK_APP_TOKEN', 'App token (xapp-)', true]],
    },
    whatsapp: {
        steps: ['Open https://developers.facebook.com/apps, create a Business app and add WhatsApp.', 'WhatsApp > API Setup: copy the Phone number ID and an access token (a System User token does not expire).', 'App settings > Basic: copy the App secret.', 'After this: WhatsApp > Configuration: set the webhook to https://YOUR-HOST/api/whatsapp/webhook, enter the verify token and subscribe to "messages".', '"samarthya tunnel" gives you a public address for testing.'],
        keys: [['WHATSAPP_API_TOKEN', 'Access token', true], ['WHATSAPP_PHONE_NUMBER_ID', 'Phone number ID'], ['WHATSAPP_APP_SECRET', 'App secret', true], ['WHATSAPP_VERIFY_TOKEN', 'Verify token (any text you choose)']],
    },
};

async function channel(name, o, duringSetup) {
    const { steps, keys } = CHANNELS[name];
    const values = {};
    if (o.token) values[keys[0][0]] = o.token;
    if (!o.token || keys.length > 1) {
        console.log(`\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}\n`);
        for (const [key, label, secret] of keys) {
            if (values[key]) continue;
            const value = secret ? await askSecret(`${label}${process.env[key] ? ', Enter keeps the current one' : ''}`) : await ask(label, process.env[key]);
            if (value) values[key] = value;
            else if (!process.env[key]) return warn('Nothing saved.');
        }
    }
    save(values);
    pass(`${name} settings saved.`);
    if (duringSetup) return;
    await applyChanges();
    await linkCode();
}

async function email(o) {
    console.log('\nFor Gmail, make an App Password at https://myaccount.google.com/apppasswords (needs 2-step verification).');
    const values = { SMTP_EMAIL: o.user || await ask('Email address', process.env.SMTP_EMAIL), SMTP_PASSWORD: await askSecret('App password') || process.env.SMTP_PASSWORD };
    const host = await ask('SMTP server (Enter for Gmail)', process.env.SMTP_HOST);
    if (host) { values.SMTP_HOST = host; values.SMTP_PORT = await ask('Port', process.env.SMTP_PORT || '465'); }
    save(values);
    await checkEmail();
    await applyChanges();
}

function checkEmail() {
    const { SMTP_EMAIL, SMTP_PASSWORD, SMTP_HOST, SMTP_PORT } = process.env;
    const auth = { user: SMTP_EMAIL, pass: SMTP_PASSWORD };
    const port = Number(SMTP_PORT) || 465;
    return require('nodemailer').createTransport(SMTP_HOST ? { host: SMTP_HOST, port, secure: port === 465, auth } : { service: 'gmail', auth }).verify()
        .then(() => pass(`Email: signed in as ${SMTP_EMAIL}`), e => failed(`Email: ${e.message}`));
}

// ─────────── Checks ───────────

async function doctor() {
    console.log(`\n${bold('SamarthyaBot doctor')}   v${VERSION}, Node ${process.version}, ${process.platform}\n`);
    const open = process.platform !== 'win32' && fs.existsSync(ENV_PATH) && (fs.statSync(ENV_PATH).mode & 0o077);
    open ? failed(`Other users of this computer can read ${ENV_PATH}. Run: chmod 600 ${ENV_PATH}`) : pass(`Settings: ${ENV_PATH}`);
    try { fs.mkdirSync(WORKSPACE, { recursive: true }); fs.accessSync(WORKSPACE, fs.constants.W_OK); pass(`Workspace: ${WORKSPACE}`); } catch (e) { failed(`Workspace: ${e.message}`); }
    await testAI();
    const browser = require('../services/system/platform').findBrowser();
    browser ? pass(`Browser: ${browser}`) : warn('Browser automation: no Chrome, Edge, Brave or Chromium found. Install one or set CHROME_PATH.');
    if (process.env.SMTP_EMAIL && process.env.SMTP_PASSWORD) await checkEmail(); else console.log(dim('- Email: not set up (samarthya email)'));
    const server = await running();
    if (!server) return console.log(dim('- Server: not running (samarthya gateway)'));
    pass(`Server: v${server.version} on http://localhost:${server.port}`);
    if (server.version !== VERSION) warn(`The server is still version ${server.version}. Run: samarthya restart`);
    for (const c of (await call('/platform/status')).status.channels) {
        if (!c.configured) console.log(dim(`- ${c.name}: not set up (samarthya ${c.id})`));
        else c.connected ? pass(`${c.name}: ${c.detail}`) : failed(`${c.name}: not connected. ${c.detail || `See ${LOG_FILE}`}`);
    }
}

async function status() {
    const server = await running();
    if (!server) return console.log('SamarthyaBot is not running. Start it with: samarthya gateway');
    const { status: s } = await call('/platform/status');
    console.log(`\n${green('●')} ${bold(`SamarthyaBot v${s.version}`)}  http://localhost:${server.port}\n`);
    const row = (k, v) => console.log(`  ${k.padEnd(12)}${v}`);
    row('AI', `${s.provider} (${s.model})${s.aiReady ? '' : red('  no API key')}`);
    row('Uptime', `${(s.uptime / 3600).toFixed(1)} h`);
    row('Tools', s.totalTools);
    row('Jobs', s.activeBackgroundJobs);
    row('Channels', s.channels.filter(c => c.connected).map(c => c.name).join(', ') || 'dashboard only');
    if (Object.keys(s.mcp).length) row('MCP', Object.entries(s.mcp).map(([k, v]) => `${k}: ${v}`).join(', '));
    console.log('');
}

async function config(_, [action = 'list', key, ...rest]) {
    const secret = (k) => /KEY|TOKEN|SECRET|PASSWORD/.test(k);
    if (action === 'list') {
        for (const [k, v] of Object.entries(readEnvFile())) console.log(`${k}=${secret(k) ? `${v.slice(0, 4)}…(${v.length})` : v}`);
        return console.log(dim(`\n${ENV_PATH}`));
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(key || '')) throw new Error('Use: samarthya config get|set|unset NAME [value]');
    if (action === 'get') return console.log(readEnvFile()[key] ?? '');
    if (action === 'unset') { save({ [key]: null }); pass(`${key} removed`); return applyChanges(); }
    if (action !== 'set') throw new Error('Use: samarthya config list|get|set|unset');
    const value = rest.join(' ') || (secret(key) ? await askSecret(key) : await ask(key));
    if (!value) throw new Error('No value given.');
    save({ [key]: value });
    pass(`${key} saved`);
    await applyChanges();
}

async function tunnel() {
    const server = await running();
    if (!server) throw new Error('Start the bot first: samarthya gateway --detach');
    console.log(`Opening a temporary public address with Cloudflare. ${dim('Only needed for WhatsApp. Ctrl+C closes it.')}\nVisitors need an access token; the WhatsApp webhook accepts only messages signed by Meta.\n`);
    const cloudflaredArgs = ['tunnel', '--url', `http://localhost:${server.port}`];
    const installed = (process.env.PATH || '').split(path.delimiter).some(d => ['cloudflared', 'cloudflared.exe'].some(f => fs.existsSync(path.join(d, f))));
    const child = installed ? spawn('cloudflared', cloudflaredArgs) : spawn('npm', ['exec', '--yes', '--', 'cloudflared', ...cloudflaredArgs], { shell: process.platform === 'win32' });
    let shown = false;
    let output = '';
    const read = (d) => {
        output = (output + d).slice(-4000);
        const url = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
        if (url && !shown) { shown = true; console.log(`Webhook address:  ${bold(`${url}/api/whatsapp/webhook`)}\nVerify token:     the WHATSAPP_VERIFY_TOKEN you chose`); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => shown || !code ? resolve() : reject(new Error(output))); });
}

// ─────────── Commands ───────────

const help = () => console.log(`
${bold('SamarthyaBot')} v${VERSION}

  ${bold('samarthya onboard')}             choose the AI and enter its key
      --provider gemini --key KEY [--model NAME] [--url ADDRESS]    without questions
  ${bold('samarthya gateway')} [--detach]  start the bot (--detach: in the background)
  ${bold('samarthya stop')} | ${bold('restart')} | ${bold('status')}
  ${bold('samarthya doctor')}              check the settings, AI, browser and channels
  ${bold('samarthya model')} [NAME]        list the provider's models and choose one

  ${bold('samarthya telegram')} | ${bold('discord')} | ${bold('slack')} | ${bold('whatsapp')}    connect a chat app
  ${bold('samarthya link')}                code that connects your chat account to the bot
  ${bold('samarthya email')}               set up sending email
  ${bold('samarthya tunnel')}              temporary public address for the WhatsApp webhook

  ${bold('samarthya config')} [list | get NAME | set NAME VALUE | unset NAME]
  ${bold('samarthya version')}
`);

const COMMANDS = {
    onboard, model, email, doctor, status, config, tunnel, help,
    gateway: start, start,
    stop, link: linkCode,
    restart: async () => { await stop(); await start({ detach: true }); },
    version: () => console.log(VERSION),
    ...Object.fromEntries(Object.keys(CHANNELS).map(n => [n, (o) => channel(n, o)])),
};

(async () => {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: { provider: { type: 'string' }, key: { type: 'string' }, model: { type: 'string' }, url: { type: 'string' }, token: { type: 'string' }, user: { type: 'string' }, detach: { type: 'boolean', short: 'd' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    });
    const name = values.help ? 'help' : values.version ? 'version' : positionals[0] || 'help';
    if (!Object.hasOwn(COMMANDS, name)) throw new Error(`Unknown command "${name}". Run: samarthya help`);
    await COMMANDS[name](values, positionals.slice(1));
    process.exit();
})().catch(e => { console.error(red(e.message)); process.exit(1); });
