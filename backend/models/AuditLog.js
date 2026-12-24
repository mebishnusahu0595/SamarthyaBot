const mongoose = require('mongoose');
const { Mixed, ObjectId } = mongoose.Schema.Types;

const auditLogSchema = new mongoose.Schema({
    userId: { type: ObjectId, ref: 'User', required: true },
    action: { type: String, required: true },
    category: { type: String, default: 'tool' },
    details: {
        toolName: String,
        input: Mixed, // secrets already removed
        output: String,
        riskLevel: { type: String, default: 'low' },
        source: String,
    },
    status: { type: String, enum: ['success', 'failed', 'blocked', 'rolled_back'], default: 'success' },
    rollbackData: { type: Mixed, select: false },
    canRollback: { type: Boolean, default: false },
}, { timestamps: true });

auditLogSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
