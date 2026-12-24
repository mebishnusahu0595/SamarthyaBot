/**
 * Answers from the user's own documents (RAG).
 *
 * Every file in <your folder>/knowledge is indexed, and re-indexed when it
 * changes. Files in <workspace>/shared are readable by every user. An admin can
 * add more folders with KNOWLEDGE_DIRS. Passages are ranked by meaning
 * (embeddings) and by exact words (BM25) together; without an embedding
 * provider only the words are used.
 */
const fsp = require('fs').promises;
const path = require('path');
const KnowledgeChunk = require('../../models/KnowledgeChunk');
const { WORKSPACE } = require('../../config/env');
const { embeddingProvider } = require('../../config/providers');
const { extract, supported } = require('./extract');

const MAX_FILE = 25 * 1024 * 1024;
const CHUNK = 1200;
const OVERLAP = 200;

/** Splits text into overlapping passages, preferring to cut at a paragraph or sentence. */
function chunk(text) {
    const out = [];
    const clean = text.replace(/\r/g, '').trim();
    for (let start = 0; start < clean.length;) {
        let end = Math.min(start + CHUNK, clean.length);
        if (end < clean.length) {
            const slice = clean.slice(start, end);
            const cut = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('. '), slice.lastIndexOf('। '), slice.lastIndexOf('\n'));
            if (cut > CHUNK / 2) end = start + cut + 1;
        }
        out.push(clean.slice(start, end).trim());
        if (end === clean.length) break;
        start = end - OVERLAP;
    }
    return out.filter(Boolean);
}

const words = (s) => s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];

/** BM25 score of every document for the query. */
function bm25(docs, query) {
    const tokens = docs.map(words);
    const average = tokens.reduce((n, t) => n + t.length, 0) / (docs.length || 1);
    const terms = [...new Set(words(query))].map(term => ({ term, df: tokens.filter(t => t.includes(term)).length }));
    return tokens.map(t => terms.reduce((sum, { term, df }) => {
        const tf = t.filter(w => w === term).length;
        return tf ? sum + Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)) * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * t.length / average)) : sum;
    }, 0));
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const toFloats = (b) => { const raw = Buffer.from(b.buffer || b); return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); };

class KnowledgeService {
    constructor() {
        this.syncing = new Map();
        this.problems = new Map(); // file -> why it could not be read
        this.embedAfter = 0;       // don't call a failing embedding service on every search
    }

    /** The folders this user may search. */
    sources(user) {
        const own = String(user._id);
        const extra = user.role === 'admin' ? (process.env.KNOWLEDGE_DIRS || '').split(',').map(d => d.trim()).filter(Boolean) : [];
        return [
            { scope: own, dir: path.join(WORKSPACE, own, 'knowledge') },
            { scope: 'shared', dir: path.join(WORKSPACE, 'shared') },
            ...extra.map(dir => ({ scope: `dir:${path.resolve(dir)}`, dir: path.resolve(dir) })),
        ];
    }

