const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'samarthya-unit-')));
process.env.SAMARTHYA_HOME = path.join(root, 'home');
process.env.WORKSPACE_PATH = path.join(root, 'ws');
fs.mkdirSync(process.env.WORKSPACE_PATH);
const env = require('../backend/config/env');
const sandbox = require('../backend/services/security/sandboxService');
const security = require('../backend/services/security/securityService');
const registry = require('../backend/services/tools/toolRegistry');
const access = require('../backend/services/access/accessService');
const commands = require('../backend/services/chat/commandService');
const { nextRun, parseTasks } = require('../backend/services/chat/jobService');
const { LABELS, TOOL_PACKS, PERMISSIONS } = require('../backend/config/constants');
const gst = require('../backend/services/system/gst');
const { split, toTelegram } = require('../backend/services/channels/format');
const { encrypt, decrypt } = require('../backend/services/memory/memoryService');
const { chunk } = require('../backend/services/knowledge/knowledgeService');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('paths outside the workspace and private files are refused', () => {
    const ok = (p) => sandbox.validatePath(p).allowed;
    assert.ok(ok(path.join(env.WORKSPACE, 'a.txt')));
    assert.ok(!ok(path.join(env.WORKSPACE, '..', 'x')));
    assert.ok(!ok(`${env.WORKSPACE}-other`));
    assert.ok(!ok(env.ENV_PATH));
    assert.ok(!ok(path.join(env.WORKSPACE, 'plugins', 'evil.js')));
    assert.ok(!ok(path.join(env.WORKSPACE, 'HEARTBEAT.md')));
    try { fs.symlinkSync(os.homedir(), path.join(env.WORKSPACE, 'link'), 'junction'); } catch { return; }
    assert.ok(!ok(path.join(env.WORKSPACE, 'link', 'x')), 'a link does not lead out');
});

test('members stay in their own folder', () => {
    const member = { _id: 'm1', role: 'member' };
    assert.ok(registry.resolvePath('notes.txt', member, { write: true }));
    assert.ok(registry.resolvePath('shared/a.txt', member));
    assert.throws(() => registry.resolvePath('shared/a.txt', member, { write: true }));
    assert.throws(() => registry.resolvePath('../m2/a.txt', member));
});

test('destructive commands and private paths are blocked', () => {
    const ok = (c) => sandbox.validateCommand(c).allowed;
    for (const c of ['ls -la', 'git status', 'echo hi > out.txt']) assert.ok(ok(c), c);
    for (const c of ['rm -rf /', 'sudo rm -rf ~', 'echo a && shutdown now', 'cat ~/.ssh/id_rsa', 'cat ../../secret']) assert.ok(!ok(c), c);
});

test('addresses in the private network are refused', async () => {
    for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.1/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/', 'file:///etc/passwd', 'http://localhost:5000/']) {
        assert.equal((await sandbox.validateUrl(u)).allowed, false, u);
    }
    assert.ok((await sandbox.validateUrl('https://1.1.1.1/')).allowed);
});

test('Aadhaar and PAN numbers are masked, look-alikes are not', () => {
    assert.equal(security.maskSensitiveData('ID 2341 2341 2346, PAN ABCPE1234F'), 'ID XXXX XXXX 2346, PAN AB******4F');
    assert.equal(security.maskSensitiveData('order 2341 2341 2347'), 'order 2341 2341 2347');
    assert.deepEqual(security.redact({ password: 'x', a: { api_key: 'y' }, city: 'Puri' }), { password: '••••••', a: { api_key: '••••••' }, city: 'Puri' });
});

test('permissions follow the setting and the role', async () => {
    const tool = registry.getTool('run_command');
    const check = (user, command = 'npm test') => security.checkPermission(tool, { command }, user);
    assert.equal(await check({ role: 'admin' }), 'ask');
    assert.equal(await check({ role: 'admin' }, 'date'), 'allow');
    assert.equal(await check({ role: 'admin' }, 'date; rm x'), 'ask');
    assert.equal(await check({ role: 'admin', permissions: { shellAccess: 'allow_always' } }), 'allow');
    assert.equal(await check({ role: 'admin', permissions: { shellAccess: 'never' } }), 'deny');
    assert.equal(await check({ role: 'member', grants: [] }), 'deny');
    assert.equal(await check({ role: 'member', grants: ['shellAccess'] }), 'ask');
    const viewer = registry.getToolsForUser({ role: 'viewer', activePack: 'developer', grants: [] }).map(t => t.name);
    for (const n of ['file_write', 'file_delete', 'run_command', 'send_email', 'reminder_set', 'browser_act']) assert.ok(!viewer.includes(n), n);
    assert.ok(viewer.includes('knowledge_search'));
});

