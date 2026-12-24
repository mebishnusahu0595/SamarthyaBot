import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../App';
import { api } from '../api';

const STATUS = { success: ['statusSuccess', 'good'], failed: ['statusFailed', 'bad'], blocked: ['statusBlocked', 'bad'], rolled_back: ['statusUndone', 'soft'] };
const summary = (input) => Object.values(input || {}).map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' ').slice(0, 160);

export default function Activity() {
    const { user, t, showError } = useApp();
    const [status, setStatus] = useState('');
    const [data, setData] = useState(null);
    const load = useCallback((page = 1) => api(`/audit/logs?page=${page}${status && `&status=${status}`}`)
        .then(r => setData(old => ({ logs: page > 1 ? [...old.logs, ...r.logs] : r.logs, page, pages: r.pagination.pages }))).catch(showError), [status, showError]);
    useEffect(() => { load(); }, [load]);

    return (
        <>
            <header><div><h1>{t('activity')}</h1><p className="soft">{t('activityHelp')}</p></div></header>
            <div className="switch" role="group" style={{ marginBottom: '1rem' }}>
                {[['', 'showAll'], ['failed', 'showProblems'], ['blocked', 'showBlocked']].map(([value, key]) => <button key={key} aria-pressed={status === value} onClick={() => setStatus(value)}>{t(key)}</button>)}
            </div>
            {data?.logs.length === 0 && <p className="empty">{t('noActivity')}</p>}
            {data?.logs.length > 0 && (
                <ul className="list activity">{data.logs.map(log => {
                    const [label, tone] = STATUS[log.status] || STATUS.success;
                    return (
                        <li key={log._id}>
                            <details>
                                <summary>
                                    <span className="label">{t.tool(log.action)}</span>
                                    <span className="detail small soft">{summary(log.details?.input)}</span>
                                    {user.role === 'admin' && log.userId?.name && log.userId._id !== user.id && <span className="small soft">{log.userId.name}</span>}
                                    <span className={`small ${tone}`}>{t(label)}</span>
                                    <time className="small soft" dateTime={log.createdAt}>{t.date(log.createdAt)}</time>
                                </summary>
                                <div style={{ marginTop: '0.75rem' }}>
                                    <p className="small soft">{t('input')}</p><pre>{JSON.stringify(log.details?.input ?? {}, null, 2)}</pre>
                                    <p className="small soft">{t('result')}</p><pre>{log.details?.output || t('none')}</pre>
                                </div>
                            </details>
                            {log.canRollback && user.role !== 'viewer' && <button className="button" onClick={() => api(`/audit/rollback/${log._id}`, { method: 'POST' }).then(() => load(), showError)}>{t('undo')}</button>}
                        </li>
                    );
                })}</ul>
            )}
            {data && data.page < data.pages && <button className="button" style={{ marginTop: '1rem' }} onClick={() => load(data.page + 1)}>{t('more')}</button>}
        </>
    );
}
