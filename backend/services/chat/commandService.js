/**
 * Commands that work on every channel without using the AI.
 * "!status" is the same as "/status", because Slack and Discord keep "/" for themselves.
 */
const toolRegistry = require('../tools/toolRegistry');
const planner = require('../planner/plannerService');
const platform = require('../system/platform');
const memoryService = require('../memory/memoryService');
const knowledge = require('../knowledge/knowledgeService');
const access = require('../access/accessService');
const { activeProvider } = require('../../config/providers');
const { TOOL_PACKS, PERMISSIONS, LABELS, say } = require('../../config/constants');
const { VERSION } = require('../../config/env');
const BackgroundJob = require('../../models/BackgroundJob');
const { undoLast } = require('./auditService');

const VALUES = { allow_always: ['always allowed', 'हमेशा अनुमति'], ask: ['ask first', 'पहले पूछें'], never: ['never allowed', 'कभी नहीं'] };
const PACKS = {
    personal: ['Everyday tasks, reminders, UPI, email', 'रोज़ के काम, रिमाइंडर, UPI, ईमेल'],
    student: ['Research, notes, calculations', 'खोज, नोट्स, गणना'],
    business: ['GST, UPI, email, APIs', 'GST, UPI, ईमेल, API'],
    developer: ['Everything, including the terminal and SSH', 'टर्मिनल और SSH सहित सब कुछ'],
};
const permissionLine = (user, key) => `${say(user, ...LABELS.permissions[key])}: **${say(user, ...VALUES[user.permissions?.[key] || PERMISSIONS[key].default])}**`;
const permissionText = (user) => Object.keys(PERMISSIONS).map(k => `\`${k.replace('Access', '')}\` ${permissionLine(user, k)}`).join('\n');

async function setPermission(user, name, value) {
    const key = Object.keys(PERMISSIONS).find(k => k.toLowerCase() === name.toLowerCase() || k.toLowerCase() === `${name.toLowerCase()}access`);
    if (!key) return `${permissionText(user)}\n\n${say(user, 'Change one with', 'बदलने के लिए लिखें:')} \`/allow shell\`, \`/ask shell\`, \`/never shell\``;
    user.permissions[key] = value;
    await user.save();
    return permissionLine(user, key);
}