test('only this computer is the owner without a token', () => {
    const req = (headers, remoteAddress = '127.0.0.1') => ({ headers, socket: { remoteAddress } });
    assert.ok(access.isLocal(req({ host: 'localhost:5000' })));
    assert.ok(!access.isLocal(req({ host: 'evil.example' })), 'DNS rebinding');
    assert.ok(!access.isLocal(req({ host: 'localhost', 'x-forwarded-for': '1.2.3.4' })), 'proxy');
    assert.ok(!access.isLocal(req({ host: 'localhost' }, '192.168.1.5')));
    assert.ok(access.isCrossSite(req({ host: 'localhost:5000', origin: 'https://evil.example' })));
    assert.ok(!access.isCrossSite(req({ host: 'localhost:5000', origin: 'http://localhost:5000' })));
});

test('commands and answers in English and Hindi', async () => {
    assert.deepEqual(commands.parse('/pack student'), { name: 'pack', arg: 'student' });
    assert.equal(commands.parse('!wow'), null);
    for (const t of ['yes', 'haan', 'हाँ', 'ठीक है', '/approve']) assert.equal(commands.parseAnswer(t), 'yes', t);
    for (const t of ['always', 'हमेशा', '/approve always']) assert.equal(commands.parseAnswer(t), 'always', t);
    for (const t of ['no', 'nahi', 'नहीं', '/deny']) assert.equal(commands.parseAnswer(t), 'no', t);
    assert.equal(commands.parseAnswer('yes but use another folder'), null);
    assert.match((await commands.run({ language: 'hindi', permissions: {} }, { name: 'help', arg: '' })).response, /यह सूची/);
    assert.match((await commands.run({ language: 'english', permissions: {} }, { name: 'help', arg: '' })).response, /this list/);
});

test('every tool and permission has a name in both languages, and packs hold real tools', () => {
    for (const t of registry.getAllTools()) assert.equal(LABELS.tools[t.name]?.length, 2, t.name);
    for (const k of Object.keys(PERMISSIONS)) assert.equal(LABELS.permissions[k]?.length, 2, k);
    for (const p of Object.values(TOOL_PACKS)) for (const n of p.tools) assert.ok(registry.getTool(n), n);
});

test('calculate', () => {
    assert.equal(registry.calculate('2+3*4'), 14);
    assert.equal(registry.calculate('(1500*18)/100'), 270);
    assert.throws(() => registry.calculate('process.exit()'));
});

test('times without an offset are Indian time', () => {
    assert.equal(registry.parseWhen({ isoDate: '2027-01-05T18:00:00' }).toISOString(), '2027-01-05T12:30:00.000Z');
    assert.equal(registry.parseWhen({ isoDate: '2027-01-05T18:00:00Z' }).toISOString(), '2027-01-05T18:00:00.000Z');
    assert.equal(registry.parseWhen({ isoDate: 'soon' }), null);
});

test('GST due dates', () => {
    assert.equal(gst.nextDueDate('GSTR-3B', new Date('2026-12-24')).toISOString(), '2027-01-20T18:29:00.000Z');
    assert.equal(gst.nextDueDate('GSTR-9', new Date('2026-12-24')).toISOString().slice(0, 10), '2026-12-31');
});

test('a repeating job skips the runs it missed', () => {
    const next = nextRun({ intervalMinutes: 60, nextRunAt: new Date('2027-01-01T00:00Z') }, new Date('2027-01-01T05:30Z'));
    assert.equal(next.toISOString(), '2027-01-01T06:00:00.000Z');
    assert.equal(nextRun({ intervalMinutes: 0, nextRunAt: new Date() }, new Date()), null);
    assert.deepEqual(parseTasks('# x\n- one\n<!--\n- hidden\n-->\n- two'), ['one', 'two']);
});

test('memories are encrypted', () => {
    const secret = encrypt('नमस्ते');
    assert.ok(!secret.includes('नमस्ते'));
    assert.equal(decrypt(secret), 'नमस्ते');
});

test('long texts are split without losing anything', () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
    const parts = split(text, 500);
    assert.ok(parts.every(p => p.length <= 500));
    assert.equal(parts.join('\n'), text);
    assert.ok(chunk(text).length > 1);
    assert.equal(toTelegram('**a** <b> `x<y`'), '<b>a</b> &lt;b&gt; <code>x&lt;y</code>');
});
