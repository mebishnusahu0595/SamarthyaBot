/** Facts the AI remembers about a user. Values are encrypted with AES-256-GCM before they reach the database. */
const crypto = require('crypto');
const Memory = require('../../models/Memory');

const key = () => crypto.createHash('sha256').update(process.env.MEMORY_ENCRYPTION_KEY).digest();

function encrypt(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')}`;
}

function decrypt(value) {
    if (typeof value !== 'string' || !value.startsWith('v1:')) return typeof value === 'string' ? value : JSON.stringify(value); // saved before 3.0
    const raw = Buffer.from(value.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

class MemoryService {
    store(userId, k, value) {
        return Memory.findOneAndUpdate({ userId, key: k }, { value: encrypt(value) }, { upsert: true, returnDocument: 'after' });
    }

    async getAll(userId) {
        const rows = await Memory.find({ userId }).sort({ updatedAt: -1 }).limit(100).lean();
        return rows.flatMap(m => {
            try { return [{ key: m.key, value: decrypt(m.value) }]; } catch { return []; } // written with another key
        });
    }

    delete(userId, k) { return Memory.findOneAndDelete({ userId, key: k }); }
    clear(userId) { return Memory.deleteMany({ userId }); }
}

module.exports = Object.assign(new MemoryService(), { encrypt, decrypt });
