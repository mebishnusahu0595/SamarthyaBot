/** Discord bot. Answers direct messages, and mentions on servers. */
const fsp = require('fs').promises;
const path = require('path');
const WebSocket = require('ws');
const { split } = require('./format');

const INTENTS = 1 | 512 | 4096 | 32768; // servers, server messages, direct messages, message content
const FATAL = { 4004: 'the bot token is not valid', 4013: 'invalid intents', 4014: 'turn on "Message Content Intent" for the bot at https://discord.com/developers/applications' };

const api = async (route, body, method = 'POST') => {
    const form = body instanceof FormData;
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(`https://discord.com/api/v10${route}`, {
            method, headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, ...(!form && body && { 'Content-Type': 'application/json' }) },
            body: form ? body : body && JSON.stringify(body), signal: AbortSignal.timeout(60000),
        });
        if (res.status === 429 && attempt < 3) { await new Promise(r => setTimeout(r, (Number(res.headers.get('retry-after')) || 1) * 1000)); continue; }
        const text = await res.text();
        const data = text ? JSON.parse(text) : null;
        if (!res.ok) throw new Error(data?.message || `Discord answered ${res.status}`);
        return data;
    }
};

const discord = {
    connected: false,
    configured: () => !!process.env.DISCORD_BOT_TOKEN,

    async start(onMessage) {
        this.onMessage = onMessage;
        this.stopped = false;
        const { url } = await api('/gateway/bot', undefined, 'GET');
        this.url = url;
        this.connect();
    },

    stop() { this.stopped = true; clearInterval(this.beat); this.ws?.close(1000); this.connected = false; },

    connect() {
        const ws = this.ws = new WebSocket(`${this.session?.url || this.url}/?v=10&encoding=json`);
        let acknowledged = true;
        const send = (op, d) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ op, d }));

        ws.on('message', (raw) => {
            const { op, d, s, t } = JSON.parse(raw);
            if (s) this.seq = s;
            if (op === 10) {
                clearInterval(this.beat);
                this.beat = setInterval(() => {
                    if (!acknowledged) return ws.terminate(); // the connection is dead
                    acknowledged = false;
                    send(1, this.seq ?? null);
                }, d.heartbeat_interval);
                if (this.session) send(6, { token: process.env.DISCORD_BOT_TOKEN, session_id: this.session.id, seq: this.seq });
                else send(2, { token: process.env.DISCORD_BOT_TOKEN, intents: INTENTS, properties: { os: process.platform, browser: 'samarthyabot', device: 'samarthyabot' } });
            } else if (op === 11) acknowledged = true;
            else if (op === 1) send(1, this.seq ?? null);
            else if (op === 7) ws.close(4000);
            else if (op === 9) { this.session = null; setTimeout(() => ws.close(4000), 2000); }
            else if (op === 0) {
                if (t === 'READY') {
                    this.session = { id: d.session_id, url: d.resume_gateway_url };
                    this.botId = d.user.id;
                    this.detail = d.user.username;
                    this.connected = true;
                    this.retry = 0;
                    console.log(`Discord: ${d.user.username}`);
                } else if (t === 'RESUMED') { this.connected = true; this.retry = 0; }
                else if (t === 'MESSAGE_CREATE') this.receive(d).catch(e => console.error('Discord:', e.message));
                else if (t === 'INTERACTION_CREATE') this.button(d).catch(e => console.error('Discord:', e.message));
            }
        });
        ws.on('error', e => console.error('Discord:', e.message));
        ws.on('close', (code) => {
            clearInterval(this.beat);
            this.connected = false;
            if (this.stopped) return;
            if (FATAL[code]) { this.detail = FATAL[code]; return console.error(`Discord: ${FATAL[code]}`); }
            if (code === 4007 || code === 4009) this.session = null;
            this.retry = Math.min((this.retry || 0) + 1, 6);
            setTimeout(() => !this.stopped && this.connect(), 1000 * 2 ** this.retry);
        });
    },

    async receive(m) {
        if (m.author.bot || (m.guild_id && !m.mentions?.some(u => u.id === this.botId))) return;
        const get = async (a) => Buffer.from(await (await fetch(a.url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
        const files = (m.attachments || []).filter(a => a.size <= 20 * 1024 * 1024);
        const kind = (type) => files.filter(a => a.content_type?.startsWith(type));
        const audio = kind('audio/')[0];
        await this.onMessage({
            externalId: m.author.id, chatId: m.channel_id, text: m.content.replace(/<@!?\d+>/g, ''),
            images: await Promise.all(kind('image/').map(async a => `data:${a.content_type};base64,${(await get(a)).toString('base64')}`)),
            audio: audio && { buffer: await get(audio), name: audio.filename, mime: audio.content_type },
            files: await Promise.all(files.filter(a => !/^(image|audio)\//.test(a.content_type || '')).map(async a => ({ name: a.filename, buffer: await get(a) }))),
        });
    },

    async button(i) {
        if (i.type !== 3) return;
        await api(`/interactions/${i.id}/${i.token}/callback`, { type: 7, data: { components: [] } });
        await this.onMessage({ externalId: (i.member?.user || i.user).id, chatId: i.channel_id, text: i.data.custom_id });
    },

    typing(chatId) { api(`/channels/${chatId}/typing`).catch(() => { }); },

    async send(chatId, text, { files = [], buttons } = {}) {
        const pieces = split(text, 1900);
        for (const [i, content] of pieces.entries()) {
            const last = i === pieces.length - 1;
            const payload = { content, allowed_mentions: { parse: [] }, ...(buttons && last && { components: [{ type: 1, components: buttons.map((b, n) => ({ type: 2, style: n === 0 ? 3 : 2, label: b.label, custom_id: b.id })) }] }) };
            if (!last || !files.length) { await api(`/channels/${chatId}/messages`, payload); continue; }
            const form = new FormData();
            form.append('payload_json', JSON.stringify(payload));
            for (const [n, f] of files.slice(0, 10).entries()) form.append(`files[${n}]`, new Blob([await fsp.readFile(f)]), path.basename(f));
            await api(`/channels/${chatId}/messages`, form);
        }
    },
};

module.exports = discord;
