import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, File, FileText, Folder, FolderPlus, Image, Trash2, Upload, X } from 'lucide-react';
import { Confirm, useApp } from '../App';
import { api, fileUrl, isImage, readFile } from '../api';

const size = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const NOTES = { knowledge: 'folderKnowledge', shared: 'folderShared', inbox: 'folderInbox' };

export default function Files() {
    const { user, t, showError } = useApp();
    const [path, setPath] = useState('');
    const [items, setItems] = useState(null);
    const [docs, setDocs] = useState(null);
    const [creating, setCreating] = useState(false);
    const [preview, setPreview] = useState(null);
    const picker = useRef(null);
    const dialog = useRef(null);
    const canWrite = user.role !== 'viewer' && (!/^shared(\/|$)/.test(path) || user.role === 'admin');
    const searchable = /^(knowledge|shared)(\/|$)/.test(path);

    const load = useCallback(() => {
        api(`/files/list?path=${encodeURIComponent(path)}`).then(r => setItems(r.items)).catch(showError);
        setDocs(null);
        if (searchable) api('/knowledge').then(setDocs).catch(showError);
    }, [path, searchable, showError]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { if (preview) dialog.current.showModal(); }, [preview]);

    const open = (item) => {
        if (item.type === 'folder') { setItems(null); return setPath(item.path); }
        if (isImage(item.name)) return setPreview(item);
        api(`/files/read?path=${encodeURIComponent(item.path)}`).then(r => setPreview({ ...item, content: r.content })).catch(showError);
    };
    const upload = async (list) => {
        try { for (const f of list) await api('/files/upload', { body: { filename: f.name, content: await readFile(f), parentPath: path } }); } catch (e) { showError(e); }
        load();
    };
    const parts = path.split('/').filter(Boolean);

    return (
        <div onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (canWrite) upload(e.dataTransfer.files); }}>
            <header>
                <h1 className="grow row wrap">
                    {parts.length ? <button className="button plain" onClick={() => setPath('')}>{t('myFiles')}</button> : t('files')}
                    {parts.map((p, i) => <span key={i} className="row"><span className="soft">/</span>{i === parts.length - 1 ? p : <button className="button plain" onClick={() => setPath(parts.slice(0, i + 1).join('/'))}>{p}</button>}</span>)}
                </h1>
                {canWrite && <>
                    <button className="button" onClick={() => setCreating(true)}><FolderPlus size={16} aria-hidden="true" /> {t('newFolder')}</button>
                    <button className="button primary" onClick={() => picker.current.click()}><Upload size={16} aria-hidden="true" /> {t('upload')}</button>
                    <input ref={picker} type="file" multiple hidden onChange={e => { upload(e.target.files); e.target.value = ''; }} />
                </>}
            </header>
            {searchable && (
                <div style={{ marginBottom: '1.25rem' }}>
                    <p className="soft">{t('knowledgeHelp')}</p>
                    <p className="small" role="status">{docs ? t('indexed', { n: docs.files.filter(f => f.shared === path.startsWith('shared')).length }) : t('indexing')}</p>
                    {docs?.problems.map(p => <p key={p.file} className="small bad">{t('unreadable')}: {p.file} ({p.reason})</p>)}
                </div>
            )}
            {creating && (
                <form className="row wrap" style={{ marginBottom: '1rem' }} onSubmit={e => {
                    e.preventDefault();
                    api('/files/mkdir', { body: { name: new FormData(e.target).get('name'), parentPath: path } }).then(() => { setCreating(false); load(); }, showError);
                }}>
                    <input name="name" aria-label={t('folderName')} placeholder={t('folderName')} required autoFocus />
                    <button className="button primary">{t('create')}</button>
                    <button type="button" className="button" onClick={() => setCreating(false)}>{t('cancel')}</button>
                </form>
            )}
            {items?.length === 0 && <p className="empty">{t('emptyFolder')}</p>}
            {items?.length > 0 && (
                <table className="files">
                    <thead><tr><th>{t('name')}</th><th>{t('size')}</th><th>{t('changed')}</th><th><span className="hidden">{t('delete')}</span></th></tr></thead>
                    <tbody>{items.map(item => {
                        const Icon = item.type === 'folder' ? Folder : isImage(item.name) ? Image : /^(txt|md|pdf|docx?|csv|xlsx?)$/.test(item.extension) ? FileText : File;
                        return (
                            <tr key={item.path}>
                                <td><button className="open" onClick={() => open(item)}><Icon size={18} className="soft" aria-hidden="true" /><span><span className="label">{item.name}</span>{!path && NOTES[item.name] && <span className="small soft"><br />{t(NOTES[item.name])}</span>}</span></button></td>
                                <td>{item.size === null ? '' : size(item.size)}</td>
                                <td>{item.modified ? t.date(item.modified) : ''}</td>
                                <td><div className="row" style={{ justifyContent: 'end' }}>
                                    {item.type === 'file' && <a className="button plain icon" href={fileUrl(item.path)} title={t('download')} aria-label={`${t('download')}: ${item.name}`}><Download size={16} /></a>}
                                    {canWrite && !item.shared && <Confirm icon={<Trash2 size={16} aria-hidden="true" />} label={`${t('delete')}: ${item.name}`} onConfirm={() => api(`/files/delete?path=${encodeURIComponent(item.path)}`, { method: 'DELETE' }).then(load, showError)} />}
                                </div></td>
                            </tr>
                        );
                    })}</tbody>
                </table>
            )}
            {preview && (
                <dialog ref={dialog} onClose={() => setPreview(null)} onClick={e => e.target === dialog.current && dialog.current.close()}>
                    <div className="row" style={{ marginBottom: '0.75rem' }}>
                        <h2 className="grow">{preview.name}</h2>
                        <a className="button" href={fileUrl(preview.path)}>{t('download')}</a>
                        <button className="button plain icon" onClick={() => dialog.current.close()} aria-label={t('close')}><X size={18} /></button>
                    </div>
                    {preview.content === undefined ? <img src={fileUrl(preview.path, true)} alt={preview.name} /> : <pre>{preview.content}</pre>}
                </dialog>
            )}
        </div>
    );
}
