/** Everything a message goes through, whichever channel it came from. */
const Conversation = require('../../models/Conversation');
const planner = require('../planner/plannerService');
const commands = require('./commandService');
const security = require('../security/securityService');

const { say } = require('../../config/constants');

const HISTORY = 20;
const busy = new Map(); // conversation id -> promise, so messages are handled one after the other

class ChatService {
    /** Sends an event to the user's open dashboards. Set by the server. */
    emit() { }

    async currentConversation(user, source) {
        return Conversation.findOne({ userId: user._id, source, isActive: true, isClosed: { $ne: true }, updatedAt: { $gte: new Date(Date.now() - 86400000) } }).sort({ updatedAt: -1 });
    }

    /**
     * @param {{ text: string, conversationId?: string, source?: string, images?: string[], onEvent?: Function }} input
     *        images are data URLs
     */
    async handle(user, { text, conversationId, source = 'web', images = [], onEvent }) {
        const conversation = conversationId ? await Conversation.findOne({ _id: conversationId, userId: user._id, isActive: true })
            : source === 'web' ? null : await this.currentConversation(user, source);
        if (conversationId && !conversation) throw Object.assign(new Error('Conversation not found'), { status: 404 });

        // Commands answer at once, even while a task runs (that is how /stop works).
        const command = commands.parse(text);
        const answer = conversation && planner.pendingFor(conversation._id) ? commands.parseAnswer(text) : null;
        if (command && !answer) {
            if (/^(approve|deny)$/.test(command.name)) return { response: say(user, 'I am not waiting for an answer.', 'अभी मैंने कुछ नहीं पूछा है।'), conversationId: conversation?._id };
            const r = await commands.run(user, command);
            if (r.action === 'new_conversation' && conversation) {
                planner.dropPending(conversation._id);
                if (source !== 'web') await Conversation.updateOne({ _id: conversation._id }, { isClosed: true });
            }
            return { ...r, command: r.action ? { action: r.action } : null, conversationId: conversation?._id };
        }

        const target = conversation || await Conversation.create({ userId: user._id, source, title: text.replace(/\s+/g, ' ').slice(0, 60) || 'New Conversation' });
        const id = String(target._id);
        const job = (busy.get(id) || Promise.resolve()).then(() => this.process(user, id, { text, source, images, answer, onEvent }));
        const settled = job.catch(() => { });
        busy.set(id, settled);
        settled.then(() => { if (busy.get(id) === settled) busy.delete(id); });
        return job;
    }

    async process(user, id, { text, source, images, answer, onEvent }) {
        const earlier = await Conversation.findById(id, { messages: { $slice: -HISTORY } }).lean();
        await this.append(id, { role: 'user', content: images.length ? `${text}\n[${images.length} picture(s)]` : text });
        const notify = (e) => { onEvent?.(e); this.emit(user._id, 'progress', { conversationId: id, ...e }); };

        let result = answer && await planner.resume(user, id, answer, notify);
        if (!result) {
            planner.dropPending(id); // a new request replaces an unanswered question
            result = await planner.run(user, earlier.messages, text, { conversationId: id, source, images, onEvent: notify });
        }
        const message = await this.append(id, { role: 'assistant', content: result.response, toolCalls: result.toolCalls, attachments: result.attachments, metadata: { tokensUsed: result.tokensUsed, model: result.model } });
        const reply = { ...result, conversationId: id, sensitiveDataWarnings: security.scanForSensitiveData(text), messageId: message._id };
        this.emit(user._id, 'message', reply);
        return reply;
    }

    async append(id, message) {
        const c = await Conversation.findByIdAndUpdate(id, { $push: { messages: message } }, { returnDocument: 'after', projection: { messages: { $slice: -1 } } });
        return c.messages[0];
    }

    /** Adds a message the bot sends by itself (a reminder or a finished task). */
    async postNotification(user, text, attachments = []) {
        const c = await Conversation.findOneAndUpdate(
            { userId: user._id, source: 'notifications', isActive: true },
            { $setOnInsert: { title: 'Notifications' }, $push: { messages: { $each: [{ role: 'assistant', content: text, attachments }], $slice: -200 } } },
            { upsert: true, returnDocument: 'after', projection: { _id: 1 } });
        this.emit(user._id, 'notification', { conversationId: c._id, text, attachments });
    }
}

module.exports = new ChatService();
