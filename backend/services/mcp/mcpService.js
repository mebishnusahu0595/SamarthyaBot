/**
 * MCP (Model Context Protocol) client: adds the tools of any MCP server.
 *
 * Servers are listed in ~/.samarthya/mcp.json, in the usual format:
 *   { "mcpServers": { "github": { "command": "npx", "args": ["-y", "..."], "env": {}, "trusted": false } } }
 *
 * ponytail: stdio servers only; add the HTTP transport when someone needs a remote one.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { HOME, VERSION } = require('../../config/env');
const { cleanEnv } = require('../system/shell');

const CONFIG = path.join(HOME, 'mcp.json');

class McpServer {
    constructor(name, config) { Object.assign(this, { name, config, pending: new Map(), nextId: 1, proc: null }); }

    /** Starts the server if needed; concurrent callers wait for the same start. */
    start() { return this.ready ||= this.connect().catch(e => { this.stop(); throw e; }); }

    async connect() {
        const { command, args = [], env = {} } = this.config;
        const proc = this.proc = spawn(command, args, { env: { ...cleanEnv(), ...env }, stdio: ['pipe', 'pipe', 'ignore'], shell: process.platform === 'win32', windowsHide: true });
        const gone = (why) => {
            if (this.proc !== proc) return;
            for (const { reject } of this.pending.values()) reject(new Error(`MCP server "${this.name}" ${why}`));
            this.pending.clear();
            this.proc = this.ready = null; // the next call starts it again
        };
        proc.on('error', e => gone(`could not start: ${e.message}`));
        proc.on('exit', code => gone(`stopped (exit code ${code})`));
        proc.stdin.on('error', () => { });
        proc.stdout.setEncoding('utf8'); // keeps multi-byte characters whole across chunks
        let buffer = '';
        proc.stdout.on('data', chunk => {
            buffer += chunk;
            for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
                let msg;
                try { msg = JSON.parse(buffer.slice(0, i)); } catch { continue; } // stray log line
                this.receive(msg);
            }
        });
        await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'samarthya-bot', version: VERSION } }, 60000);
        this.send({ method: 'notifications/initialized' });
    }

    send(msg) { this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); }

    receive(msg) {
        if (msg.method) { // a request from the server; we only support ping
            if (msg.id !== undefined) this.send(msg.method === 'ping' ? { id: msg.id, result: {} } : { id: msg.id, error: { code: -32601, message: 'Not supported' } });
            return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    }

    request(method, params, timeout = 120000) {
        return new Promise((resolve, reject) => {
            const id = this.nextId++;
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP server "${this.name}" did not answer in ${timeout / 1000}s`)); }, timeout);
            const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
            this.pending.set(id, { resolve: done(resolve), reject: done(reject) });
            this.send({ id, method, params });
        });
    }

    async listTools() {
        await this.start();
        const tools = [];
        let cursor;
        do {
            const page = await this.request('tools/list', cursor ? { cursor } : {}, 60000);
            tools.push(...page.tools);
            cursor = page.nextCursor;
        } while (cursor);
        return tools;
    }

    async callTool(name, args) {
        await this.start();
        const { content = [], structuredContent, isError } = await this.request('tools/call', { name, arguments: args });
        const text = content.map(c => c.type === 'text' ? c.text : c.type === 'resource' ? c.resource?.text || c.resource?.uri : `[${c.type}]`).join('\n');
        return { success: !isError, result: text || JSON.stringify(structuredContent ?? '') };
    }

    stop() { const p = this.proc; this.proc = this.ready = null; p?.kill(); }
}

class McpService {
    constructor() { this.servers = new Map(); this.status = {}; }

    /** Connects to every configured server and registers its tools. A broken server never blocks the others. */
    async load(registry) {
        let config;
        try { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')).mcpServers || {}; } catch (e) {
            if (e.code !== 'ENOENT') console.error(`${CONFIG}: ${e.message}`);
            return;
        }
        await Promise.all(Object.entries(config).filter(([, c]) => !c.disabled).map(async ([name, cfg]) => {
            const server = new McpServer(name, cfg);
            this.servers.set(name, server);
            try {
                const tools = await server.listTools();
                for (const t of tools) {
                    const id = `${name}__${t.name}`.replace(/[^\w-]/g, '_').slice(0, 64);
                    registry.registerTool(id, {
                        name: id, description: (t.description || t.name).slice(0, 1000), parameters: t.inputSchema || { type: 'object', properties: {} },
                        riskLevel: 'medium', category: 'tool', permission: cfg.trusted ? undefined : 'mcpAccess', source: 'mcp',
                        execute: (args) => server.callTool(t.name, args),
                    });
                }
                this.status[name] = `${tools.length} tools`;
                console.log(`MCP "${name}": ${tools.length} tools`);
            } catch (e) {
                this.status[name] = `error: ${e.message}`;
                console.error(`MCP "${name}": ${e.message}`);
            }
        }));
    }

    stopAll() { for (const s of this.servers.values()) s.stop(); }
}

module.exports = Object.assign(new McpService(), { McpServer });
