import { useSyncExternalStore } from 'react';

const subscribe = (fn) => { addEventListener('popstate', fn); return () => removeEventListener('popstate', fn); };

export function go(path, replace) {
    history[replace ? 'replaceState' : 'pushState'](null, '', path);
    dispatchEvent(new PopStateEvent('popstate'));
}

/** The current address as parts: /settings/team -> ['settings', 'team'] */
export function usePath() {
    return useSyncExternalStore(subscribe, () => location.pathname).split('/').filter(Boolean);
}

/** Props for a normal link that changes the page without loading it again. */
export const link = (path, then) => ({
    href: path,
    onClick: (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; // new tab or window
        e.preventDefault();
        go(path);
        then?.();
    },
});
