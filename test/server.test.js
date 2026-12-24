/**
 * Starts the real server against stand-ins for the AI and for the chat apps,
 * and uses it over HTTP the way the dashboard and those apps do.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocketServer } = require('ws');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'samarthya-server-')));
const home = path.join(root, 'home');
fs.mkdirSync(home, { recursive: true });
const wait = async (what, check, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 50))) { const v = await check(); if (v) return v; }
    throw new Error(`Timed out: ${what}`);
};

// ── Stand-ins ──

const sent = { telegram: [], discord: [], slack: [], whatsapp: [] };
const updates = []; // for Telegram's getUpdates
const sockets = {};
let port, mockPort, server, log = '';

/** The "AI": "use <tool> <json>" calls that tool, a tool result is repeated, anything else is echoed. */
function think({ messages }) {
    const last = messages.at(-1);
    const text = typeof last.content === 'string' ? last.content : last.content.map(c => c.text || '').join('');
    const call = last.role === 'user' && text.match(/^use (\w+) (.*)$/s);
    const message = call ? { role: 'assistant', content: '', tool_calls: [{ id: `c${Date.now()}`, type: 'function', function: { name: call[1], arguments: call[2] } }] }
        : { role: 'assistant', content: last.role === 'tool' ? `Result: ${text}` : `Echo: ${text}` };
    return { model: 'mock', choices: [{ message, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { total_tokens: 5 } };
}

const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const type = req.headers['content-type'] || '';
    const body = type.includes('json') ? JSON.parse(raw) : type.includes('urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : raw;
    const answer = (data) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)); };
    const [, app, ...rest] = req.url.split('?')[0].split('/');
    const method = rest.at(-1);
    if (app === 'llm') return answer(think(body));
    if (app === 'telegram') {
        if (method === 'getMe') return answer({ ok: true, result: { username: 'mock_bot' } });
        if (method === 'getUpdates') { await new Promise(r => setTimeout(r, 50)); return answer({ ok: true, result: updates.splice(0) }); }
        if (method === 'sendMessage') sent.telegram.push(body);
        return answer({ ok: true, result: {} });
    }
    if (app === 'discord') {
        if (method === 'bot') return answer({ url: `ws://127.0.0.1:${mockPort}/discord` });
        if (method === 'messages') sent.discord.push(body);
        return answer({});
    }
    if (app === 'slack') {
        if (method === 'auth.test') return answer({ ok: true, user_id: 'UBOT', user: 'bot', team: 'Mock' });
        if (method === 'apps.connections.open') return answer({ ok: true, url: `ws://127.0.0.1:${mockPort}/slack` });
        if (method === 'chat.postMessage') sent.slack.push(body);
        return answer({ ok: true });
    }
    if (method === 'messages' && body.type) sent.whatsapp.push(body);
    answer({ verified_name: 'Mock', display_phone_number: '1' });
});
new WebSocketServer({ server: mock }).on('connection', (ws, req) => {
    const app = sockets[req.url.replace(/[/?].*$/, '') || req.url.slice(1).split(/[/?]/)[0]] = ws;
    if (req.url.startsWith('/slack')) return app.send(JSON.stringify({ type: 'hello' }));
    app.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 1000 } }));
    app.on('message', (m) => {
        const { op } = JSON.parse(m);
        if (op === 1) app.send(JSON.stringify({ op: 11 }));
        if (op === 2) app.send(JSON.stringify({ op: 0, s: 1, t: 'READY', d: { session_id: 's', resume_gateway_url: `ws://127.0.0.1:${mockPort}/discord`, user: { id: 'BOT', username: 'mock' } } }));
    });
});

const MCP_SERVER = `require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l); if (m.id === undefined) return;
  const result = { initialize: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'm' } }, 'tools/list': { tools: [{ name: 'add', description: 'Add', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } } }] }, 'tools/call': { content: [{ type: 'text', text: 'sum ' + (m.params?.arguments?.a + m.params?.arguments?.b) }] } }[m.method];
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); });`;
const REDIRECT = `const real = fetch; const to = { 'api.telegram.org': 'telegram', 'discord.com': 'discord', 'slack.com': 'slack', 'graph.facebook.com': 'whatsapp' };
  globalThis.fetch = (url, o) => { const u = new URL(url); return real(to[u.host] ? 'http://127.0.0.1:' + process.env.MOCK_PORT + '/' + to[u.host] + u.pathname + u.search : url, o); };`;

// ── Client ──

async function call(route, { method, body, token, headers } = {}) {
    const res = await fetch(`http://localhost:${port}/api${route}`, {
        method: method || (body ? 'POST' : 'GET'), body: body && JSON.stringify(body),
        headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }), ...headers },
    });
    const text = await res.text();
    try { return { status: res.status, ...JSON.parse(text) }; } catch { return { status: res.status, text }; }
}
const say = (message, conversationId, token) => call('/chat/message', { body: { message, conversationId }, token });
const use = (tool, args, ...rest) => say(`use ${tool} ${JSON.stringify(args)}`, ...rest);

