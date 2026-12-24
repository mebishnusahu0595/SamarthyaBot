const { HOME, VERSION, WORKSPACE } = require('./config/env'); // first: it loads the settings
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { Server } = require('socket.io');
const { connectDB, closeDB } = require('./config/db');
const { activeProvider } = require('./config/providers');
const access = require('./services/access/accessService');
const browser = require('./services/browser/browserService');
const channels = require('./services/channels');
const chat = require('./services/chat/chatService');
const jobs = require('./services/chat/jobService');
const mcp = require('./services/mcp/mcpService');
const planner = require('./services/planner/plannerService');
const tools = require('./services/tools/toolRegistry');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 5000;
const STATE_FILE = path.join(HOME, 'server.json'); // lets the command line find the running server
const PUBLIC = path.join(__dirname, 'public');

const app = express();
const server = http.createServer(app);

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } })); // the dashboard may be used over plain http at home
app.use('/api', require('./api'));
app.use(express.static(PUBLIC));
app.use((req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

const io = new Server(server, { allowRequest: (req, done) => done(null, !access.isCrossSite(req)) });
io.use(async (socket, next) => {
    try {
        const user = await access.userForRequest(socket.request);
        if (!user) return next(new Error('Sign in first'));
        socket.join(String(user._id));
        next();
    } catch (e) { next(e); }
});
chat.emit = (userId, event, data) => { io.to(String(userId)).emit(event, data); if (event === 'signed_out') io.in(String(userId)).disconnectSockets(); };

/** Listens on PORT, or on the next free port when PORT was not chosen by the user. */
function listen(port = PORT) {
    return new Promise((resolve, reject) => {
        server.once('error', (e) => {
            if (e.code === 'EADDRINUSE' && !process.env.PORT && port < PORT + 10) return resolve(listen(port + 1)); // macOS uses 5000 for AirPlay
            reject(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use. Set another PORT.`) : e);
        });
        server.listen(port, HOST, () => { server.removeAllListeners('error'); resolve(port); });
    });
}

let closing = false;
async function shutdown() {
    if (closing) return process.exit(1);
    closing = true;
    console.log('Stopping...');
    setTimeout(() => process.exit(1), 15000).unref();
    fs.rmSync(STATE_FILE, { force: true });
    jobs.stop();
    channels.stopAll();
    planner.abortAll();
    mcp.stopAll();
    await Promise.all([browser.closeAll(), io.close()]).catch(() => { });
    await closeDB();
    process.exit(0);
}

async function main() {
    fs.mkdirSync(WORKSPACE, { recursive: true });
    await connectDB();
    await tools.ready;
    await access.owner();
    const port = await listen();
    fs.writeFileSync(STATE_FILE, JSON.stringify({ pid: process.pid, port }), { mode: 0o600 });

    const p = activeProvider();
    const url = `http://localhost:${port}`;
    console.log(`\nSamarthyaBot v${VERSION}\n   Dashboard:  ${url}\n   AI:         ${p.name} (${p.model})${p.envKey && !p.apiKey && p.id !== 'custom' ? '  no API key, run: samarthya onboard' : ''}\n   Workspace:  ${WORKSPACE}`);
    if (HOST !== '127.0.0.1') console.log(`   Open to the network on ${HOST}. Other devices sign in with ACCESS_TOKEN from ${path.join(HOME, '.env')}`);
    console.log('');
    jobs.start();
    await Promise.all([channels.startAll(), mcp.load(tools)]);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', e => console.error('Unhandled:', e));

main().catch(async (e) => {
    console.error(`${e.message}`);
    await closeDB();
    process.exit(1);
});
