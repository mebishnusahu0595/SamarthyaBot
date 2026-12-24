/**
 * Who is allowed in.
 *
 * - On this computer (http://localhost) you are the owner, without a login.
 * - From anywhere else a personal access token is needed. The owner's is
 *   ACCESS_TOKEN; an admin creates one for every other user.
 * - A chat account (Telegram, Discord, Slack, WhatsApp) works only after it
 *   sent a one-time code made in the dashboard: /link CODE
 */
const crypto = require('crypto');
const User = require('../../models/User');
const security = require('../security/securityService');

const OWNER_EMAIL = 'admin@samarthya.local';
const COOKIE = 'samarthya_token';
const CODE_MINUTES = 10;

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

class AccessService {
    constructor() {
        this.codes = new Map();    // code -> { userId, expires }
        this.failures = new Map(); // chat account -> { count, until }
    }

    async owner() {
        const raw = await User.findOne({ email: OWNER_EMAIL }).lean();
        if (raw && !raw.role) { // from before 3.0, when "ask" was saved for everyone but had no effect
            const permissions = Object.fromEntries(Object.entries(raw.permissions || {}).filter(([, v]) => v === 'never'));
            await User.collection.updateOne({ _id: raw._id }, { $set: { role: 'admin', permissions }, $unset: { password: '' } });
        }
        return User.findOneAndUpdate({ email: OWNER_EMAIL }, { $setOnInsert: { name: 'Admin', role: 'admin', activePack: 'developer' } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
    }

    async userByToken(token) {
        if (!token) return null;
        if (process.env.ACCESS_TOKEN && security.timingSafeEqual(token, process.env.ACCESS_TOKEN)) return this.owner();
        return User.findOne({ tokenHash: hash(token), isActive: true });
    }

    /** Works for Express requests and Socket.IO handshakes. */
    async userForRequest(req) {
        const { headers } = req;
        const cookie = (headers.cookie || '').split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
        const token = headers.authorization?.replace(/^Bearer\s+/i, '') || (cookie && decodeURIComponent(cookie));
        if (token) {
            const user = await this.userByToken(token);
            if (user) return user;
        }
        return this.isLocal(req) && process.env.REQUIRE_LOGIN !== 'true' ? this.owner() : null;
    }

    /** True only for a browser or script on this machine, not for a tunnel or proxy that forwards to it. */
    isLocal({ headers, socket }) {
        const loopback = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(socket.remoteAddress || '');
        const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(headers.host || ''); // stops DNS rebinding
        const forwarded = Object.keys(headers).some(h => /^(x-forwarded-|x-real-ip|forwarded$|cf-|via$|x-original-)/.test(h));
        return loopback && localHost && !forwarded;
    }

    /** Other websites open in your browser must not be able to use your access. */
    isCrossSite({ headers }) {
        if (/^(cross-site|same-site)$/.test(headers['sec-fetch-site'] || '')) return true;
        if (!headers.origin) return false;
        try { return new URL(headers.origin).host !== headers.host; } catch { return true; }
    }

    // ── Users ──

    /** A new token replaces the old one. It is shown once and only its hash is kept. */
    async newToken(user) {
        const token = crypto.randomBytes(24).toString('hex');
        await User.updateOne({ _id: user._id }, { tokenHash: hash(token) });
        return token;
    }

    async createUser({ name, role = 'member', language }) {
        const user = await User.create({ name, role, language, email: `user-${crypto.randomUUID()}@samarthya.local` });
        return { user, token: await this.newToken(user) };
    }

    // ── Chat accounts ──

    createLinkCode(user) {
        for (const [c, v] of this.codes) if (v.expires < Date.now() || v.userId === String(user._id)) this.codes.delete(c);
        const code = Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
        this.codes.set(code, { userId: String(user._id), expires: Date.now() + CODE_MINUTES * 60000 });
        return { code, minutes: CODE_MINUTES };
    }

    linkedUser(channel, externalId) {
        return User.findOne({ links: { $elemMatch: { channel, externalId: String(externalId) } }, isActive: true });
    }

    /** @returns the user, or null when the code is wrong, old, or there were too many attempts */
    async link(channel, externalId, chatId, code) {
        const account = `${channel}:${externalId}`;
        const f = this.failures.get(account);
        if (f?.count >= 5 && f.until > Date.now()) return null;
        const entry = this.codes.get(String(code).toUpperCase());
        if (!entry || entry.expires < Date.now()) {
            if (this.failures.size > 10000) this.failures.clear();
            this.failures.set(account, { count: (f?.until > Date.now() ? f.count : 0) + 1, until: Date.now() + 15 * 60000 });
            return null;
        }
        this.codes.delete(String(code).toUpperCase());
        await this.unlink(channel, externalId);
        return User.findByIdAndUpdate(entry.userId, { $push: { links: { channel, externalId: String(externalId), chatId: String(chatId) } } }, { returnDocument: 'after' });
    }

    unlink(channel, externalId) {
        return User.updateMany({}, { $pull: { links: { channel, externalId: String(externalId) } } });
    }
}

module.exports = Object.assign(new AccessService(), { COOKIE, OWNER_EMAIL });
