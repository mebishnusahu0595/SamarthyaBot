import { io } from 'socket.io-client';

/** Calls the server. Throws an Error with the server's own message and the HTTP status. */
export async function api(path, { method, body } = {}) {
    let res;
    try {
        res = await fetch(`/api${path}`, { method: method || (body ? 'POST' : 'GET'), headers: body && { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    } catch { throw Object.assign(new Error('offline'), { status: 0 }); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.message || res.statusText), { status: res.status });
    return data;
}

export const fileUrl = (path, inline) => `/api/files/download?path=${encodeURIComponent(path)}${inline ? '&inline=1' : ''}`;
export const isImage = (path) => /\.(png|jpe?g|gif|webp)$/i.test(path);

export const readFile = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
});

/** Live events from the server: progress, message, notification, signed_out. */
export const socket = io({ autoConnect: false });
