import { Fragment, memo } from 'react';

/** Bold, italics, code and links. React escapes everything, so this cannot inject HTML. */
function inline(text) {
    const out = [];
    const pattern = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)/g;
    let last = 0;
    for (const m of text.matchAll(pattern)) {
        if (m.index > last) out.push(text.slice(last, m.index));
        const key = m.index;
        if (m[1]) out.push(<code key={key}>{m[1]}</code>);
        else if (m[2]) out.push(<strong key={key}>{inline(m[2])}</strong>);
        else if (m[3]) out.push(<a key={key} href={m[4]} target="_blank" rel="noopener noreferrer">{inline(m[3])}</a>);
        else if (m[5]) out.push(<a key={key} href={m[5]} target="_blank" rel="noopener noreferrer">{m[5]}</a>);
        else out.push(<em key={key}>{inline(m[6])}</em>);
        last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const ITEM = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/;

/** Turns the common parts of Markdown into elements, block by block. */
function blocks(source) {
    const lines = source.split('\n');
    const out = [];
    for (let i = 0; i < lines.length;) {
        const line = lines[i];
        const key = i;
        if (/^\s*```/.test(line)) {
            const body = [];
            for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
            i++;
            out.push(<pre key={key}><code>{body.join('\n')}</code></pre>);
        } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
            const rows = [];
            for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(cells(lines[i]));
            out.push(<div key={key} className="table-scroll"><table><thead><tr>{cells(line).map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
                <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
        } else if (ITEM.test(line)) {
            const ordered = /^\s*\d/.test(line);
            const items = [];
            for (; i < lines.length && (ITEM.test(lines[i]) || /^\s{2,}\S/.test(lines[i])); i++) {
                const m = lines[i].match(ITEM);
                if (m) items.push({ depth: Math.min(3, Math.floor(m[1].length / 2)), text: m[3] });
                else items.at(-1).text += `\n${lines[i].trim()}`;
            }
            const List = ordered ? 'ol' : 'ul';
            out.push(<List key={key}>{items.map((it, n) => {
                const task = it.text.match(/^\[([ xX])\]\s+(.*)$/s);
                return <li key={n} style={it.depth ? { marginInlineStart: `${it.depth * 1.25}rem` } : undefined}>{task ? <><input type="checkbox" readOnly checked={task[1] !== ' '} aria-hidden="true" tabIndex={-1} /> {inline(task[2])}</> : inline(it.text)}</li>;
            })}</List>);
        } else if (/^#{1,6}\s/.test(line)) {
            out.push(<h3 key={key}>{inline(line.replace(/^#+\s+/, ''))}</h3>);
            i++;
        } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
            out.push(<hr key={key} />);
            i++;
        } else if (!line.trim()) i++;
        else {
            const body = [];
            for (; i < lines.length && lines[i].trim() && !/^\s*(```|\||#{1,6}\s)/.test(lines[i]) && !(body.length && ITEM.test(lines[i])); i++) body.push(lines[i]);
            if (!body.length) body.push(lines[i++]);
            out.push(<p key={key}>{body.map((l, n) => <Fragment key={n}>{n > 0 && <br />}{inline(l.replace(/^>\s?/, ''))}</Fragment>)}</p>);
        }
    }
    return out;
}

export default memo(({ text }) => <div className="markdown">{blocks(text || '')}</div>);
