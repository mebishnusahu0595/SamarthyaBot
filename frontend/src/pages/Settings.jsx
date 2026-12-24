import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../App';
import { api } from '../api';
import { go, link } from '../router';

const ROLES = { admin: 'roleAdmin', member: 'roleMember', viewer: 'roleViewer' };

function Choices({ name, value, options, onChange }) {
    return (
        <div className="choices" role="radiogroup">{options.map(([v, label, help]) => (
            <label key={v}><input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} /><span><span lang={v === 'hindi' ? 'hi' : undefined}>{label}</span>{help && <span className="small soft"><br />{help}</span>}</span></label>
        ))}</div>
    );
}

function CopyText({ text }) {
    const { t } = useApp();
    const [copied, setCopied] = useState(false);
    return (
        <div className="row wrap"><code className="grow" style={{ padding: '0.5rem 0.65rem' }}>{text}</code>
            {navigator.clipboard && <button className="button" onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true))}>{t(copied ? 'copied' : 'copy')}</button>}
        </div>
    );
}

function General() {
    const { user, saveUser, t, showError } = useApp();
    const [saved, setSaved] = useState(false);
    const save = (changes) => saveUser(changes).then(() => { setSaved(true); setTimeout(() => setSaved(false), 2000); }, showError);
    const onBlur = (e) => { const { name, value } = e.target; if (value.trim() !== user[name] && (value.trim() || name === 'city')) save({ [name]: value.trim() }); };
    return (
        <>
            <section>
                <h2>{t('language')}</h2>
                <Choices name="language" value={user.language} onChange={language => save({ language })} options={[['english', 'English', t('langEnglishHelp')], ['hindi', 'हिन्दी', t('langHindiHelp')], ['hinglish', t('langAuto'), t('langAutoHelp')]]} />
            </section>
            <section style={{ display: 'grid', gap: '1rem', maxWidth: '24rem' }}>
                <label className="field">{t('yourName')}<input name="name" defaultValue={user.name} onBlur={onBlur} autoComplete="name" /></label>
                <label className="field"><span>{t('city')} <span className="small soft">{t('cityHelp')}</span></span><input name="city" defaultValue={user.city} onBlur={onBlur} /></label>
            </section>
            <section>
                <h2>{t('toolPack')}</h2><p className="soft">{t('toolPackHelp')}</p>
                <Choices name="pack" value={user.activePack} onChange={activePack => save({ activePack })} options={[['personal', t('packPersonal')], ['student', t('packStudent')], ['business', t('packBusiness')], ['developer', t('packDeveloper')]]} />
            </section>
            <p role="status" className="good" style={{ minHeight: '1.6em', marginTop: '0.75rem' }}>{saved && t('saved')}</p>
        </>
    );
}

function Permissions() {
    const { user, saveUser, t, showError } = useApp();
    return (
        <>
            <p className="soft" style={{ marginBottom: '1rem', maxWidth: '65ch' }}>{t('permissionsHelp')}</p>
            <ul className="list">{user.permissions.map(p => (
                <li key={p.key}>
                    <label htmlFor={p.key} className="grow">{t(p.key)}</label>
                    {p.available
                        ? <select id={p.key} value={p.value} onChange={e => saveUser({ permissions: { [p.key]: e.target.value } }).catch(showError)}><option value="ask">{t('permAsk')}</option><option value="allow_always">{t('permAlways')}</option><option value="never">{t('permNever')}</option></select>
                        : <span className="soft">{t('permUnavailable')}</span>}
                </li>
            ))}</ul>
        </>
    );
}

