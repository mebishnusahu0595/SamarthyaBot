const mongoose = require('mongoose');

const memorySchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    key: { type: String, required: true },
    value: { type: mongoose.Schema.Types.Mixed, required: true }, // encrypted text
}, { timestamps: true });

memorySchema.index({ userId: 1, key: 1 }, { unique: true });

module.exports = mongoose.model('Memory', memorySchema);