test.before(async () => {
    await new Promise(r => mock.listen(0, '127.0.0.1', r));
    mockPort = mock.address().port;
    port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    fs.writeFileSync(path.join(root, 'mcp.js'), MCP_SERVER);
    fs.writeFileSync(path.join(root, 'redirect.js'), REDIRECT);
    fs.writeFileSync(path.join(home, 'mcp.json'), JSON.stringify({ mcpServers: { math: { command: 'node', args: [path.join(root, 'mcp.js')] } } }));

    server = spawn(process.execPath, ['--require', path.join(root, 'redirect.js'), path.join(__dirname, '..', 'backend', 'server.js')], {
        env: {
            ...process.env, SAMARTHYA_HOME: home, WORKSPACE_PATH: path.join(root, 'ws'), PORT: port, MOCK_PORT: mockPort, HEARTBEAT_ENABLED: 'false', MONGO_URI: '', MONGODB_URI: '',
            ACTIVE_PROVIDER: 'custom', CUSTOM_BASE_URL: `http://127.0.0.1:${mockPort}/llm`, CUSTOM_API_KEY: 'k', ACTIVE_MODEL: 'mock', GEMINI_API_KEY: '', OPENAI_API_KEY: '',
            TELEGRAM_BOT_TOKEN: 't', DISCORD_BOT_TOKEN: 'd', SLACK_BOT_TOKEN: 's', SLACK_APP_TOKEN: 'a',
            WHATSAPP_API_TOKEN: 'w', WHATSAPP_PHONE_NUMBER_ID: '42', WHATSAPP_APP_SECRET: 'secret', WHATSAPP_VERIFY_TOKEN: 'verify',
        },
    });
    for (const s of [server.stdout, server.stderr]) s.on('data', d => { log += d; });
    await wait('server start', async () => {
        if (server.exitCode !== null) throw new Error(log);
        const r = await call('/platform/status').catch(() => null);
        return r?.status?.channels?.every(c => c.connected) && r.status.mcp.math;
    }, 240000).catch(e => { throw new Error(`${e.message}\n${log}`); }); // the first run downloads the database
});