    async listFiles(dir, base = dir) {
        const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
        const nested = await Promise.all(entries.filter(e => !/^(\.|node_modules$)/.test(e.name)).map(async e => {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) return this.listFiles(full, base);
            if (!e.isFile() || !supported(e.name)) return []; // symlinks are not followed
            const s = await fsp.stat(full);
            return s.size > MAX_FILE ? [] : [{ full, file: path.relative(base, full).split(path.sep).join('/'), stamp: `${Math.round(s.mtimeMs)}:${s.size}` }];
        }));
        return nested.flat();
    }

    sync(source) {
        const running = this.syncing.get(source.scope);
        if (running) return running;
        const p = this.syncNow(source).finally(() => this.syncing.delete(source.scope));
        this.syncing.set(source.scope, p);
        return p;
    }

    async syncNow({ scope, dir }) {
        const files = await this.listFiles(dir);
        const known = new Map((await KnowledgeChunk.aggregate([{ $match: { scope } }, { $group: { _id: '$file', stamp: { $first: '$stamp' }, vectorModel: { $first: '$vectorModel' } } }])).map(r => [r._id, r]));
        const embedder = Date.now() > this.embedAfter ? embeddingProvider() : null;
        const wantedModel = embedder && `${embedder.id}/${embedder.model}`;

        const names = new Set(files.map(f => f.file));
        const gone = [...known.keys()].filter(f => !names.has(f));
        if (gone.length) await KnowledgeChunk.deleteMany({ scope, file: { $in: gone } });

        for (const f of files) {
            const old = known.get(f.file);
            const same = old?.stamp === f.stamp;
            if (same && (!wantedModel || old.vectorModel === wantedModel)) continue;
            if (this.problems.get(f.full)?.stamp === f.stamp) continue;
            try { await this.index(scope, f); } catch (e) {
                this.problems.set(f.full, { file: f.file, scope, stamp: f.stamp, reason: e.message });
                console.warn(`Knowledge: could not read ${f.file}: ${e.message}`);
            }
        }
        return files.length;
    }

    async index(scope, { full, file, stamp }) {
        const parts = await extract(await fsp.readFile(full), file);
        const rows = parts.flatMap(({ where, text }) => chunk(text).map((t, i, all) => ({ scope, file, stamp, where: [where, all.length > 1 && `part ${i + 1}`].filter(Boolean).join(', '), text: t })));
        if (!rows.length) throw new Error('no text found (a scanned document needs OCR first)');
        try {
            const r = Date.now() > this.embedAfter && await require('../llm/llmService').embed(rows.map(c => `${file}\n${c.text}`));
            if (r) rows.forEach((c, i) => { c.vector = Buffer.from(r.vectors[i].buffer); c.vectorModel = r.model; });
        } catch (e) {
            this.embedAfter = Date.now() + 10 * 60000;
            console.warn(`Knowledge: using keyword search for now (${e.message})`);
        }
        await KnowledgeChunk.deleteMany({ scope, file });
        await KnowledgeChunk.insertMany(rows);
    }

    async search(user, query, limit = 6) {
        const sources = this.sources(user);
        await Promise.all(sources.map(s => this.sync(s)));
        // ponytail: scans every passage in memory; fine up to ~50k, then use a vector index.
        const rows = await KnowledgeChunk.find({ scope: { $in: sources.map(s => s.scope) } }).lean();
        if (!rows.length) return [];

        const scores = new Map();
        const rank = (values, minimum) => values.map((v, i) => [v, i]).filter(([v]) => v > minimum).sort((a, b) => b[0] - a[0]).slice(0, 40)
            .forEach(([, i], position) => scores.set(i, (scores.get(i) || 0) + 1 / (60 + position)));
        rank(bm25(rows.map(r => `${r.file} ${r.text}`), query), 0);
        if (Date.now() > this.embedAfter && rows.some(r => r.vector)) {
            try {
                const { model, vectors: [q] } = await require('../llm/llmService').embed([query]);
                rank(rows.map(r => r.vectorModel === model ? dot(q, toFloats(r.vector)) : -1), 0.2);
            } catch (e) { this.embedAfter = Date.now() + 10 * 60000; console.warn(`Knowledge: ${e.message}`); }
        }
        return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([i]) => rows[i]);
    }

    /** Names of the documents on disk, without waiting for them to be indexed. */
    async fileNames(user) {
        const lists = await Promise.all(this.sources(user).map(async s => (await this.listFiles(s.dir)).map(f => s.scope === 'shared' ? `shared/${f.file}` : f.file)));
        return lists.flat();
    }

    /** What is indexed, for the dashboard. */
    async status(user) {
        const scopes = this.sources(user).map(s => s.scope);
        const files = await KnowledgeChunk.aggregate([
            { $match: { scope: { $in: scopes } } },
            { $group: { _id: { scope: '$scope', file: '$file' }, passages: { $sum: 1 }, semantic: { $max: { $ne: ['$vectorModel', ''] } } } },
            { $sort: { '_id.file': 1 } }, { $limit: 500 },
        ]);
        return {
            files: files.map(f => ({ file: f._id.file, shared: f._id.scope === 'shared', passages: f.passages, semantic: f.semantic })),
            problems: [...this.problems.values()].filter(p => scopes.includes(p.scope)).map(({ file, reason }) => ({ file, reason })),
        };
    }
}

module.exports = Object.assign(new KnowledgeService(), { chunk, bm25 });