/** help: [English, Hindi] */
const COMMANDS = {
    help: {
        help: ['this list', 'यह सूची'],
        run: (user) => `${Object.entries(COMMANDS).filter(([, c]) => c.help).map(([n, c]) => `\`/${n}${c.args ? ` ${c.args}` : ''}\` ${say(user, ...c.help)}`).join('\n')}\n\n${say(user, 'On Slack and Discord start commands with `!` instead of `/`.', 'Slack और Discord पर `/` की जगह `!` लिखें।')}`,
    },
    status: {
        help: ['AI model, tools and system', 'AI मॉडल, टूल और सिस्टम'],
        run: (user) => {
            const p = activeProvider();
            return `**SamarthyaBot ${VERSION}**\n\nAI: ${p.name}, ${p.model}\n${say(user, 'Tools', 'टूल')}: ${toolRegistry.getToolsForUser(user).length} (${user.activePack})\n${say(user, 'Computer', 'कंप्यूटर')}: ${platform.describe()}`;
        },
    },
    language: {
        help: ['English, Hindi or automatic', 'अंग्रेज़ी, हिन्दी या अपने आप'], args: '[english|hindi|auto]',
        run: async (user, arg) => {
            const language = { english: 'english', en: 'english', hindi: 'hindi', hi: 'hindi', 'हिन्दी': 'hindi', 'हिंदी': 'hindi', auto: 'hinglish', automatic: 'hinglish' }[arg.toLowerCase()];
            if (!language) return say(user, 'Write `/language english`, `/language hindi` or `/language auto` (replies in the language you write in).', '`/language english`, `/language hindi` या `/language auto` लिखें। auto में जवाब उसी भाषा में मिलेगा जिसमें आप लिखेंगे।');
            user.language = language;
            await user.save();
            return language === 'hinglish' ? 'I will reply in the language you write in.' : say(user, 'I will reply in English.', 'अब मैं हिन्दी में जवाब दूँगा।');
        },
    },
    approve: { help: ['allow what the bot asked for', 'बॉट ने जो पूछा है उसकी अनुमति दें'], args: '[always]' }, // handled in chatService
    deny: { help: ['refuse what the bot asked for', 'बॉट ने जो पूछा है उसे मना करें'] },
    stop: {
        help: ['stop the running task', 'चल रहा काम रोकें'],
        run: (user) => planner.abort(user._id) ? say(user, 'Stopping.', 'रोक रहा हूँ।') : say(user, 'Nothing is running.', 'अभी कोई काम नहीं चल रहा है।'),
    },
    undo: { help: ['undo the last file change', 'फ़ाइल का पिछला बदलाव वापस लें'], run: (user) => undoLast(user) },
    jobs: {
        help: ['reminders and scheduled tasks', 'रिमाइंडर और तय काम'], args: '[cancel <id|all>]',
        run: async (user, arg) => {
            const [action, id] = arg.split(/\s+/);
            const jobs = await BackgroundJob.find({ userId: user._id, isActive: true }).sort({ nextRunAt: 1 });
            if (action === 'cancel') {
                const chosen = id === 'all' ? jobs : jobs.filter(j => id && String(j._id).endsWith(id));
                if (!chosen.length) return say(user, 'There is no task with this id.', 'इस id का कोई काम नहीं है।');
                await BackgroundJob.updateMany({ _id: { $in: chosen.map(j => j._id) } }, { isActive: false });
                return `${say(user, 'Cancelled', 'रद्द किया')}: ${chosen.map(j => j.taskName).join(', ')}`;
            }
            const when = (d) => d.toLocaleString(say(user, 'en-IN', 'hi-IN'), { timeZone: user.timezone, dateStyle: 'medium', timeStyle: 'short' });
            return jobs.map(j => `\`${String(j._id).slice(-6)}\` ${j.taskName}, ${when(j.nextRunAt)}${j.intervalMinutes ? say(user, `, every ${j.intervalMinutes} minutes`, `, हर ${j.intervalMinutes} मिनट`) : ''}`).join('\n')
                || say(user, 'Nothing is scheduled.', 'अभी कुछ तय नहीं है।');
        },
    },
    tools: {
        help: ['what the bot can use', 'बॉट क्या-क्या कर सकता है'],
        run: (user) => toolRegistry.getToolsForUser(user).map(t => `\`${t.name}\` ${LABELS.tools[t.name] ? say(user, ...LABELS.tools[t.name]) : t.description.split(/\.\s/)[0]}`).join('\n'),
    },
    pack: {
        help: ['show or switch the tool pack', 'टूल का समूह देखें या बदलें'], args: '[name]',
        run: async (user, arg) => {
            const name = arg.toLowerCase();
            if (!Object.hasOwn(TOOL_PACKS, name)) return `${say(user, 'Now', 'अभी')}: **${user.activePack}**\n\n${Object.entries(PACKS).map(([k, d]) => `\`/pack ${k}\` ${say(user, ...d)}`).join('\n')}`;
            user.activePack = name;
            await user.save();
            return `**${name}**: ${say(user, ...PACKS[name])}`;
        },
    },
    permissions: { help: ['what the bot may do by itself', 'बॉट बिना पूछे क्या कर सकता है'], run: (user) => permissionText(user) },
    allow: { help: ['always allow something, for example `/allow shell`', 'हमेशा अनुमति दें, जैसे `/allow shell`'], args: '<name>', run: (user, arg) => setPermission(user, arg, 'allow_always') },
    ask: { help: ['ask first', 'पहले पूछा जाए'], args: '<name>', run: (user, arg) => setPermission(user, arg, 'ask') },
    never: { help: ['forbid something', 'पूरी तरह मना करें'], args: '<name>', run: (user, arg) => setPermission(user, arg, 'never') },
    memory: {
        help: ['what the bot remembers', 'बॉट को क्या याद है'], args: '[clear]',
        run: async (user, arg) => {
            if (arg === 'clear') { await memoryService.clear(user._id); return say(user, 'Forgot everything.', 'सब कुछ भुला दिया।'); }
            const all = await memoryService.getAll(user._id);
            return all.length ? all.map(m => `**${m.key}**: ${m.value}`).join('\n') : say(user, 'Nothing remembered yet.', 'अभी कुछ याद नहीं रखा है।');
        },
    },
    docs: {
        help: ['documents the bot can search', 'दस्तावेज़ जिनमें बॉट खोज सकता है'],
        run: async (user) => {
            await Promise.all(knowledge.sources(user).map(s => knowledge.sync(s)));
            const { files, problems } = await knowledge.status(user);
            return [files.map(f => `${f.shared ? 'shared/' : ''}${f.file}`).join('\n') || say(user, 'No documents yet. Put files in the "knowledge" folder.', 'अभी कोई दस्तावेज़ नहीं है। फ़ाइलें "knowledge" फ़ोल्डर में रखें।'),
                ...problems.map(p => `${say(user, 'Could not be read', 'पढ़ा नहीं जा सका')}: ${p.file} (${p.reason})`)].join('\n');
        },
    },
    whoami: { help: ['your account', 'आपका खाता'], run: (user) => `**${user.name}**, ${user.role}` },
    link: {
        help: ['connect Telegram, Discord, Slack or WhatsApp to this account', 'इस खाते से Telegram, Discord, Slack या WhatsApp जोड़ें'],
        run: (user) => { const { code, minutes } = access.createLinkCode(user); return `${say(user, `Send this to the bot in the other app within ${minutes} minutes:`, `${minutes} मिनट के अंदर दूसरे ऐप में बॉट को यह भेजें:`)}\n\n\`link ${code}\``; },
    },
    new: { help: ['start a new conversation', 'नई बातचीत शुरू करें'], run: (user) => ({ response: say(user, 'New conversation.', 'नई बातचीत।'), action: 'new_conversation' }) },
};
Object.assign(COMMANDS, { clear: { run: COMMANDS.new.run }, reset: { run: COMMANDS.new.run }, skills: { run: COMMANDS.tools.run }, model: { run: COMMANDS.status.run }, version: { run: COMMANDS.status.run }, h: { run: COMMANDS.help.run }, start: { run: COMMANDS.help.run } });

