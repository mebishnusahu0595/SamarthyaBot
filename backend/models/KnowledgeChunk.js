const mongoose = require('mongoose');

/** One passage of an indexed document. */
const schema = new mongoose.Schema({
    scope: { type: String, required: true }, // whose document: a user id, "shared", or an extra folder
    file: { type: String, required: true },
    stamp: { type: String, required: true }, // changes when the file does
    where: String,                           // "page 3" or "part 2"
    text: { type: String, required: true },
    vector: Buffer,                          // Float32 values, unit length
    vectorModel: { type: String, default: '' },
});

schema.index({ scope: 1, file: 1 });

module.exports = mongoose.model('KnowledgeChunk', schema);
