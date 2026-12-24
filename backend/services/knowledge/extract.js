/** Plain text from documents: PDF, Word, Excel, PowerPoint, OpenDocument, HTML and any text file. */
const path = require('path');
const zlib = require('zlib');

const TEXT = /^\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|log|rst|ini|toml|js|ts|jsx|tsx|py|java|go|rs|c|h|cpp|cs|php|rb|sh|sql|css|ics|srt)$/;
const OFFICE = /^\.(docx|xlsx|pptx|odt|ods|odp)$/;
const MAX_ENTRY = 50 * 1024 * 1024; // stops zip bombs

const supported = (file) => { const e = path.extname(file).toLowerCase(); return TEXT.test(e) || OFFICE.test(e) || /^\.(pdf|html?)$/.test(e); };

const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(x?)([\da-f]+);/gi, (_, x, n) => { try { return String.fromCodePoint(parseInt(n, x ? 16 : 10)); } catch { return ''; } }).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const stripTags = (s) => unescapeXml(s.replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Office files are zip archives. Reads the entries whose name matches. */
function unzip(buf, wanted) {
    let end = buf.length - 22;
    while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('not a valid Office file');
    const out = {};
    let p = buf.readUInt32LE(end + 16);
    for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
        const method = buf.readUInt16LE(p + 10);
        const size = buf.readUInt32LE(p + 20);
        const nameLength = buf.readUInt16LE(p + 28);
        const name = buf.toString('utf8', p + 46, p + 46 + nameLength);
        if (wanted.test(name)) {
            const local = buf.readUInt32LE(p + 42);
            const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
            const data = buf.subarray(start, start + size);
            out[name] = (method === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY })).toString('utf8');
        }
        p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    }
    return out;
}

const byNumber = (a, b) => a.localeCompare(b, 'en', { numeric: true });

function office(buf, ext) {
    if (ext === '.docx') {
        const xml = unzip(buf, /^word\/document\.xml$/)['word/document.xml'] || '';
        return [{ text: stripTags(xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>|<\/w:p>/g, '\n').replace(/<\/w:tc>/g, ' | ')) }];
    }
    if (ext === '.pptx') {
        return Object.entries(unzip(buf, /^ppt\/slides\/slide\d+\.xml$/)).sort(([a], [b]) => byNumber(a, b))
            .map(([, xml], i) => ({ where: `slide ${i + 1}`, text: stripTags(xml.replace(/<\/a:p>/g, '\n')) }));
    }
    if (ext === '.xlsx') {
        const files = unzip(buf, /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/);
        const shared = [...(files['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => stripTags(m[1]));
        return Object.keys(files).filter(n => n.includes('worksheets')).sort(byNumber).map((name, i) => ({
            where: `sheet ${i + 1}`,
            text: [...files[name].matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) =>
                [...row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, attrs, cell = '']) => {
                    const v = cell.match(/<v>([\s\S]*?)<\/v>/)?.[1];
                    return /t="s"/.test(attrs) ? shared[v] ?? '' : v !== undefined ? unescapeXml(v) : stripTags(cell);
                }).join(' | ')).join('\n'),
        }));
    }
    const xml = unzip(buf, /^content\.xml$/)['content.xml'] || '';
    return [{ text: stripTags(xml.replace(/<\/text:(p|h)>/g, '\n').replace(/<\/table:table-cell>/g, ' | ')) }];
}

/** @returns {Promise<Array<{where?: string, text: string}>>} */
async function extract(buf, fileName) {
    const ext = path.extname(fileName).toLowerCase();
    if (ext === '.pdf') {
        const { extractText } = await import('unpdf');
        const { text } = await extractText(new Uint8Array(buf), { mergePages: false });
        return text.map((t, i) => ({ where: `page ${i + 1}`, text: t }));
    }
    if (OFFICE.test(ext)) return office(buf, ext);
    const text = buf.toString('utf8');
    if (text.includes('\0')) throw new Error('not a text file');
    return [{ text: /^\.html?$/.test(ext) ? stripTags(text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)[^>]*>/gi, '\n')) : text }];
}

module.exports = { extract, supported };
