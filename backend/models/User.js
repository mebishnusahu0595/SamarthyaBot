const mongoose = require('mongoose');
const { PERMISSIONS, ROLES } = require('../config/constants');

const setting = { type: String, enum: ['ask', 'allow_always', 'never'] }; // unset = the default in PERMISSIONS

const userSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true }, // internal id
    role: { type: String, enum: Object.keys(ROLES), default: 'member' },
    grants: [{ type: String, enum: Object.keys(PERMISSIONS) }], // extra rights an admin gave this user
    tokenHash: { type: String, index: true, select: false },
    links: [{ _id: false, channel: String, externalId: String, chatId: String }], // chat accounts of this user
    language: { type: String, enum: ['hindi', 'hinglish', 'english'], default: 'english' },
    city: { type: String, default: '' },
    timezone: { type: String, default: 'Asia/Kolkata' },
    activePack: { type: String, enum: ['student', 'business', 'developer', 'personal'], default: 'personal' },
    permissions: Object.fromEntries(Object.keys(PERMISSIONS).map(k => [k, setting])),
    isActive: { type: Boolean, default: true },
}, { timestamps: true });

userSchema.index({ 'links.channel': 1, 'links.externalId': 1 });

module.exports = mongoose.model('User', userSchema);
