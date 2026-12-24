const AuditLog = require('../../models/AuditLog');
const toolRegistry = require('../tools/toolRegistry');
const { LABELS, say } = require('../../config/constants');

/** Puts the file back as it was before the logged action. */
async function undo(user, log) {
    if (!log) throw Object.assign(new Error('Nothing to undo.'), { status: 404 });
    await toolRegistry.undo(log.rollbackData);
    await AuditLog.updateOne({ _id: log._id }, { $set: { status: 'rolled_back', canRollback: false }, $unset: { rollbackData: '' } });
    return `${say(user, 'Undone', 'वापस लिया')}: ${say(user, ...(LABELS.tools[log.action] || [log.action, log.action]))} ${log.details?.input?.path || ''}`.trim();
}

const findUndoable = (filter) => AuditLog.findOne({ ...filter, canRollback: true }).sort({ createdAt: -1 }).select('+rollbackData');

module.exports = { undo, findUndoable, undoLast: async (user) => { const log = await findUndoable({ userId: user._id }); return log ? undo(user, log) : say(user, 'Nothing to undo.', 'वापस लेने के लिए कुछ नहीं है।'); } };
