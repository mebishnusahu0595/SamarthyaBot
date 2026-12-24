/**
 * Chat apps. Each channel module has:
 *   configured()                 whether its tokens are set
 *   start(onMessage) / stop()
 *   send(chatId, text, { files, buttons })
 *   typing(chatId)               optional
 *
 * This file does what they share: who may talk to the bot, voice notes,
 * attachments and permission buttons.
 */
const path = require('path');
const access = require('../access/accessService');
const chat = require('../chat/chatService');
const voice = require('../voice/voiceService');
const tools = require('../tools/toolRegistry');
const { extract, supported } = require('../knowledge/extract');

const channels = { telegram: require('./telegram'), discord: require('./discord'), slack: require('./slack'), whatsapp: require('./whatsapp') };
const NAMES = { telegram: 'Telegram', discord: 'Discord', slack: 'Slack', whatsapp: 'WhatsApp' };
const buttons = (user) => [{ id: 'yes', label: say(user, 'Yes', 'हाँ') }, { id: 'always', label: say(user, 'Always', 'हमेशा') }, { id: 'no', label: say(user, 'No', 'नहीं') }];
const { say } = require('../../config/constants');
const MAX_FILE = 20 * 1024 * 1024;

const toPaths = (user, files = []) => files.flatMap(f => { try { return [tools.resolvePath(f, user)]; } catch { return []; } });

/**
 * @param {{ externalId, chatId, text?, images?: string[], audio?: {buffer, name, mime}, files?: {name, buffer}[] }} m
 */
async function onMessage(channel, m) {
    const io = channels[channel];
    const reply = (text, options) => io.send(m.chatId, text, options);
    let typing;
    try {
        let text = (m.text || '').trim();
        const code = text.match(/^[/!]?(?:link|start)\s+([A-Z0-9]{8})$/i)?.[1];
        if (code) {
            const linked = await access.link(channel, m.externalId, m.chatId, code);
            return await reply(linked ? say(linked, `Connected to ${linked.name}'s account. Send a message to begin, or \`/help\`.`, `${linked.name} के खाते से जुड़ गया। शुरू करने के लिए संदेश भेजें, या \`/help\` लिखें।`) : 'This code is wrong or has expired. Make a new one in the dashboard: Settings → Connected apps.');
        }
        const user = await access.linkedUser(channel, m.externalId);
        if (!user) return await reply('This is a private bot. If it is yours, open the dashboard, go to Settings → Connected apps, make a code and send it here:\n\n`link YOURCODE`');
        if (/^[/!]unlink$/i.test(text)) { await access.unlink(channel, m.externalId); return await reply('Disconnected from this account.'); }

        if (io.typing) { io.typing(m.chatId); typing = setInterval(() => io.typing(m.chatId), 4500); }
        if (m.audio) {
            const heard = await voice.transcribe(m.audio.buffer, m.audio.name, m.audio.mime);
            if (!heard) return await reply(say(user, 'I could not hear any words in that voice note.', 'इस आवाज़ वाले संदेश में कोई शब्द सुनाई नहीं दिया।'));
            await reply(`_${heard}_`);
            text = `${text}\n${heard}`.trim();
        }
        for (const f of m.files || []) {
            if (f.buffer.length > MAX_FILE) { await reply(say(user, `${f.name} is larger than 20 MB.`, `${f.name} 20 MB से बड़ी है।`)); continue; }
            const saved = await tools.saveFile(user, `inbox/${path.basename(f.name).replace(/[^\p{L}\p{M}\p{N}._ -]/gu, '_').replace(/^\.+/, '') || 'file'}`, f.buffer);
            const readable = supported(f.name) && await extract(f.buffer, f.name).catch(() => null);
            text += `\n[The user sent a file, saved as ${saved}${readable ? '. Read it with file_read.' : '.'}]`;
        }
        if (!text.trim() && !m.images?.length) return;

        const r = await chat.handle(user, { text: text.trim() || say(user, 'What is in this picture?', 'इस तस्वीर में क्या है?'), source: channel, images: m.images });
        await reply(r.response, { files: toPaths(user, r.attachments), buttons: r.approval ? buttons(user).filter(b => b.id !== 'always' || r.approval.some(a => a.canAlways)) : undefined });
    } catch (e) {
        console.error(`${NAMES[channel]}:`, e.message);
        await reply(`${e.message}`).catch(() => { });
    } finally { clearInterval(typing); }
}

module.exports = {
    channels, NAMES,
    async startAll() {
        for (const [name, c] of Object.entries(channels)) {
            if (!c.configured()) continue;
            await Promise.resolve(c.start((m) => onMessage(name, m))).catch(e => console.error(`${NAMES[name]}: ${e.message}`));
        }
    },
    stopAll() { for (const c of Object.values(channels)) c.stop?.(); },
    status() { return Object.entries(channels).map(([id, c]) => ({ id, name: NAMES[id], configured: c.configured(), connected: !!c.connected, detail: c.detail || '' })); },
    /** Sends a message the user did not ask for just now, such as a reminder. */
    send(user, link, text, files) { return channels[link.channel]?.configured() ? channels[link.channel].send(link.chatId, text, { files: toPaths(user, files), proactive: true }) : null; },
    onMessage,
};