function Apps() {
    const { t, showError } = useApp();
    const [channels, setChannels] = useState(null);
    const [code, setCode] = useState(null);
    const load = useCallback(() => api('/channels').then(r => setChannels(r.channels)).catch(showError), [showError]);
    useEffect(() => { load(); const timer = setInterval(load, 4000); return () => clearInterval(timer); }, [load]);
    return (
        <>
            <p className="soft" style={{ marginBottom: '1rem' }}>{t('appsHelp')}</p>
            <ul className="list">{channels?.map(c => (
                <li key={c.id}>
                    <span className={`dot ${c.links.length && c.connected ? 'good' : c.configured && !c.connected ? 'bad' : ''}`} />
                    <div className="grow">{c.name} {c.connected && c.detail && <span className="small soft">{c.detail}</span>}
                        <div className="small soft">{!c.configured ? t('notSetUp', { command: `samarthya ${c.id}` }) : !c.connected ? `${t('appError')}${c.detail ? `: ${c.detail}` : ''}` : c.links.length ? t('connected') : t('ready')}</div>
                    </div>
                    {c.links.length > 0 && <button className="button" onClick={() => api(`/channels/${c.id}`, { method: 'DELETE' }).then(load, showError)}>{t('disconnect')}</button>}
                </li>
            ))}</ul>
            {channels?.some(c => c.connected) && (
                <div style={{ marginTop: '1.25rem', display: 'grid', gap: '0.6rem', justifyItems: 'start' }}>
                    {code ? <><p>{t('linkSteps', { n: code.minutes })}</p><CopyText text={`link ${code.code}`} /></>
                        : <button className="button primary" onClick={() => api('/channels/link-code', { method: 'POST' }).then(setCode, showError)}>{t('connectMine')}</button>}
                </div>
            )}
        </>
    );
}

function Team() {
    const { t, showError } = useApp();
    const [data, setData] = useState(null);
    const [signIn, setSignIn] = useState(null);
    const load = useCallback(() => api('/users').then(setData).catch(showError), [showError]);
    useEffect(() => { load(); }, [load]);
    const update = (id, body) => api(`/users/${id}`, { method: 'PATCH', body }).then(load, showError);
    const show = (name, token) => setSignIn({ name, url: `${location.origin}/#token=${token}` });
    const add = (e) => {
        e.preventDefault();
        const form = e.target;
        const { name, role } = Object.fromEntries(new FormData(form));
        api('/users', { body: { name, role } }).then(r => { show(name, r.token); form.reset(); load(); }, showError);
    };
    if (!data) return null;
    return (
        <>
            <p className="soft" style={{ marginBottom: '1rem' }}>{t('teamHelp')}</p>
            <form className="row wrap" onSubmit={add} style={{ alignItems: 'end', marginBottom: '1.25rem' }}>
                <label className="field">{t('personName')}<input name="name" required maxLength={80} /></label>
                <label className="field">{t('role')}<select name="role" defaultValue="member">{Object.entries(ROLES).map(([r, k]) => <option key={r} value={r}>{t(k)}</option>)}</select></label>
                <button className="button primary">{t('addPerson')}</button>
            </form>
            {signIn && (
                <div className="notice" style={{ marginBottom: '1.25rem' }}><div className="grow" style={{ display: 'grid', gap: '0.5rem' }}>
                    <p>{t('signInLink', { name: signIn.name })}</p><CopyText text={signIn.url} />
                    {/^(localhost|127\.)/.test(location.hostname) && <p className="small">{t('signInLinkLocal')}</p>}
                </div></div>
            )}
            <ul className="list">{data.users.map(u => (
                <li key={u.id} style={{ flexWrap: 'wrap' }}>
                    <div className="grow" style={{ minWidth: '14rem' }}>{u.name} {!u.isActive && <span className="small bad">{t('blocked')}</span>}
                        <div className="small soft">{u.isOwner ? t('owner') : t(`${ROLES[u.role]}Help`)}</div>
                    </div>
                    {!u.isOwner && <>
                        <select aria-label={`${t('role')}: ${u.name}`} value={u.role} onChange={e => update(u.id, { role: e.target.value })}>{Object.entries(ROLES).map(([r, k]) => <option key={r} value={r}>{t(k)}</option>)}</select>
                        <button className="button" onClick={() => api(`/users/${u.id}/token`, { method: 'POST' }).then(r => show(u.name, r.token), showError)}>{t('newLink')}</button>
                        <button className="button" onClick={() => update(u.id, { isActive: !u.isActive })}>{t(u.isActive ? 'block' : 'unblock')}</button>
                        {u.role === 'member' && (
                            <fieldset style={{ border: 0, padding: 0, width: '100%' }} className="row wrap small"><legend className="soft" style={{ float: 'inline-start', padding: 0, marginInlineEnd: '0.75rem' }}>{t('extraRights')}</legend>
                                {data.permissions.filter(p => !data.roles.member.allows.includes(p.key)).map(p => (
                                    <label key={p.key} className="row"><input type="checkbox" checked={u.grants.includes(p.key)} onChange={e => update(u.id, { grants: e.target.checked ? [...u.grants, p.key] : u.grants.filter(g => g !== p.key) })} />{t(p.key)}</label>
                                ))}
                            </fieldset>
                        )}
                    </>}
                </li>
            ))}</ul>
        </>
    );
}

