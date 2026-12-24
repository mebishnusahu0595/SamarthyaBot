import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Activity as ActivityIcon, CalendarClock, Folder, Menu, Plus, Settings as SettingsIcon, Trash2, X } from 'lucide-react';
import { api, socket } from './api';
import { go, link, usePath } from './router';
import { translator } from './i18n';
import Markdown from './Markdown';
import Chat from './pages/Chat';
import Tasks from './pages/Tasks';
import Files from './pages/Files';
import Activity from './pages/Activity';
import Settings from './pages/Settings';

const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

/** A delete button that asks once more before it acts. */
export function Confirm({ onConfirm, label, icon, className = '', question }) {
    const { t } = useApp();
    const [sure, setSure] = useState(false);
    useEffect(() => { if (sure) { const timer = setTimeout(() => setSure(false), 4000); return () => clearTimeout(timer); } }, [sure]);
    return sure
        ? <button type="button" className="button danger" onClick={() => { setSure(false); onConfirm(); }}>{question || t('confirmDelete')}</button>
        : <button type="button" className={`button ${icon ? 'plain icon' : ''} ${className}`} onClick={() => setSure(true)} title={label} aria-label={label}>{icon || label}</button>;
}

function SignIn({ t, onDone, offline }) {
    const [error, setError] = useState('');
    const submit = async (e) => {
        e.preventDefault();
        try { await api('/auth/login', { body: { token: new FormData(e.target).get('token') } }); onDone(); } catch (err) { setError(t.error(err)); }
    };
    return (
        <main className="signin">
            <div className="brand"><img src="/mark.png" alt="" /> SamarthyaBot</div>
            {offline ? <>
                <p>{t('offline')}</p>
                <button className="button primary" onClick={onDone}>{t('retry')}</button>
            </> : <>
                <p className="soft">{t('signInHelp')}</p>
                <form onSubmit={submit}>
                    <label className="field">{t('accessToken')}<input name="token" type="password" autoComplete="current-password" required autoFocus /></label>
                    {error && <p className="error" role="alert">{error}</p>}
                    <button className="button primary">{t('signIn')}</button>
                </form>
            </>}
        </main>
    );
}

