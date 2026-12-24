const mongoose = require('mongoose');
const { Mixed, ObjectId } = mongoose.Schema.Types;

const messageSchema = new mongoose.Schema({
    role: { type: String, enum: ['user', 'assistant', 'system', 'tool'], required: true },
    content: { type: String, default: '' },
    toolCalls: [{ _id: false, toolName: String, arguments: Mixed, result: String, status: String, riskLevel: String }],
    attachments: [String], // paths in the user's workspace folder
    metadata: { tokensUsed: Number, model: String },
}, { timestamps: true });

const conversationSchema = new mongoose.Schema({
    userId: { type: ObjectId, ref: 'User', required: true },
    title: { type: String, default: 'New Conversation' },
    messages: [messageSchema],
    isActive: { type: Boolean, default: true },  // false = deleted
    isClosed: { type: Boolean, default: false }, // true after /new on a chat channel
    isPinned: { type: Boolean, default: false },
    source: { type: String, default: 'web' },    // web, telegram, discord, slack, whatsapp, notifications
}, { timestamps: true });

conversationSchema.index({ userId: 1, updatedAt: -1 });

module.exports = mongoose.model('Conversation', conversationSchema);
