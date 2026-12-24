/**
 * WhatsApp Business Cloud API (Meta). Meta delivers messages to a public HTTPS
 * address: https://YOUR-HOST/api/whatsapp/webhook
 *
 * WHATSAPP_API_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET and
 * WHATSAPP_VERIFY_TOKEN (any text you choose) are all needed.
 */
const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');
const security = require('../security/securityService');
const { split, toWhatsApp } = require('./format');

const base = () => `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v27.0'}`;
const headers = () => ({ Authorization: `Bearer ${process.env.WHATSAPP_API_TOKEN}` });

async function api(route, body) {
    const form = body instanceof FormData;
    const res = await fetch(`${base()}/${route}`, {
        method: body ? 'POST' : 'GET', headers: { ...headers(), ...(body && !form && { 'Content-Type': 'application/json' }) },
        body: form ? body : body && JSON.stringify(body), signal: AbortSignal.timeout(60000),
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error?.message || `WhatsApp answered ${res.status}`), { code: data.error?.code });
    return data;
}

const message = (body) => api(`${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, { messaging_product: 'whatsapp', ...body });

async function download(id) {
    const { url } = await api(id);
    const res = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`WhatsApp file download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
}

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', pdf: 'application/pdf', txt: 'text/plain', md: 'text/plain', csv: 'text/csv', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

const whatsapp = {
    connected: false,
    seen: new Set(),
    lastMessage: new Map(), // phone -> id, needed to show "typing…"
    configured: () => ['API_TOKEN', 'PHONE_NUMBER_ID', 'APP_SECRET', 'VERIFY_TOKEN'].every(k => process.env[`WHATSAPP_${k}`]),

    async start(onMessage) {
        this.onMessage = onMessage;
        const phone = await api(`${process.env.WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name`);
        this.detail = `${phone.verified_name} ${phone.display_phone_number}`;
        this.connected = true;
        console.log(`WhatsApp: ${this.detail}`);
    },

    stop() { this.connected = false; this.onMessage = null; },

    // ── Webhook ──

    /** Meta calls this once, when you save the webhook address. */
    verify(req, res) {
        const q = req.query;
        const ok = process.env.WHATSAPP_VERIFY_TOKEN && q['hub.mode'] === 'subscribe' && security.timingSafeEqual(q['hub.verify_token'], process.env.WHATSAPP_VERIFY_TOKEN);
        return ok ? res.type('text/plain').send(String(q['hub.challenge'])) : res.sendStatus(403);
    },

    /** Only Meta knows the app secret, so only Meta can sign a request correctly. */
    isSigned(rawBody, signature) {
        const secret = process.env.WHATSAPP_APP_SECRET;
        if (!secret || !signature || !rawBody) return false;
        return security.timingSafeEqual(signature, `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`);
    },

    webhook(req, res) {
        if (!whatsapp.isSigned(req.rawBody, req.get('x-hub-signature-256'))) return res.sendStatus(401);
        res.sendStatus(200); // Meta sends it again if the answer is slow
        if (!whatsapp.onMessage) return;
        const changes = (req.body.entry || []).flatMap(e => e.changes || []).filter(c => c.value?.metadata?.phone_number_id === process.env.WHATSAPP_PHONE_NUMBER_ID);
        for (const m of changes.flatMap(c => c.value.messages || [])) whatsapp.receive(m).catch(e => console.error('WhatsApp:', e.message));
    },

    async receive(m) {
        if (this.seen.has(m.id)) return;
        this.seen.add(m.id);
        if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value);
        this.lastMessage.set(m.from, m.id);
        const reply = m.interactive?.button_reply || m.interactive?.list_reply;
        const doc = m.document;
        await this.onMessage({
            externalId: m.from, chatId: m.from,
            text: m.text?.body || reply?.id || m.button?.text || m.image?.caption || doc?.caption,
            images: m.image && [`data:${m.image.mime_type};base64,${(await download(m.image.id)).toString('base64')}`],
            audio: m.audio && { buffer: await download(m.audio.id), name: 'voice.ogg', mime: m.audio.mime_type },
            files: doc && [{ name: doc.filename || 'file', buffer: await download(doc.id) }],
        });
    },

    typing(to) {
        const id = this.lastMessage.get(to);
        if (id) message({ status: 'read', message_id: id, typing_indicator: { type: 'text' } }).catch(() => { });
    },

    async send(to, text, { files = [], buttons, proactive } = {}) {
        try {
            for (const piece of split(text, 3900)) await message({ to, type: 'text', text: { body: toWhatsApp(piece), preview_url: false } });
        } catch (e) {
            // 24 hours after the user's last message WhatsApp accepts only approved templates.
            if (e.code !== 131047 || !proactive || !process.env.WHATSAPP_NOTIFY_TEMPLATE) throw e;
            const [name, code = 'en'] = process.env.WHATSAPP_NOTIFY_TEMPLATE.split(':');
            return message({ to, type: 'template', template: { name, language: { code }, components: [{ type: 'body', parameters: [{ type: 'text', text: text.replace(/\s+/g, ' ').slice(0, 900) }] }] } });
        }
        for (const file of files) {
            const type = TYPES[path.extname(file).slice(1).toLowerCase()] || 'text/plain';
            const form = new FormData();
            form.append('messaging_product', 'whatsapp');
            form.append('type', type);
            form.append('file', new Blob([await fsp.readFile(file)], { type }), path.basename(file));
            const { id } = await api(`${process.env.WHATSAPP_PHONE_NUMBER_ID}/media`, form);
            await message(type.startsWith('image/') ? { to, type: 'image', image: { id } } : { to, type: 'document', document: { id, filename: path.basename(file) } });
        }
        if (buttons) await message({ to, type: 'interactive', interactive: { type: 'button', body: { text: buttons[0].label === 'Yes' ? 'Allow this?' : 'क्या इसकी अनुमति है?' }, action: { buttons: buttons.map(b => ({ type: 'reply', reply: { id: b.id, title: b.label } })) } } });
    },
};

module.exports = whatsapp;
