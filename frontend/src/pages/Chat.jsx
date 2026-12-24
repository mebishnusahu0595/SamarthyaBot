import { useEffect, useRef, useState } from 'react';
import { ArrowUp, FileText, Mic, Paperclip, Square, X } from 'lucide-react';
import { useApp } from '../App';
import { api, fileUrl, isImage, readFile, socket } from '../api';
import { go } from '../router';
import Markdown from '../Markdown';

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;

function Steps({ calls }) {
    const { t } = useApp();
    if (!calls?.length) return null;
    return (
        <details className="steps">
            <summary>{calls.length === 1 ? t('oneStep') : t('steps', { n: calls.length })}: {[...new Set(calls.map(c => t.tool(c.toolName)))].slice(0, 4).join(', ')}</summary>
            <ol>{calls.map((c, i) => (
                <li key={i}>
                    {t.tool(c.toolName)}{c.status === 'failed' && <span className="bad"> ({t('stepFailed')})</span>}{c.status === 'blocked' && <span className="bad"> ({t('stepBlocked')})</span>}
                    <pre>{[Object.keys(c.arguments || {}).length > 0 && JSON.stringify(c.arguments, null, 1), c.result].filter(Boolean).join('\n\n')}</pre>
                </li>
            ))}</ol>
        </details>
    );
}

function Attachments({ files }) {
    if (!files?.length) return null;
    return (
        <div className="pictures">{files.map(f => isImage(f)
            ? <a key={f} href={fileUrl(f, true)} target="_blank" rel="noreferrer"><img src={fileUrl(f, true)} alt={f} loading="lazy" /></a>
            : <a key={f} className="chip" href={fileUrl(f)}><FileText size={14} aria-hidden="true" /> {f}</a>)}
        </div>
    );
}

function Approval({ items, onAnswer }) {
    const { t } = useApp();
    return (
        <div className="ask" role="alertdialog" aria-label={t('permissionNeeded')}>
            <h3>{items.length ? t('permissionNeeded') : t('continueQuestion')}</h3>
            {items.map((a, i) => <div key={i}><p>{t.tool(a.tool)}</p>{a.detail && <pre>{a.detail}</pre>}</div>)}
            <div className="row wrap">
                <button className="button primary" onClick={() => onAnswer('/approve')}>{items.length ? t('allowOnce') : t('continue')}</button>
                {items.some(a => a.canAlways) && <button className="button" onClick={() => onAnswer('/approve always')}>{t('allowAlways')}</button>}
                <button className="button" onClick={() => onAnswer('/deny')}>{items.length ? t('dontAllow') : t('stop')}</button>
            </div>
        </div>
    );
}

