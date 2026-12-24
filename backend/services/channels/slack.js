/**
 * Slack app in Socket Mode, so no public address is needed. Answers direct
 * messages, and mentions in channels.
 *
 * SLACK_BOT_TOKEN (xoxb-) needs: app_mentions:read, chat:write, files:read,
 * files:write, im:history. SLACK_APP_TOKEN (xapp-) needs: connections:write.
 */
const fsp = require('fs').promises;
const path = require('path');
const WebSocket = require('ws');
const { split, toSlack } = require('./format');

async function api(method, body = {}, token = process.env.SLACK_BOT_TOKEN) {
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(`https://slack.com/api/${method}`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000),
            body: new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)])),
        });
        if (res.status === 429 && attempt < 3) { await new Promise(r => setTimeout(r, (Number(res.headers.get('retry-after')) || 1) * 1000)); continue; }
        const data = await res.json();
        if (!data.ok) throw new Error(`Slack ${method}: ${data.error}${data.needed ? ` (${data.needed})` : ''}`);
        return data;
    }
}

const slack = {
    connected: false,
    seen: new Set(),
    configured: () => !!(process.env.SLACK_BOT_TOKEN && process.env.SLACK_APP_TOKEN),

    async start(onMessage) {
        this.onMessage = onMessage;
        this.stopped = false;
        const me = await api('auth.test');
        this.botId = me.user_id;
        this.detail = `${me.user} in ${me.team}`;
        await this.connect();
        console.log(`Slack: ${this.detail}`);
    },

    stop() { this.stopped = true; this.ws?.close(); this.connected = false; },

    async connect() {
        const { url } = await api('apps.connections.open', {}, process.env.SLACK_APP_TOKEN);
        const ws = this.ws = new WebSocket(url);
        let alive = Date.now();
        const watchdog = setInterval(() => { if (Date.now() - alive > 90000) ws.terminate(); }, 30000); // Slack pings every few seconds
        ws.on('ping', () => { alive = Date.now(); });
        ws.on('message', (raw) => {
            alive = Date.now();
            const m = JSON.parse(raw);
            if (m.envelope_id) ws.send(JSON.stringify({ envelope_id: m.envelope_id })); // Slack repeats what isn't confirmed in 3 s
            if (m.type === 'hello') { this.connected = true; this.retry = 0; }
            else if (m.type === 'disconnect') ws.close();
            else if (m.type === 'events_api') this.receive(m.payload).catch(e => console.error('Slack:', e.message));
            else if (m.type === 'interactive') this.button(m.payload).catch(e => console.error('Slack:', e.message));
        });
        ws.on('error', e => console.error('Slack:', e.message));
        ws.on('close', () => { clearInterval(watchdog); if (ws === this.ws) { this.connected = false; this.reconnect(); } });
    },

    reconnect() {
        if (this.stopped) return;
        this.retry = Math.min((this.retry || 0) + 1, 6);
        setTimeout(() => !this.stopped && this.connect().catch(e => { console.error(e.message); this.reconnect(); }), 500 * 2 ** this.retry);
    },

    async receive({ event: e, event_id: id }) {
        const direct = e.type === 'message' && e.channel_type === 'im';
        if ((!direct && e.type !== 'app_mention') || e.bot_id || e.user === this.botId || (e.subtype && e.subtype !== 'file_share')) return;
        if (this.seen.has(id)) return;
        this.seen.add(id);
        if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value);

        const parts = { images: [], files: [], audio: undefined };
        for (const f of e.files || []) {
            if (!f.url_private_download || f.size > 20 * 1024 * 1024) continue;
            const res = await fetch(f.url_private_download, { headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` }, signal: AbortSignal.timeout(60000) });
            if (!res.ok || /text\/html/.test(res.headers.get('content-type')) && f.mimetype !== 'text/html') throw new Error('could not download the file; does the app have the files:read scope?');
            const buffer = Buffer.from(await res.arrayBuffer());
            if (f.mimetype?.startsWith('image/')) parts.images.push(`data:${f.mimetype};base64,${buffer.toString('base64')}`);
            else if (/^(audio|video)\//.test(f.mimetype) && f.subtype === 'slack_audio') parts.audio = { buffer, name: f.name, mime: f.mimetype };
            else parts.files.push({ name: f.name, buffer });
        }
        const text = (e.text || '').replace(/<@\w+>/g, '').replace(/<(https?:[^|>]+)(\|[^>]*)?>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        // In a channel, answer in a thread. The thread is part of the chat id.
        await this.onMessage({ externalId: e.user, chatId: direct ? e.channel : `${e.channel}:${e.thread_ts || e.ts}`, text, ...parts });
    },

    async button(p) {
        const action = p.type === 'block_actions' && p.actions?.[0];
        if (!action) return;
        const thread = p.message?.thread_ts;
        await api('chat.update', { channel: p.channel.id, ts: p.message.ts, text: p.message.text, blocks: p.message.blocks.filter(b => b.type !== 'actions') }).catch(() => { });
        await this.onMessage({ externalId: p.user.id, chatId: thread ? `${p.channel.id}:${thread}` : p.channel.id, text: action.value });
    },

    async send(chatId, text, { files = [], buttons } = {}) {
        const [channel, thread_ts] = String(chatId).split(':');
        const pieces = split(text, 2800);
        for (const [i, piece] of pieces.entries()) {
            const body = toSlack(piece);
            const blocks = buttons && i === pieces.length - 1 ? [
                { type: 'section', text: { type: 'mrkdwn', text: body.slice(0, 3000) } },
                { type: 'actions', elements: buttons.map((b, n) => ({ type: 'button', action_id: `answer_${b.id}`, value: b.id, text: { type: 'plain_text', text: b.label }, ...(n === 0 && { style: 'primary' }) })) },
            ] : undefined;
            await api('chat.postMessage', { channel, thread_ts, text: body, blocks, unfurl_links: false });
        }
        for (const file of files) {
            const data = await fsp.readFile(file);
            const { upload_url, file_id } = await api('files.getUploadURLExternal', { filename: path.basename(file), length: data.length });
            const up = await fetch(upload_url, { method: 'POST', body: data, signal: AbortSignal.timeout(120000) });
            if (!up.ok) throw new Error(`Slack upload failed (${up.status})`);
            await api('files.completeUploadExternal', { files: [{ id: file_id, title: path.basename(file) }], channel_id: channel, thread_ts });
        }
    },
};

module.exports = slack;
