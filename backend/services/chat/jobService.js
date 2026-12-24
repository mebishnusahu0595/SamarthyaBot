/** Runs reminders, scheduled tasks and the tasks in HEARTBEAT.md. */
const fs = require('fs');
const path = require('path');
const BackgroundJob = require('../../models/BackgroundJob');
const User = require('../../models/User');
const planner = require('../planner/plannerService');
const chat = require('./chatService');
const access = require('../access/accessService');
const { WORKSPACE } = require('../../config/env');
const { say } = require('../../config/constants');

const POLL_MS = 5000;
const MAX_PARALLEL = 3;
const HEARTBEAT_FILE = path.join(WORKSPACE, 'HEARTBEAT.md');
const HEARTBEAT_TEMPLATE = `# Heartbeat

SamarthyaBot does every task listed here on a schedule (every 30 minutes, see HEARTBEAT_INTERVAL).
A task is a line that starts with "- ". Lines in the example below are inactive.

<!--
- Check https://example.com and tell me if it is down
- Tell me when a new file appears in my downloads folder
-->
`;

/** Next run after `now`, skipping any that were missed while the computer was off. */
function nextRun(job, now) {
    const step = job.intervalMinutes * 60000;
    if (!step) return null;
    return new Date(job.nextRunAt.getTime() + step * (Math.floor((now - job.nextRunAt) / step) + 1));
}

const parseTasks = (markdown) => markdown.replace(/<!--[\s\S]*?-->/g, '').split('\n').map(l => l.match(/^\s*[-*]\s+(.+)/)?.[1].trim()).filter(Boolean);

class JobService {
    constructor() {
        this.active = new Set();
        this.heartbeatEnabled = process.env.HEARTBEAT_ENABLED !== 'false';
        this.heartbeatMinutes = Math.max(5, Number(process.env.HEARTBEAT_INTERVAL) || 30);
    }

    start() {
        this.timer = setInterval(() => this.tick().catch(e => console.error('Jobs:', e.message)), POLL_MS);
        this.tick().catch(e => console.error('Jobs:', e.message));
        if (!this.heartbeatEnabled) return;
        if (!fs.existsSync(HEARTBEAT_FILE)) fs.writeFileSync(HEARTBEAT_FILE, HEARTBEAT_TEMPLATE);
        this.heartbeat = setInterval(() => this.runHeartbeat().catch(e => console.error('Heartbeat:', e.message)), this.heartbeatMinutes * 60000);
    }

    stop() { clearInterval(this.timer); clearInterval(this.heartbeat); }

    async tick() {
        for (;;) {
            const now = new Date();
            const due = await BackgroundJob.findOne({ isActive: true, nextRunAt: { $lte: now }, ...(this.active.size >= MAX_PARALLEL && { kind: 'notify' }) }).sort({ nextRunAt: 1 });
            if (!due) return;
            // Move the job on before running it, so it can never run twice.
            const next = nextRun(due, now);
            const claimed = await BackgroundJob.findOneAndUpdate({ _id: due._id, isActive: true, nextRunAt: due.nextRunAt }, { lastRunAt: now, ...(next ? { nextRunAt: next } : { isActive: false }) });
            if (!claimed || this.active.has(String(due._id))) continue;
            const user = await User.findOne({ _id: due.userId, isActive: true });
            if (!user) { await BackgroundJob.updateOne({ _id: due._id }, { isActive: false }); continue; }
            if (due.kind === 'notify') await this.remind(user, due, now).catch(e => console.error('Reminder:', e.message));
            else this.runAgent(user, due.taskName, due.prompt, due.source, String(due._id)); // not awaited
        }
    }

    remind(user, job, now) {
        const late = now - job.nextRunAt > 10 * 60000 ? `\n(${say(user, 'was due', 'तय समय')}: ${job.nextRunAt.toLocaleString(say(user, 'en-IN', 'hi-IN'), { timeZone: user.timezone, dateStyle: 'medium', timeStyle: 'short' })})` : '';
        return this.notify(user, `**${say(user, 'Reminder', 'रिमाइंडर')}:** ${job.prompt}${late}`, job.source);
    }

    async runAgent(user, name, prompt, source, id) {
        this.active.add(id);
        try {
            const r = await planner.run(user, [], prompt, { background: true, source });
            if (/^\W*NOTHING_TO_REPORT\W*$/.test(r.response)) return;
            await this.notify(user, `**${name}**\n\n${r.response}`, source, r.attachments);
        } catch (e) {
            console.error(`Task "${name}":`, e.message);
            await this.notify(user, `**${name}** ${say(user, 'failed', 'पूरा नहीं हो सका')}: ${require('../llm/llmService').explain(e, user)}`, source).catch(() => { });
        } finally { this.active.delete(id); }
    }

    /**
     * Saves the message in the dashboard and sends it to the chat app where the
     * job was made. For a job made in the dashboard: to the first connected app.
     */
    async notify(user, text, source = 'web', attachments = []) {
        await chat.postNotification(user, text, attachments);
        const link = user.links.find(l => l.channel === source) || (source === 'web' && user.links[0]);
        if (link) await require('../channels').send(user, link, text, attachments).catch(e => console.error(`${link.channel}:`, e.message));
    }

    async runHeartbeat() {
        const tasks = parseTasks(fs.existsSync(HEARTBEAT_FILE) ? fs.readFileSync(HEARTBEAT_FILE, 'utf8') : '');
        if (!tasks.length || this.active.has('heartbeat')) return;
        await this.runAgent(await access.owner(), 'Heartbeat', `Do each of these tasks:\n${tasks.map((t, i) => `${i + 1}. ${t}`).join('\n')}`, 'web', 'heartbeat');
    }

    getStatus() { return { enabled: this.heartbeatEnabled, interval: `${this.heartbeatMinutes} minutes`, file: HEARTBEAT_FILE, running: this.active.size }; }
}

module.exports = Object.assign(new JobService(), { nextRun, parseTasks });
