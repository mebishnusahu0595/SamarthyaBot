/** The HTTP API used by the dashboard and the command line. */
const express = require('express');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const User = require('./models/User');
const Conversation = require('./models/Conversation');
const AuditLog = require('./models/AuditLog');
const BackgroundJob = require('./models/BackgroundJob');
const { PERMISSIONS, ROLES, TOOL_PACKS } = require('./config/constants');
const { activeProvider, embeddingProvider } = require('./config/providers');
const { VERSION } = require('./config/env');
const access = require('./services/access/accessService');
const chat = require('./services/chat/chatService');
const jobs = require('./services/chat/jobService');
const auditService = require('./services/chat/auditService');
const channels = require('./services/channels');
const knowledge = require('./services/knowledge/knowledgeService');
const planner = require('./services/planner/plannerService');
const tools = require('./services/tools/toolRegistry');
const sandbox = require('./services/security/sandboxService');
const voice = require('./services/voice/voiceService');
const mcp = require('./services/mcp/mcpService');

const router = express.Router();
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (v) => (typeof v === 'string' ? v.trim() : '');

// ─────────── Open to everyone ───────────

router.get('/health', (req, res) => res.json({ status: 'ok', name: 'SamarthyaBot', version: VERSION }));

const rawJson = express.json({ limit: '5mb', verify: (req, _, buf) => { req.rawBody = buf; } });
router.get('/whatsapp/webhook', channels.channels.whatsapp.verify);
router.post('/whatsapp/webhook', rawJson, channels.channels.whatsapp.webhook);

// ─────────── Everything below needs an account ───────────

router.use((req, res, next) => next(req.method !== 'GET' && access.isCrossSite(req) ? bad('Requests from other websites are not allowed.', 403) : undefined));
router.use(express.json({ limit: '30mb' }));

router.post('/auth/login', async (req, res) => {
    const token = text(req.body?.token);
    if (!await access.userByToken(token)) throw bad('This access token is not valid.', 401);
    const secure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.cookie(access.COOKIE, token, { httpOnly: true, sameSite: 'strict', secure, maxAge: 90 * 86400000 });
    res.json({ success: true });
});

router.use(async (req, res, next) => {
    req.user = await access.userForRequest(req);
    next(req.user ? undefined : bad('Sign in with your access token.', 401));
});
const adminOnly = (req, res, next) => next(req.user.role === 'admin' ? undefined : bad('Only an admin can do this.', 403));
const noViewers = (req, res, next) => next(ROLES[req.user.role]?.readOnly ? bad('Your account is read-only.', 403) : undefined);

// ── Account ──

const profile = (user) => ({
    id: user._id, name: user.name, role: user.role, language: user.language, city: user.city, timezone: user.timezone, activePack: user.activePack, links: user.links,
    permissions: Object.entries(PERMISSIONS).map(([key, p]) => ({
        key, label: p.label, value: user.permissions?.[key] || p.default, available: ROLES[user.role].allows.includes(key) || user.grants.includes(key),
    })),
});

router.post('/auth/logout', (req, res) => { res.clearCookie(access.COOKIE); res.json({ success: true }); });
router.get('/auth/profile', (req, res) => res.json({ success: true, user: profile(req.user), version: VERSION }));
router.put('/auth/profile', async (req, res) => {
    for (const k of ['name', 'language', 'city', 'timezone', 'activePack']) if (typeof req.body[k] === 'string') req.user[k] = req.body[k];
    for (const [k, v] of Object.entries(req.body.permissions || {})) if (Object.hasOwn(PERMISSIONS, k)) req.user.permissions[k] = v;
    await req.user.save();
    res.json({ success: true, user: profile(req.user) });
});

// ── Chat ──

