/** Turns the bot's Markdown into what each chat app understands. */
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Splits at line ends so no piece is longer than max, and keeps code blocks closed. */
function split(text, max) {
    const out = [];
    let rest = text;
    while (rest.length > max) {
        let at = rest.lastIndexOf('\n', max - 8);
        if (at < max / 3) at = max - 8;
        let piece = rest.slice(0, at);
        rest = rest.slice(at).replace(/^\n/, '');
        if ((piece.match(/```/g) || []).length % 2) { piece += '\n```'; rest = '```\n' + rest; }
        out.push(piece);
    }
    if (rest.trim()) out.push(rest);
    return out;
}

/** Applies fn only outside code. */
const outsideCode = (text, code, prose) => text.split(/(```[\s\S]*?```|`[^`\n]+`)/g).map((p, i) => i % 2 ? code(p) : prose(p)).join('');
const inner = (p) => p.startsWith('```') ? p.slice(3, -3).replace(/^\w*\n/, '') : p.slice(1, -1);

const toTelegram = (text) => outsideCode(text,
    p => p.startsWith('```') ? `<pre>${escapeHtml(inner(p))}</pre>` : `<code>${escapeHtml(inner(p))}</code>`,
    p => escapeHtml(p)
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u.replace(/"/g, '&quot;')}">${t}</a>`)
        .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/^#{1,6} +(.+)$/gm, '<b>$1</b>')
        .replace(/^[*-] /gm, '• '));

const toSlack = (text) => outsideCode(text, p => escapeHtml(p), p => escapeHtml(p)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<$2|$1>')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/^#{1,6} +(.+)$/gm, '*$1*')
    .replace(/^[*-] /gm, '• '));

const toWhatsApp = (text) => outsideCode(text, p => p, p => p
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1: $2')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/^#{1,6} +(.+)$/gm, '*$1*'));

module.exports = { split, toTelegram, toSlack, toWhatsApp };