function System() {
    const { t, version, showError } = useApp();
    const [s, setStatus] = useState(null);
    const [tools, setTools] = useState([]);
    const [engine, setEngine] = useState(null);
    useEffect(() => {
        api('/platform/status').then(r => setStatus(r.status)).catch(showError);
        api('/tools').then(r => setTools(r.tools)).catch(showError);
        api('/knowledge').then(r => setEngine(r.engine)).catch(() => { });
    }, [showError]);
    if (!s) return null;
    const minutes = Math.round(s.uptime / 60);
    return (
        <>
            {!s.aiReady && <div className="notice" style={{ marginBottom: '1.25rem' }}><div>{t('noAI')} <code>samarthya onboard</code></div></div>}
            <dl className="facts">
                <dt>{t('version')}</dt><dd>{version}</dd>
                <dt>{t('ai')}</dt><dd>{s.provider}, {s.model}</dd>
                <dt>{t('documentSearch')}</dt><dd>{engine || t('keywordOnly')}</dd>
                <dt>{t('voiceNotes')}</dt><dd>{t(s.voice ? 'on' : 'off')}</dd>
                <dt>{t('email')}</dt><dd>{s.email ? t('on') : t('notSetUp', { command: 'samarthya email' })}</dd>
                <dt>{t('mcpServers')}</dt><dd>{Object.entries(s.mcp).map(([k, v]) => `${k}: ${v}`).join(', ') || t('none')}</dd>
                <dt>{t('running')}</dt><dd>{minutes < 60 ? t('minutes', { n: minutes }) : t('hours', { n: Math.round(minutes / 60) })}</dd>
                <dt>{t('computer')}</dt><dd>{s.osName}</dd>
            </dl>
            <section style={{ marginTop: '2rem' }}>
                <h2>{t('allTools', { n: tools.length })}</h2>
                <ul className="list" style={{ marginTop: '0.5rem' }}>{tools.map(x => <li key={x.name}><span className="grow">{t.tool(x.name)}</span><code>{x.name}</code></li>)}</ul>
            </section>
        </>
    );
}

export default function Settings({ tab = 'general' }) {
    const { user, t, setUser } = useApp();
    const tabs = { general: General, permissions: Permissions, apps: Apps, ...(user.role === 'admin' && { team: Team }), system: System };
    const Tab = tabs[tab] || General;
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    return (
        <>
            <header style={{ marginBottom: '0.75rem' }}>
                <h1 className="grow">{t('settings')}</h1>
                {!local && <button className="button" onClick={() => api('/auth/logout', { method: 'POST' }).finally(() => { setUser(null); go('/', true); location.reload(); })}>{t('signOut')}</button>}
            </header>
            <nav className="tabs">{Object.keys(tabs).map(k => <a key={k} {...link(`/settings/${k}`)} aria-current={Tab === tabs[k] ? 'page' : undefined}>{t(k)}</a>)}</nav>
            <Tab />
        </>
    );
}