test.after(async () => {
    const gone = server.exitCode === null && new Promise(r => server.once('exit', r));
    await call('/platform/shutdown', { method: 'POST' }).catch(() => server.kill());
    await gone;
    mock.closeAllConnections();
    mock.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('a tool runs, is logged, and its file change can be undone', async () => {
    const r = await use('file_write', { path: 'a.txt', content: 'hello' });
    assert.equal(r.message.toolCalls[0].status, 'completed', JSON.stringify(r));
    assert.equal((await call('/files/read?path=a.txt')).content, 'hello');
    const { logs } = await call('/audit/logs');
    assert.equal(logs[0].action, 'file_write');
    assert.equal((await call(`/audit/rollback/${logs[0]._id}`, { method: 'POST' })).status, 200);
    assert.equal((await call('/files/read?path=a.txt')).status, 404);
});

test('a shell command waits for the answer', async () => {
    const asked = await use('run_command', { command: 'echo one two' });
    assert.equal(asked.message.approval[0].tool, 'run_command');
    const done = await say('/approve', asked.conversationId);
    assert.match(done.message.content, /one two/);
    const again = await use('run_command', { command: 'echo three' });
    const refused = await say('no', again.conversationId);
    assert.equal(refused.message.toolCalls[0].status, 'blocked');
});

test('private addresses, secrets and other folders are out of reach for tools', async () => {
    for (const [tool, args] of [['web_read', { url: `http://127.0.0.1:${port}/api/auth/profile` }], ['file_read', { path: path.join(home, '.env') }], ['file_write', { path: '../plugins/x.js', content: '' }]]) {
        assert.equal((await use(tool, args)).message.toolCalls[0].status, 'failed', tool);
    }
});

test('MCP tools ask first, then work', async () => {
    const asked = await use('math__add', { a: 2, b: 3 });
    assert.ok(asked.message.approval);
    assert.match((await say('yes', asked.conversationId)).message.content, /sum 5/);
});

test('the bot answers in the chosen language', async () => {
    await call('/auth/profile', { method: 'PUT', body: { language: 'hindi' } });
    assert.match((await say('/stop')).message.content, /कोई काम नहीं/);
    await call('/auth/profile', { method: 'PUT', body: { language: 'english' } });
    assert.match((await say('/stop')).message.content, /Nothing is running/);
});

test('other websites, proxies and wrong tokens get nothing', async () => {
    assert.equal((await call('/chat/message', { body: { message: 'hi' }, headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call('/auth/profile', { headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 401);
    assert.equal((await call('/auth/profile', { headers: { 'x-forwarded-for': '1.2.3.4' }, token: 'wrong' })).status, 401);
    assert.equal((await call('/auth/login', { body: { token: 'wrong' } })).status, 401);
});

test('people have separate data and only the rights of their role', async () => {
    const member = await call('/users', { body: { name: 'Member', role: 'member' } });
    const viewer = await call('/users', { body: { name: 'Viewer', role: 'viewer' } });
    const { conversationId } = await say('owner secret');
    assert.equal((await call(`/chat/conversations/${conversationId}`, { token: member.token })).status, 404);
    assert.equal((await call('/users', { token: member.token })).status, 403);
    assert.equal((await call('/files/mkdir', { body: { name: 'x' }, token: viewer.token })).status, 403);
    assert.equal((await use('file_write', { path: 'm.txt', content: 'x' }, undefined, member.token)).message.toolCalls[0].status, 'completed');
    assert.equal((await call('/files/read?path=m.txt')).status, 404, 'not in the owner\'s folder');
    assert.equal((await use('run_command', { command: 'echo hi' }, undefined, member.token)).message.toolCalls[0].status, 'blocked');
    assert.equal((await use('file_write', { path: 'v.txt', content: 'x' }, undefined, viewer.token)).message.toolCalls[0].status, 'blocked');
    await call(`/users/${member.user.id}`, { method: 'PATCH', body: { isActive: false } });
    assert.equal((await call('/auth/profile', { token: member.token, headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 401);
});

test('a reminder is delivered', async () => {
    await use('reminder_set', { message: 'drink water', delayInSeconds: 1 });
    await wait('the reminder', async () => {
        const c = (await call('/chat/conversations')).conversations.find(x => x.source === 'notifications');
        return c && /drink water/.test(JSON.stringify(await call(`/chat/conversations/${c._id}`)));
    });
});

// How a person writes to the bot, and presses its button, in each app.
let id = 0;
const signed = (message) => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '42' }, messages: [message] } }] }] });
    return fetch(`http://localhost:${port}/api/whatsapp/webhook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}` } });
};
const APPS = {
    telegram: {
        write: (text) => updates.push({ update_id: ++id, message: { chat: { id: 7, type: 'private' }, from: { id: 7 }, text } }),
        press: (data) => updates.push({ update_id: ++id, callback_query: { id: 'q', from: { id: 7 }, data, message: { message_id: 1, chat: { id: 7 } } } }),
    },
    discord: {
        write: (content) => sockets.discord.send(JSON.stringify({ op: 0, s: ++id, t: 'MESSAGE_CREATE', d: { author: { id: '7' }, channel_id: '9', content } })),
        press: (custom_id) => sockets.discord.send(JSON.stringify({ op: 0, s: ++id, t: 'INTERACTION_CREATE', d: { type: 3, id: 'i', token: 't', user: { id: '7' }, channel_id: '9', data: { custom_id } } })),
    },
    slack: {
        write: (text) => sockets.slack.send(JSON.stringify({ envelope_id: `e${++id}`, type: 'events_api', payload: { event_id: `v${id}`, event: { type: 'message', channel_type: 'im', user: 'U7', channel: 'D9', text } } })),
        press: (value) => sockets.slack.send(JSON.stringify({ envelope_id: `e${++id}`, type: 'interactive', payload: { type: 'block_actions', user: { id: 'U7' }, channel: { id: 'D9' }, message: { ts: '1', text: '', blocks: [] }, actions: [{ value }] } })),
    },
    whatsapp: {
        write: (body) => signed({ id: `m${++id}`, from: '917', type: 'text', text: { body } }),
        press: (button) => signed({ id: `m${++id}`, from: '917', type: 'interactive', interactive: { button_reply: { id: button } } }),
    },
};
for (const [name, app] of Object.entries(APPS)) {
    test(`${name}: strangers are refused, a linked account can chat and approve`, async () => {
        const said = (pattern) => wait(`${name} ${pattern}\n${log.slice(-2000)}`, () => sent[name].some(m => pattern.test(JSON.stringify(m))));
        await app.write('hello');
        await said(/private bot/);
        assert.ok(!sent[name].some(m => /Echo/.test(JSON.stringify(m))));
        await app.write(`link ${(await call('/channels/link-code', { method: 'POST' })).code}`);
        await said(/Connected to/);
        await app.write('good morning');
        await said(/Echo: good morning/);
        await app.write(`use run_command {"command":"echo from ${name}"}`);
        await said(/Always/); // the buttons
        await app.press('yes');
        await said(new RegExp(`exit code 0`));
    });
}

test('WhatsApp messages that Meta did not sign are refused', async () => {
    assert.equal((await call('/whatsapp/webhook', { body: { entry: [] }, headers: { 'x-hub-signature-256': 'sha256=0' } })).status, 401);
    assert.equal((await call('/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=77')).text ?? '77', '77');
    assert.equal((await call('/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=77')).status, 403);
});

test('emergency stop cancels every job', async () => {
    await use('reminder_set', { message: 'later', delayInSeconds: 9999 });
    assert.equal((await call('/platform/jobs')).jobs.length, 1);
    await call('/platform/emergency-stop', { method: 'POST' });
    assert.equal((await call('/platform/jobs')).jobs.length, 0);
});