router.post('/chat/message', async (req, res) => {
    const message = text(req.body.message);
    const images = [].concat(req.body.images || []).slice(0, 4);
    if (!message && !images.length) throw bad('Write a message.');
    if (images.some(i => !/^data:image\/(png|jpeg|webp|gif);base64,[\w+/=]+$/.test(i))) throw bad('Only PNG, JPEG, WebP and GIF pictures are supported.');
    const r = await chat.handle(req.user, { text: message || 'What is in this picture?', images, conversationId: req.body.conversationId ? String(req.body.conversationId) : undefined });
    const { response, toolCalls = [], attachments = [], sensitiveDataWarnings = [], tokensUsed = 0, model = '', approval = null, error = false } = r;
    res.json({ success: true, conversationId: r.conversationId, command: r.command || null, message: { role: 'assistant', content: response, toolCalls, attachments, sensitiveDataWarnings, tokensUsed, model, approval, error } });
});
router.post('/chat/stop', (req, res) => res.json({ success: true, stopped: planner.abort(req.user._id) }));
router.get('/chat/conversations', async (req, res) => {
    const conversations = await Conversation.find({ userId: req.user._id, isActive: true }).select('title isPinned source createdAt updatedAt').sort({ isPinned: -1, updatedAt: -1 }).limit(100);
    res.json({ success: true, conversations });
});
const ownConversation = async (req) => {
    const c = await Conversation.findOne({ _id: req.params.id, userId: req.user._id, isActive: true });
    if (!c) throw bad('Conversation not found', 404);
    return c;
};
router.get('/chat/conversations/:id', async (req, res) => {
    const conversation = await ownConversation(req);
    const pending = planner.pendingFor(conversation._id);
    res.json({ success: true, conversation, approval: pending ? pending.waiting.map(({ tool, detail, permission, key }) => ({ tool, detail, permission, canAlways: !!key })) : null });
});
router.delete('/chat/conversations/:id', async (req, res) => {
    const c = await ownConversation(req);
    planner.dropPending(c._id);
    await c.updateOne({ isActive: false });
    res.json({ success: true });
});
router.patch('/chat/conversations/:id/pin', async (req, res) => {
    const c = await ownConversation(req);
    await c.updateOne({ isPinned: !c.isPinned });
    res.json({ success: true, isPinned: !c.isPinned });
});

// ── Audit log: admins see everyone's, others their own ──

