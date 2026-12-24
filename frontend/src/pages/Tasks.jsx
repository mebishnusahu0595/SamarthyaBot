import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Confirm, useApp } from '../App';
import { api, socket } from '../api';

function repeat(t, minutes) {
    if (!minutes) return t('once');
    if (minutes === 1440) return t('daily');
    if (minutes === 10080) return t('weekly');
    return minutes % 60 ? t('everyMinutes', { n: minutes }) : t('everyHours', { n: minutes / 60 });
}

export default function Tasks() {
    const { user, t, showError, toast } = useApp();
    const [jobs, setJobs] = useState(null);
    const [alerts, setAlerts] = useState(window.Notification?.permission);
    const load = useCallback(() => api('/platform/jobs').then(r => setJobs(r.jobs)).catch(showError), [showError]);
    useEffect(() => { load(); socket.on('notification', load); return () => socket.off('notification', load); }, [load]);

    return (
        <>
            <header>
                <div className="grow"><h1>{t('tasks')}</h1><p className="soft">{t('tasksHelp')}</p></div>
                {alerts === 'default' && <button className="button" onClick={async () => setAlerts(await Notification.requestPermission())}>{t('desktopAlerts')}</button>}
            </header>
            {jobs?.length === 0 && <p className="empty">{t('noTasks')}</p>}
            {jobs?.length > 0 && (
                <ul className="list">{jobs.map(j => (
                    <li key={j._id}>
                        <div className="grow">
                            <div>{j.taskName}</div>
                            <div className="small soft">{t(j.kind === 'notify' ? 'reminder' : 'aiTask')}, {repeat(t, j.intervalMinutes)}, {t('next')}: {t.date(j.nextRunAt)}</div>
                            {j.kind === 'agent' && <div className="small soft">{j.prompt}</div>}
                        </div>
                        <Confirm icon={<Trash2 size={16} aria-hidden="true" />} label={t('delete')} onConfirm={() => api(`/platform/jobs/${j._id}`, { method: 'DELETE' }).then(load, showError)} />
                    </li>
                ))}</ul>
            )}
            {user.role === 'admin' && (
                <section style={{ marginTop: '2.5rem' }}>
                    <p className="soft" style={{ marginBottom: '0.6rem' }}>{t('stopAllHelp')}</p>
                    <Confirm label={t('stopAll')} className="danger" question={t('stopAllConfirm')} onConfirm={() => api('/platform/emergency-stop', { method: 'POST' }).then(() => { toast(t('allStopped')); load(); }, showError)} />
                </section>
            )}
        </>
    );
}