export default function Chat({ id }) {
    const { user, t, showError, loadChats } = useApp();
    const [messages, setMessages] = useState([]);
    const [approval, setApproval] = useState(null);
    const [busy, setBusy] = useState(false);
    const [live, setLive] = useState(null); // { tool, output }
    const [text, setText] = useState('');
    const [files, setFiles] = useState([]);
    const [listening, setListening] = useState(false);
    const [aiReady, setAiReady] = useState(true);
    const current = useRef(null);  // conversation on screen
    const end = useRef(null);
    const input = useRef(null);
    const picker = useRef(null);
    const speech = useRef(null);

    useEffect(() => {
        input.current?.focus();
        if (id === current.current) return; // this chat was just created here
        current.current = id;
        setMessages([]); setApproval(null); setLive(null); setBusy(false);
        if (!id) { api('/platform/status').then(r => setAiReady(r.status.aiReady)).catch(() => { }); return; }
        api(`/chat/conversations/${id}`).then(r => {
            if (current.current !== id) return;
            setMessages(r.conversation.messages);
            setApproval(r.approval);
        }).catch(e => { showError(e); go('/', true); });
    }, [id, showError]);

    useEffect(() => {
        const progress = (e) => {
            if (current.current && e.conversationId !== current.current) return;
            if (e.type === 'tool') setLive({ tool: e.tool, output: '' });
            if (e.type === 'tool_done') setLive(null);
            if (e.type === 'output') setLive(l => l && { ...l, output: (l.output + e.text).slice(-3000) });
        };
        socket.on('progress', progress);
        return () => socket.off('progress', progress);
    }, []);

    useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages, approval, busy, live?.tool]);

    const send = async (value = text) => {
        const typed = value.trim();
        if (busy || (!typed && !files.length)) return;
        const answering = value.startsWith('/approve') || value === '/deny';
        const sentIn = current.current;
        setBusy(true);
        setApproval(null);
        try {
            const pictures = files.filter(f => f.image).map(f => f.data);
            const saved = [];
            for (const f of files.filter(x => !x.image)) saved.push((await api('/files/upload', { body: { filename: f.name, content: f.data, parentPath: 'inbox' } })).path);
            const message = [typed, ...saved.map(path => t('fileNote', { path }))].filter(Boolean).join('\n');
            if (!answering) setMessages(all => [...all, { role: 'user', content: message, pictures, createdAt: new Date() }]);
            setText(''); setFiles([]);
            const r = await api('/chat/message', { body: { message, images: pictures, conversationId: sentIn } });
            if (current.current !== sentIn) return loadChats(); // the user has moved to another chat
            setMessages(all => [...all, { ...r.message, createdAt: new Date() }]);
            setApproval(r.message.approval);
            if (r.command?.action === 'new_conversation') return go('/');
            if (!sentIn && r.conversationId) { current.current = r.conversationId; go(`/chat/${r.conversationId}`, true); loadChats(); }
        } catch (e) {
            showError(e);
            if (!answering) setText(typed); // nothing typed is lost
        } finally {
            if (current.current === sentIn || !sentIn) { setBusy(false); setLive(null); }
            input.current?.focus();
        }
    };

    const addFiles = async (list) => {
        const added = await Promise.all([...list].map(async f => ({ name: f.name, image: /^image\/(png|jpeg|webp|gif)$/.test(f.type), data: await readFile(f) })));
        setFiles(all => [...all, ...added]);
        input.current?.focus();
    };

    const listen = () => {
        if (listening) return speech.current.stop();
        const s = speech.current = new Speech();
        s.lang = user.language === 'english' ? 'en-IN' : 'hi-IN';
        s.interimResults = true;
        let heard = '';
        s.onresult = (e) => { heard = [...e.results].map(r => r[0].transcript).join(''); setText(heard); };
        s.onend = () => { setListening(false); if (heard.trim()) send(heard); };
        s.onerror = () => setListening(false);
        s.start();
        setListening(true);
    };

    return (
        <>
            <div className="thread" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); addFiles(e.dataTransfer.files); }}>
                <div>
                    {!messages.length && !id && (
                        <div className="welcome">
                            <div><h1>{t('welcome')}</h1><p className="soft">{t('welcomeHelp')}</p></div>
                            {!aiReady && <div className="notice"><div>{t('noAI')} <code>samarthya onboard</code></div></div>}
                            <ul>{['example1', 'example2', 'example3', 'example4'].map(k => <li key={k}><button onClick={() => { setText(t(k)); input.current?.focus(); }}>{t(k)}</button></li>)}</ul>
                        </div>
                    )}
                    {messages.map((m, i) => m.role === 'user' ? (
                        /^\/(approve|deny)/.test(m.content) ? null : <div key={i} className="msg user">{m.pictures?.length > 0 && <div className="pictures">{m.pictures.map((p, n) => <img key={n} src={p} alt="" />)}</div>}{m.content}</div>
                    ) : (
                        <div key={i} className="msg">
                            {m.sensitiveDataWarnings?.length > 0 && <p className="small soft">{t('aadhaarNote')}</p>}
                            <Steps calls={m.toolCalls} />
                            {!(approval && i === messages.length - 1) && <Markdown text={m.content} />}
                            <Attachments files={m.attachments} />
                            {!(approval && i === messages.length - 1) && <time dateTime={new Date(m.createdAt).toISOString()}>{t.time(m.createdAt)}</time>}
                        </div>
                    ))}
                    {approval && !busy && <Approval items={approval} onAnswer={send} />}
                    {busy && (
                        <div className="live" role="status">
                            <div className="row"><span className="dot" /> {live ? t.tool(live.tool) : t('thinking')}</div>
                            {live?.output && <pre>{live.output}</pre>}
                        </div>
                    )}
                    <div ref={end} />
                </div>
            </div>
            <div className="composer">
                <form onSubmit={e => { e.preventDefault(); send(); }}>
                    {files.length > 0 && <div className="chips">{files.map((f, i) => <span key={i} className="chip">{f.name}<button type="button" aria-label={t('delete')} onClick={() => setFiles(all => all.filter((_, n) => n !== i))}><X size={13} /></button></span>)}</div>}
                    <label className="hidden" htmlFor="message">{t('message')}</label>
                    <textarea id="message" ref={input} rows={1} value={text} placeholder={listening ? t('listening') : t('messagePlaceholder')} onChange={e => setText(e.target.value)}
                        onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
                    <div className="row">
                        <button type="button" className="button plain icon" onClick={() => picker.current.click()} title={t('attach')} aria-label={t('attach')}><Paperclip size={18} /></button>
                        <input ref={picker} type="file" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
                        {Speech && <button type="button" className={`button plain icon ${listening ? 'bad' : ''}`} onClick={listen} aria-pressed={listening} title={t('speak')} aria-label={t('speak')}><Mic size={18} /></button>}
                        <span className="grow" />
                        {busy
                            ? <button type="button" className="button icon" onClick={() => api('/chat/stop', { method: 'POST' }).catch(showError)} title={t('stop')} aria-label={t('stop')}><Square size={15} fill="currentColor" /></button>
                            : <button className="button primary icon" disabled={!text.trim() && !files.length} title={t('send')} aria-label={t('send')}><ArrowUp size={18} /></button>}
                    </div>
                </form>
            </div>
        </>
    );
}