/** @returns {{name: string, arg: string} | null} */
function parse(text) {
    const m = text.trim().match(/^([/!])([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    if (!m) return null;
    const name = m[2].toLowerCase();
    if (!Object.hasOwn(COMMANDS, name) && m[1] === '!') return null; // "!wow" is just a message
    return { name, arg: (m[3] || '').trim() };
}

async function run(user, { name, arg }) {
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
    if (!command?.run) return { response: say(user, `There is no command \`/${name}\`. Write \`/help\` for the list.`, `\`/${name}\` नाम का कोई कमांड नहीं है। सूची के लिए \`/help\` लिखें।`) };
    const r = await command.run(user, arg);
    return typeof r === 'string' ? { response: r } : r;
}

const YES = /^(yes|y|ok|okay|haan?|ha+n?|approve|allow|sure|continue|go ahead|kar ?do|karo|theek hai|हाँ|हां|जी|करो|कर दो|ठीक है)[\s.!👍]*$/i;
const ALWAYS = /^(always|yes always|approve always|hamesha|हमेशा)[\s.!]*$/i;
const NO = /^(no|n|nahi+n?|na|deny|reject|cancel|stop|mat karo|नहीं|ना|मत करो|रुको)[\s.!]*$/i;

/** Reads a message as an answer to a permission question. @returns {'yes'|'always'|'no'|null} */
function parseAnswer(text) {
    const command = parse(text);
    if (command?.name === 'approve') return /^always$/i.test(command.arg) ? 'always' : 'yes';
    if (command?.name === 'deny') return 'no';
    const t = text.trim();
    return ALWAYS.test(t) ? 'always' : YES.test(t) ? 'yes' : NO.test(t) ? 'no' : null;
}

module.exports = { parse, run, parseAnswer, COMMANDS };
