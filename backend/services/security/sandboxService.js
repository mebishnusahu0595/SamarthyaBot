/**
 * Limits on what tools can touch: files, shell commands and network addresses.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const dns = require('dns').promises;
const { WORKSPACE, HOME } = require('../../config/env');

// Refused even after the user approves: these destroy the machine.
const BLOCKED_COMMANDS = /^(sudo\s+)?(rm\s+(-\S+\s+)*-[a-z]*[rf]|rmdir\s+\/s|mkfs|dd\b.*\bof=\/dev|fdisk|shutdown|reboot|poweroff|halt|init\s+[06]|killall\s+-9|chmod\s+-R\s+777|chown\s+-R\s+\S+\s+\/|del\s+\/|rd\s+\/s|format\s+[a-z]:|diskpart|vssadmin\s+delete)/i;
const BLOCKED_ANYWHERE = [
    /:\(\)\s*\{\s*:\|:&\s*\}\s*;/,                       // fork bomb
    /(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i, // remote script piped to a shell
    /(iwr|invoke-webrequest|curl)\b[^|;&]*\|\s*(iex|invoke-expression)/i,
    />\s*\/dev\/(sd|nvme|hd|disk)/i,
    /\brm\b[^;&|]*--no-preserve-root/i,
];

const PRIVATE = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]
    .forEach(([a, p]) => PRIVATE.addSubnet(a, p, 'ipv4'));
[['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]].forEach(([a, p]) => PRIVATE.addSubnet(a, p, 'ipv6'));

const isInside = (child, parent) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Resolves symlinks in the part of the path that exists. */
function realPath(p) {
    let head = path.resolve(p);
    const tail = [];
    for (let hops = 0; hops < 200; hops++) {
        try { return path.join(fs.realpathSync(head), ...tail); } catch { /* missing or dangling */ }
        let link = null;
        try { link = fs.readlinkSync(head); } catch { /* not a symlink */ }
        if (link) { head = path.resolve(path.dirname(head), link); continue; } // dangling: a write would follow it
        const parent = path.dirname(head);
        if (parent === head) break;
        tail.unshift(path.basename(head));
        head = parent;
    }
    return path.join(head, ...tail);
}

function isPrivateAddress(ip) {
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    const addr = mapped ? mapped[1] : ip;
    return PRIVATE.check(addr, net.isIPv6(addr) ? 'ipv6' : 'ipv4');
}

class SandboxService {
    constructor() {
        this.enabled = process.env.RESTRICT_TO_WORKSPACE !== 'false';
        this.allowPrivateNetwork = process.env.ALLOW_PRIVATE_NETWORK === 'true';
        this.workspace = WORKSPACE;
    }

    /** @returns {{ allowed: boolean, reason?: string }} */
    validatePath(filePath) {
        const target = realPath(filePath);
        const root = realPath(this.workspace);
        // Off limits even with the sandbox off: secrets, and files that would run or steer the bot later.
        if (isInside(target, realPath(HOME))) return { allowed: false, reason: 'The SamarthyaBot config folder is private.' };
        if (isInside(target, path.join(root, 'plugins')) || target === path.join(root, 'HEARTBEAT.md')) {
            return { allowed: false, reason: 'Plugins and HEARTBEAT.md can only be changed by you, not by the AI.' };
        }
        if (!this.enabled || isInside(target, root)) return { allowed: true };
        return { allowed: false, reason: `"${filePath}" is outside the workspace (${this.workspace}).` };
    }

    /**
     * A guard rail, not a jail: shell text can't be fully analysed, which is why
     * commands also need the user's permission.
     */
    validateCommand(command, { cwd = this.workspace, remote = false } = {}) {
        if (!command || typeof command !== 'string') return { allowed: false, reason: 'No command given.' };
        const segments = command.split(/&&|\|\||[;\n\r&|()`]/).map(s => s.trim()).filter(Boolean);
        const bad = segments.find(s => BLOCKED_COMMANDS.test(s)) || (BLOCKED_ANYWHERE.some(p => p.test(command)) && command);
        if (bad) return { allowed: false, reason: `Blocked, this could destroy data: "${bad.slice(0, 80)}"` };
        if (remote || !this.enabled) return { allowed: true };

        const paths = [...command.matchAll(/(?:^|[\s"'=<>(,])((?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\/|[A-Za-z]:\\|(?:[^\s"'=<>(),;|&]*\/)?\.\.)[^\s"'<>;|&),]*)/g)].map(m => m[1]);
        for (const raw of paths) {
            if (/^\/(usr|bin|sbin|opt)\/|^\/dev\/(null|stdout|stderr)$/.test(raw)) continue;
            if (os.platform() === 'win32' && /^\/[a-z?]{1,3}$/i.test(raw)) continue; // a cmd.exe switch such as /b
            const p = raw.replace(/^(~|\$HOME|\$\{HOME\}|%USERPROFILE%)/, os.homedir());
            const check = this.validatePath(path.resolve(cwd, p));
            if (!check.allowed) return { allowed: false, reason: `${check.reason} Set RESTRICT_TO_WORKSPACE=false to allow this.` };
        }
        return { allowed: true };
    }

    /** Only public http(s) addresses, so a web page can't steer the bot into your home network. */
    async validateUrl(url) {
        let u;
        try { u = new URL(url); } catch { return { allowed: false, reason: `Not a valid URL: ${url}` }; }
        if (!/^https?:$/.test(u.protocol)) return { allowed: false, reason: 'Only http:// and https:// addresses are allowed.' };
        if (this.allowPrivateNetwork) return { allowed: true };
        const host = u.hostname.replace(/^\[|\]$/g, '');
        let addresses;
        try { addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map(a => a.address); } catch { return { allowed: false, reason: `Cannot find the site "${host}".` }; }
        // ponytail: fetch resolves the name again, so a rebinding DNS server could still slip through; pin the address if that matters.
        if (addresses.some(isPrivateAddress)) return { allowed: false, reason: `${host} is a private network address. Set ALLOW_PRIVATE_NETWORK=true to allow it.` };
        return { allowed: true };
    }

    /** fetch() that checks every redirect hop and always times out. */
    async safeFetch(url, { timeout = 20000, ...opts } = {}) {
        const signal = AbortSignal.timeout(timeout);
        const readOnly = !opts.method || /^(GET|HEAD)$/i.test(opts.method);
        for (let hop = 0; hop < 6; hop++) {
            const check = await this.validateUrl(url);
            if (!check.allowed) throw new Error(check.reason);
            const res = await fetch(url, { ...opts, redirect: 'manual', signal });
            const location = res.headers.get('location');
            if (!(res.status >= 300 && res.status < 400 && location && readOnly)) return res;
            const next = new URL(location, url);
            if (next.origin !== new URL(url).origin) opts = { ...opts, headers: undefined }; // don't leak auth headers
            url = next.href;
        }
        throw new Error('Too many redirects.');
    }

    /** isInside() after resolving symlinks. */
    isWithin(child, parent) { return isInside(realPath(child), realPath(parent)); }

    getStatus() {
        return { enabled: this.enabled, workspace: this.workspace };
    }
}

module.exports = new SandboxService();
