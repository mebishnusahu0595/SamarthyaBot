const mongoose = require('mongoose');

const backgroundJobSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['agent', 'notify'], default: 'agent' }, // notify = just send the text
    taskName: { type: String, required: true },
    prompt: { type: String, required: true },
    source: { type: String, default: 'web' }, // where it was created, so where the result goes
    intervalMinutes: { type: Number, default: 0 }, // 0 = once
    nextRunAt: { type: Date, required: true },
    lastRunAt: Date,
    isActive: { type: Boolean, default: true },
}, { timestamps: true });

backgroundJobSchema.index({ isActive: 1, nextRunAt: 1 });

module.exports = mongoose.model('BackgroundJob', backgroundJobSchema);