const auditScope = (req) => req.user.role === 'admin' ? {} : { userId: req.user._id };
router.get('/audit/logs', async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
    const query = auditScope(req);
    for (const k of ['category', 'status']) if (text(req.query[k])) query[k] = text(req.query[k]);
    const [logs, total] = await Promise.all([AuditLog.find(query).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('userId', 'name'), AuditLog.countDocuments(query)]);
    res.json({ success: true, logs, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
});
router.get('/audit/stats', async (req, res) => {
    const scope = auditScope(req);
    const count = (field) => AuditLog.aggregate([{ $match: scope }, { $group: { _id: field, count: { $sum: 1 } } }]).then(rows => Object.fromEntries(rows.map(r => [r._id, r.count])));
    const [totalActions, byCategory, byStatus, recentHighRisks] = await Promise.all([
        AuditLog.countDocuments(scope), count('$category'), count('$status'),
        AuditLog.find({ ...scope, 'details.riskLevel': { $in: ['high', 'critical'] } }).sort({ createdAt: -1 }).limit(10),
    ]);
    res.json({ success: true, stats: { totalActions, byCategory, byStatus, recentHighRisks } });
});
router.post('/audit/rollback/:id', noViewers, async (req, res) => {
    const log = await auditService.findUndoable({ _id: req.params.id, ...auditScope(req) });
    if (!log) throw bad('This action cannot be undone.', 404);
    res.json({ success: true, message: await auditService.undo(req.user, log) });
});

// ── Tools ──

const toolInfo = ({ name, description, riskLevel, category, source, permission }) => ({ name, description, riskLevel, category, source: source || 'built-in', permission: typeof permission === 'string' ? permission : null });
router.get('/tools', (req, res) => res.json({ success: true, tools: tools.getAllTools().map(toolInfo) }));
router.get('/tools/packs', (req, res) => res.json({ success: true, packs: Object.entries(TOOL_PACKS).map(([id, p]) => ({ id, ...p, toolCount: p.tools.length })) }));
router.get('/tools/packs/:id', (req, res) => {
    if (!Object.hasOwn(TOOL_PACKS, req.params.id)) throw bad('Unknown pack', 404);
    res.json({ success: true, pack: TOOL_PACKS[req.params.id], tools: TOOL_PACKS[req.params.id].tools.map(n => toolInfo(tools.getTool(n))) });
});

// ── Files: the user's folder, plus shared/ ──

const filePath = (req, p, write) => tools.resolvePath(text(p) || '.', req.user, { write });
const join = (parent, name) => (text(parent) ? `${text(parent)}/${name}` : name);

router.get('/files/list', async (req, res) => {
    const sub = text(req.query.path);
    if (!sub) {
        await fsp.mkdir(path.join(tools.userDir(req.user), 'knowledge'), { recursive: true });
        await fsp.mkdir(path.join(sandbox.workspace, 'shared'), { recursive: true });
    }
    const dir = filePath(req, sub);
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const items = (await Promise.all(entries.map(async e => {
        const s = await fsp.stat(path.join(dir, e.name)).catch(() => null);
        const folder = e.isDirectory();
        return s && { name: e.name, type: folder ? 'folder' : 'file', size: folder ? null : s.size, modified: s.mtime, extension: folder ? null : path.extname(e.name).slice(1).toLowerCase(), path: join(sub, e.name) };
    }))).filter(Boolean);
    if (!sub) items.push({ name: 'shared', type: 'folder', size: null, path: 'shared', shared: true });
    items.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1);
    res.json({ success: true, currentPath: sub || '/', items, totalItems: items.length });
});
router.get('/files/read', async (req, res) => {
    const full = filePath(req, req.query.path);
    const s = await fsp.stat(full);
    if (s.isDirectory()) throw bad('This is a folder.');
    const r = await tools.executeTool('file_read', { path: text(req.query.path), limit: 5000 }, req.user);
    if (!r.success) throw bad(r.result);
    res.json({ success: true, name: path.basename(full), content: r.result.slice(r.result.indexOf('\n') + 1), size: s.size, extension: path.extname(full).slice(1).toLowerCase(), modified: s.mtime });
});
router.get('/files/download', async (req, res, next) => {
    const full = filePath(req, req.query.path);
    // Only pictures open in the page. Anything else could run as a web page with your access.
    const inline = req.query.inline && /\.(png|jpe?g|gif|webp)$/i.test(full);
    const done = (e) => e && !res.headersSent && next(bad('File not found', 404));
    inline ? res.sendFile(full, { dotfiles: 'allow' }, done) : res.download(full, path.basename(full), { dotfiles: 'allow' }, done);
});
router.get('/files/stats', async (req, res) => {
    const stats = { totalSize: 0, fileCount: 0, folderCount: 0 };
    const walk = async (dir) => {
        for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
            if (e.isDirectory()) { stats.folderCount++; await walk(path.join(dir, e.name)); }
            else if (e.isFile()) { stats.fileCount++; stats.totalSize += (await fsp.stat(path.join(dir, e.name))).size; }
        }
    };
    await walk(tools.userDir(req.user));
    const kb = stats.totalSize / 1024;
    res.json({ success: true, stats: { ...stats, totalSizeFormatted: kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(1)} MB` } });
});
const cleanName = (name) => {
    const n = text(name).replace(/[/\\<>:|?*"\x00-\x1f]/g, '_');
    if (!n || /^\.+$/.test(n)) throw bad('This name is not valid.');
    return n;
};
router.post('/files/mkdir', noViewers, async (req, res) => {
    const p = join(req.body.parentPath, cleanName(req.body.name));
    await fsp.mkdir(filePath(req, p, true), { recursive: true });
    res.json({ success: true, path: p });
});
router.post('/files/upload', noViewers, async (req, res) => {
    const { filename, content, parentPath } = req.body;
    if (typeof content !== 'string') throw bad('The file is empty.');
    const p = join(parentPath, cleanName(filename));
    await tools.saveFile(req.user, p, /^data:[^,]*;base64,/.test(content) ? Buffer.from(content.slice(content.indexOf(',') + 1), 'base64') : content);
    res.json({ success: true, path: p });
});
router.delete('/files/delete', noViewers, async (req, res) => {
    const full = filePath(req, req.query.path, true);
    if ([tools.userDir(req.user), path.join(sandbox.workspace, 'shared'), sandbox.workspace].some(root => path.relative(full, root) === '')) throw bad('This folder cannot be deleted.');
    await fsp.rm(full, { recursive: true });
    res.json({ success: true });
});
router.get('/knowledge', async (req, res) => {
    await Promise.all(knowledge.sources(req.user).map(s => knowledge.sync(s)));
    const e = embeddingProvider();
    res.json({ success: true, ...(await knowledge.status(req.user)), engine: e ? `${e.name} (${e.model})` : null });
});

// ── Status and jobs ──

router.get('/platform/status', async (req, res) => {
    const p = activeProvider();
    const all = tools.getAllTools();
    res.json({
        success: true,
        status: {
            version: VERSION, uptime: process.uptime(), osName: `${os.type()} ${os.release()}`, ramUsage: Math.round((1 - os.freemem() / os.totalmem()) * 100),
            provider: p.name, model: p.model, aiReady: !p.envKey || !!p.apiKey || p.id === 'custom',
            totalTools: all.length, loadedPlugins: all.filter(t => t.source === 'plugin').length,
            activeBackgroundJobs: await BackgroundJob.countDocuments({ isActive: true, userId: req.user._id }),
            voice: voice.isAvailable(), email: !!(process.env.SMTP_EMAIL && process.env.SMTP_PASSWORD),
            sandbox: sandbox.enabled, heartbeat: jobs.getStatus(), mcp: mcp.status, channels: channels.status(),
        },
    });
});
router.get('/platform/jobs', async (req, res) => res.json({ success: true, jobs: await BackgroundJob.find({ userId: req.user._id, isActive: true }).sort({ nextRunAt: 1 }).limit(100) }));
router.delete('/platform/jobs/:id', noViewers, async (req, res) => {
    const job = await BackgroundJob.findOneAndUpdate({ _id: req.params.id, userId: req.user._id }, { isActive: false });
    if (!job) throw bad('Job not found', 404);
    res.json({ success: true });
});
router.post('/platform/emergency-stop', adminOnly, async (req, res) => {
    const stopped = planner.abortAll();
    const { modifiedCount } = await BackgroundJob.updateMany({ isActive: true }, { isActive: false });
    console.warn(`Emergency stop: ${stopped} running task(s) stopped, ${modifiedCount} job(s) cancelled`);
    res.json({ success: true, message: `Stopped ${stopped} running task(s) and cancelled ${modifiedCount} job(s).` });
});
router.post('/platform/shutdown', adminOnly, (req, res) => { res.json({ success: true }); setTimeout(() => process.emit('SIGTERM'), 100); });

// ── Connected apps ──

router.get('/channels', (req, res) => res.json({ success: true, channels: channels.status().map(c => ({ ...c, links: req.user.links.filter(l => l.channel === c.id).map(l => l.externalId) })) }));
router.post('/channels/link-code', (req, res) => res.json({ success: true, ...access.createLinkCode(req.user) }));
router.delete('/channels/:channel', async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $pull: { links: { channel: String(req.params.channel) } } });
    res.json({ success: true });
});

// ── Users ──

const publicUser = (u) => ({ id: u._id, name: u.name, role: u.role, grants: u.grants, isActive: u.isActive, isOwner: u.email === access.OWNER_EMAIL, links: u.links.map(l => l.channel), createdAt: u.createdAt });
const roleOf = (v) => { if (!Object.hasOwn(ROLES, v)) throw bad(`The role must be one of: ${Object.keys(ROLES).join(', ')}`); return v; };
const editable = async (req) => {
    const u = await User.findById(req.params.id);
    if (!u) throw bad('User not found', 404);
    if (u.email === access.OWNER_EMAIL) throw bad('The owner account cannot be changed here.');
    return u;
};
router.use('/users', adminOnly);
router.get('/users', async (req, res) => res.json({ success: true, users: (await User.find({ $or: [{ email: access.OWNER_EMAIL }, { email: /^user-/ }] }).sort({ createdAt: 1 })).map(publicUser), permissions: Object.entries(PERMISSIONS).map(([key, p]) => ({ key, label: p.label })), roles: ROLES }));
router.post('/users', async (req, res) => {
    if (!text(req.body.name)) throw bad('A name is needed.');
    const { user, token } = await access.createUser({ name: text(req.body.name), role: roleOf(req.body.role || 'member') });
    res.status(201).json({ success: true, user: publicUser(user), token });
});
router.patch('/users/:id', async (req, res) => {
    const u = await editable(req);
    if (req.body.role !== undefined) u.role = roleOf(req.body.role);
    if (Array.isArray(req.body.grants)) u.grants = req.body.grants.filter(g => Object.hasOwn(PERMISSIONS, g));
    if (typeof req.body.isActive === 'boolean') u.isActive = req.body.isActive;
    await u.save();
    if (!u.isActive || req.body.role !== undefined || req.body.grants) { planner.abort(u._id); chat.emit(u._id, 'signed_out', {}); }
    res.json({ success: true, user: publicUser(u) });
});
router.post('/users/:id/token', async (req, res) => res.json({ success: true, token: await access.newToken(await editable(req)) }));

// ─────────── Errors ───────────

router.use((req, res) => res.status(404).json({ success: false, message: 'Not found' }));
router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || (/^(CastError|ValidationError)$/.test(err.name) ? 400 : err.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(err);
    res.status(status).json({ success: false, message: err.code === 'ENOENT' ? 'File not found' : status === 500 ? 'Something went wrong. See the server log.' : err.message });
});

module.exports = router;
