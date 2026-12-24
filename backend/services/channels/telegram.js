/** Telegram bot. Uses long polling, so it works behind any router without a public address. */
const fsp = require('fs').promises;
const path = require('path');
const { split, toTelegram } = require('./format');

const api = async (method, body, { timeout = 30000, signal } = {}) => {
    const form = body instanceof FormData;
    const limit = AbortSignal.timeout(timeout);
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: 'POST', headers: form ? undefined : { 'Content-Type': 'application/json' }, body: form ? body : JSON.stringify(body || {}),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const data = await res.json();
    if (!data.ok) throw Object.assign(new Error(data.description), { code: data.error_code, retryAfter: data.parameters?.retry_after });
    return data.result;
};

const download = async (fileId) => {
    const f = await api('getFile', { file_id: fileId });
    const res = await fetch(`https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${f.file_path}`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`Telegram file download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
};

const telegram = {
    connected: false,
    configured: () => !!process.env.TELEGRAM_BOT_TOKEN,

    async start(onMessage) {
        const me = await api('getMe');
        await api('deleteWebhook'); // versions before 3.0 used one, and it blocks polling
        await api('setMyCommands', { commands: [['help', 'All commands'], ['new', 'New conversation'], ['stop', 'Stop the running task'], ['jobs', 'Reminders and tasks'], ['undo', 'Undo the last file change'], ['status', 'AI model and tools']].map(([command, description]) => ({ command, description })) }).catch(() => { });
        this.detail = `@${me.username}`;
        this.connected = true;
        this.abort = new AbortController();
        console.log(`Telegram: @${me.username}`);
        this.poll(onMessage, this.abort.signal);
    },

    stop() { this.abort?.abort(); this.connected = false; },

    async poll(onMessage, signal) {
        let offset = 0;
        while (!signal.aborted) {
            try {
                const updates = await api('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, { timeout: 60000, signal });
                this.connected = true;
                for (const u of updates) {
                    offset = u.update_id + 1;
                    this.receive(u, onMessage).catch(e => console.error('Telegram:', e.message)); // not awaited: /stop must get through
                }
            } catch (e) {
                if (signal.aborted) return;
                this.connected = false;
                if (e.code === 401 || e.code === 404) return console.error('Telegram: the bot token is not valid any more.');
                if (e.code === 409) console.error('Telegram: another program is using this bot token.');
                await new Promise(r => setTimeout(r, (e.retryAfter || 5) * 1000));
            }
        }
    },

    async receive({ message: m, callback_query: q }, onMessage) {
        if (q) {
            await api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => { });
            if (!q.message) return;
            await api('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id }).catch(() => { });
            return onMessage({ externalId: q.from.id, chatId: q.message.chat.id, text: q.data });
        }
        if (!m || m.chat.type !== 'private') return; // in a group, others would read your answers
        const photo = m.photo?.at(-1);
        const sound = m.voice || m.audio;
        await onMessage({
            externalId: m.from.id, chatId: m.chat.id, text: m.text || m.caption,
            images: photo && [`data:image/jpeg;base64,${(await download(photo.file_id)).toString('base64')}`],
            audio: sound && { buffer: await download(sound.file_id), name: sound.file_name || 'voice.ogg', mime: sound.mime_type || 'audio/ogg' },
            files: m.document && [{ name: m.document.file_name || 'file', buffer: await download(m.document.file_id) }],
        });
    },

    typing(chatId) { api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => { }); },

    async send(chatId, text, { files = [], buttons } = {}) {
        const pieces = split(text, 3500);
        for (const [i, piece] of pieces.entries()) {
            const extra = {
                chat_id: chatId, link_preview_options: { is_disabled: true },
                ...(buttons && i === pieces.length - 1 && { reply_markup: { inline_keyboard: [buttons.map(b => ({ text: b.label, callback_data: b.id }))] } }),
            };
            await api('sendMessage', { ...extra, text: toTelegram(piece), parse_mode: 'HTML' }).catch(e => {
                if (e.code !== 400) throw e;
                return api('sendMessage', { ...extra, text: piece }); // formatting Telegram can't read: send it plain
            });
        }
        for (const file of files) {
            const image = /\.(png|jpe?g|webp)$/i.test(file);
            const form = new FormData();
            form.append('chat_id', String(chatId));
            form.append(image ? 'photo' : 'document', new Blob([await fsp.readFile(file)]), path.basename(file));
            await api(image ? 'sendPhoto' : 'sendDocument', form, { timeout: 120000 });
        }
    },
};

module.exports = telegram;