export default function App() {
    const [user, setUser] = useState(null);
    const [state, setState] = useState('loading'); // loading, ready, signed-out, offline
    const [version, setVersion] = useState('');
    const [chats, setChats] = useState([]);
    const [toasts, setToasts] = useState([]);
    const [menu, setMenu] = useState(false);
    const [page, id] = usePath();
    const browserLanguage = navigator.language.startsWith('hi') ? 'hindi' : 'english';
    const t = translator(user?.language || browserLanguage);
    const tRef = useRef(t);
    tRef.current = t;

    const loadUser = useCallback(async () => {
        const token = location.hash.match(/^#token=(\w+)$/)?.[1]; // a sign-in link
        if (token) { history.replaceState(null, '', location.pathname); await api('/auth/login', { body: { token } }).catch(() => { }); }
        try {
            const r = await api('/auth/profile');
            setUser(r.user);
            setVersion(r.version);
            setState('ready');
        } catch (e) { setState(e.status === 401 ? 'signed-out' : 'offline'); }
    }, []);
    const loadChats = useCallback(() => api('/chat/conversations').then(r => setChats(r.conversations)).catch(() => { }), []);
    const saveUser = useCallback(async (changes) => { const r = await api('/auth/profile', { method: 'PUT', body: changes }); setUser(r.user); }, []);
    const toast = useCallback((text) => setToasts(all => [...all.slice(-3), { id: Math.random(), text }]), []);
    const showError = useCallback((e) => toast(tRef.current.error(e)), [toast]);

    useEffect(() => { loadUser(); }, [loadUser]);
    useEffect(() => { document.documentElement.lang = t.lang; }, [t.lang]);
    useEffect(() => {
        if (state !== 'ready') return;
        loadChats();
        const notify = ({ text }) => {
            toast(text);
            loadChats();
            if (window.Notification?.permission === 'granted') new Notification('SamarthyaBot', { body: text.replace(/[*`]/g, ''), icon: '/mark.png' });
        };
        const signedOut = () => { socket.disconnect(); loadUser(); };
        socket.on('notification', notify).on('message', loadChats).on('signed_out', signedOut).connect();
        return () => { socket.off('notification', notify).off('message', loadChats).off('signed_out', signedOut).disconnect(); };
    }, [state, loadChats, loadUser, toast]);

    if (state === 'loading') return null; // the server is on this computer, so this lasts a few milliseconds
    if (state !== 'ready') return <SignIn t={t} offline={state === 'offline'} onDone={loadUser} />;

    const closeMenu = () => setMenu(false);
    const remove = async (chatId) => {
        await api(`/chat/conversations/${chatId}`, { method: 'DELETE' }).catch(showError);
        if (id === chatId) go('/');
        loadChats();
    };
    const pages = [['tasks', CalendarClock], ['files', Folder], ['activity', ActivityIcon], ['settings', SettingsIcon]];
    const Page = { tasks: Tasks, files: Files, activity: Activity, settings: Settings }[page];

    return (
        <AppContext.Provider value={{ user, setUser, saveUser, t, version, toast, showError, loadChats }}>
            <div className="app">
                {menu && <button className="scrim" onClick={closeMenu} aria-label={t('close')} />}
                <aside className={`side ${menu ? 'open' : ''}`}>
                    <div className="brand"><img src="/mark.png" alt="" /> SamarthyaBot</div>
                    <a className="button primary" {...link('/', closeMenu)}><Plus size={16} aria-hidden="true" /> {t('newChat')}</a>
                    <nav className="nav">
                        {pages.map(([key, Icon]) => <a key={key} {...link(`/${key}`, closeMenu)} aria-current={page === key ? 'page' : undefined}><Icon size={17} aria-hidden="true" /> {t(key)}</a>)}
                    </nav>
                    <div className="chats">
                        {chats.length > 0 && <h2>{t('recent')}</h2>}
                        <ul>{chats.map(c => (
                            <li key={c._id}>
                                <a {...link(`/chat/${c._id}`, closeMenu)} aria-current={id === c._id ? 'page' : undefined}><span>{c.source === 'notifications' ? t('notifications') : c.title}</span></a>
                                <Confirm icon={<Trash2 size={15} aria-hidden="true" />} label={t('delete')} onConfirm={() => remove(c._id)} />
                            </li>
                        ))}</ul>
                    </div>
                    <div className="who row">
                        <span className="grow">{user.name}</span>
                        <div className="switch" role="group" aria-label={t('language')}>
                            <button lang="en" aria-pressed={t.lang === 'en'} onClick={() => saveUser({ language: 'english' }).catch(showError)}>English</button>
                            <button lang="hi" aria-pressed={t.lang === 'hi'} onClick={() => saveUser({ language: 'hindi' }).catch(showError)}>हिन्दी</button>
                        </div>
                    </div>
                </aside>
                <main className="main">
                    <div className="top"><button className="button plain icon" onClick={() => setMenu(true)} aria-label={t('menu')}><Menu size={20} /></button> SamarthyaBot</div>
                    {Page ? <div className="page"><div><Page tab={id} /></div></div> : <Chat id={page === 'chat' ? id : undefined} />}
                </main>
                <div className="toasts" role="status">
                    {toasts.map(({ id: key, text }) => (
                        <div key={key} className="toast">
                            <div className="grow"><Markdown text={text} /></div>
                            <button className="button plain icon" onClick={() => setToasts(all => all.filter(x => x.id !== key))} aria-label={t('close')}><X size={16} /></button>
                        </div>
                    ))}
                </div>
            </div>
        </AppContext.Provider>
    );
}
