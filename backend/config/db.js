const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { HOME } = require('./env');

let embedded = null;

function findSystemMongod() {
    const exe = process.platform === 'win32' ? 'mongod.exe' : 'mongod';
    return (process.env.PATH || '').split(path.delimiter).map(d => path.join(d, exe)).find(p => fs.existsSync(p));
}

/**
 * Runs a private MongoDB with its data in ~/.samarthya/db, so users don't have
 * to install one. The binary is downloaded once if `mongod` isn't on PATH.
 */
async function startEmbedded() {
    process.env.MONGOMS_SYSTEM_BINARY_VERSION_CHECK = 'false'; // any installed version will do
    const { MongoMemoryServer } = require('mongodb-memory-server-core');
    const dbPath = path.join(HOME, 'db');
    fs.mkdirSync(dbPath, { recursive: true, mode: 0o700 });
    const systemBinary = findSystemMongod();
    if (!systemBinary) console.log('First run: downloading the embedded MongoDB (one time only)...');
    embedded = await MongoMemoryServer.create({
        instance: { dbPath, dbName: 'samarthya', storageEngine: 'wiredTiger', ip: '127.0.0.1', launchTimeout: 30000 },
        binary: systemBinary ? { systemBinary, checkMD5: false } : { downloadDir: path.join(HOME, 'mongodb') },
    });
    return embedded.getUri('samarthya');
}

async function connectDB() {
    const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (uri) {
        try {
            await mongoose.connect(uri, { serverSelectionTimeoutMS: 4000 });
            console.log('MongoDB connected');
            return;
        } catch (error) {
            await mongoose.disconnect().catch(() => { });
            // A remote database must not be silently replaced by an empty local one.
            if (!/\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri)) throw error;
            console.warn('Local MongoDB is not running — using the embedded database instead.');
        }
    }
    await mongoose.connect(await startEmbedded(), { serverSelectionTimeoutMS: 10000 });
    console.log(`Embedded database ready (${path.join(HOME, 'db')})`);
}

async function closeDB() {
    await mongoose.disconnect().catch(() => { });
    if (embedded) await embedded.stop({ doCleanup: false }).catch(() => { });
}

module.exports = { connectDB, closeDB };
