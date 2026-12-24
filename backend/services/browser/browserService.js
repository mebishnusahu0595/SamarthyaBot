/**
 * Browser automation.
 *
 * The AI reads the page as an accessibility tree in which every element has a
 * ref (e.g. [ref=e12]) and acts on those refs. It never has to guess a CSS
 * selector. Iframes and shadow DOM are included.
 */
const fs = require('fs');
const path = require('path');
const { HOME } = require('../../config/env');
const platform = require('../system/platform');
const sandbox = require('../security/sandboxService');

const MAX_SNAPSHOT = 16000;
const IDLE_CLOSE_MS = 10 * 60 * 1000;
// Clicking one of these spends money or destroys something, so it always needs the user's yes.
const RISKY_LABEL = /\b(pay|buy|purchase|order now|place (your )?order|checkout|subscribe|book now|confirm (and |& )?(pay|payment|booking|order|purchase)|delete|remove account|close account|transfer|withdraw|send money)\b|भुगतान|(ख|ख\u093C|\u0959)रीद|हटाए|डिलीट|ऑर्डर करें/i;

class BrowserService {
    constructor() { this.sessions = new Map(); }

    async session(userId) {
        const id = String(userId);
        let s = this.sessions.get(id);
        if (!s) {
            s = this.launch(id);
            this.sessions.set(id, s); // the promise is stored, so parallel calls share one browser
            s.catch(() => this.sessions.delete(id));
        }
        s = await s;
        clearTimeout(s.idle);
        s.idle = setTimeout(() => this.close(id), IDLE_CLOSE_MS);
        s.idle.unref();
        if (s.page.isClosed()) s.page = s.context.pages().at(-1) || await s.context.newPage();
        return s;
    }

    async launch(id) {
        const executablePath = platform.findBrowser();
        if (!executablePath) throw new Error('No Chrome, Edge, Brave or Chromium found. Install one, or set CHROME_PATH.');
        const { chromium } = require('playwright-core');
        const noDisplay = platform.isLinux && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
        const profile = path.join(HOME, 'browser', id.replace(/\W/g, '_')); // keeps logins between runs
        fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
        const context = await chromium.launchPersistentContext(profile, {
            executablePath,
            headless: process.env.BROWSER_HEADLESS ? process.env.BROWSER_HEADLESS === 'true' : noDisplay,
            // Chrome can't use its own sandbox as root (typical in containers).
            chromiumSandbox: !(process.getuid?.() === 0 || process.env.BROWSER_NO_SANDBOX === 'true'),
            viewport: null,
            acceptDownloads: false,
        });
        context.setDefaultTimeout(8000);
        const s = { context, page: context.pages()[0] || await context.newPage(), snapshot: '', notes: [] };
        const watch = (page) => page.on('dialog', d => { s.notes.push(`Dialog dismissed: "${d.message().slice(0, 200)}"`); d.dismiss().catch(() => { }); });
        watch(s.page);
        context.on('page', (page) => { watch(page); s.page = page; s.notes.push('A new tab opened; now working in it.'); });
        context.on('close', () => this.sessions.delete(id));
        return s;
    }

    async close(id) {
        const s = await Promise.resolve(this.sessions.get(String(id))).catch(() => null);
        this.sessions.delete(String(id));
        if (!s) return;
        clearTimeout(s.idle);
        await s.context.close().catch(() => { });
    }

    async closeAll() { await Promise.all([...this.sessions.keys()].map(id => this.close(id))); }

    async settle(page) {
        await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => { });
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => { }); // busy pages never go idle
    }

    async snapshot(s) {
        const url = s.page.url();
        if (/^https?:/.test(url)) {
            const check = await sandbox.validateUrl(url); // a click or redirect may have led somewhere private
            if (!check.allowed) { await s.page.goto('about:blank'); throw new Error(check.reason); }
        }
        let tree = await s.page.ariaSnapshot({ mode: 'ai', timeout: 15000 });
        // Never show what is in a password box.
        const secrets = (await Promise.all(s.page.frames().map(f => f.evaluate(() => [...document.querySelectorAll('input[type=password]')].map(i => i.value)).catch(() => [])))).flat().filter(Boolean);
        for (const v of secrets) tree = tree.replaceAll(v, '••••');
        s.snapshot = tree.replace(/(\/url: .{150}).+/g, '$1…');
        const notes = s.notes.splice(0).map(n => `${n}\n`).join('');
        const cut = s.snapshot.length > MAX_SNAPSHOT;
        return `${notes}Page: ${await s.page.title()}\nURL: ${url}\n\n${s.snapshot.slice(0, MAX_SNAPSHOT)}${cut ? `\n… (${s.snapshot.length - MAX_SNAPSHOT} more characters; use browser_read with "search" to find elements further down)` : ''}`;
    }

    async open(userId, url) {
        if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
        const check = await sandbox.validateUrl(url);
        if (!check.allowed) throw new Error(check.reason);
        const s = await this.session(userId);
        await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this.settle(s.page);
        return this.snapshot(s);
    }

    /** Runs actions in order and stops at the first one that fails. */
    async act(userId, actions) {
        const s = await this.session(userId);
        const log = [];
        let failed = null;
        for (const a of actions) {
            const label = this.labelOf(s, a.ref);
            try {
                await this.perform(s, a);
                log.push(`done: ${a.type}${label ? ` ${label}` : ''}`);
            } catch (e) {
                const reason = /aria-ref|not found|Timeout/i.test(e.message) ? 'the element is gone, hidden or covered. Use the refs from the new snapshot below' : e.message.split('\n')[0];
                failed = `failed: ${a.type} ${label || a.ref || ''}: ${reason}`;
                break;
            }
        }
        await this.settle(s.page);
        return { success: !failed, text: `${[...log, failed].filter(Boolean).join('\n')}\n\n${await this.snapshot(s)}` };
    }

    async perform(s, a) {
        const { page } = s;
        const el = a.ref ? page.locator(`aria-ref=${String(a.ref).replace(/[^\w]/g, '')}`) : null;
        const need = () => { if (!el) throw new Error('"ref" is required for this action'); return el; };
        switch (a.type) {
            case 'click': return need().click();
            case 'type': await need().fill(String(a.text ?? '')); if (a.submit) await el.press('Enter'); return;
            case 'select': return need().selectOption(String(a.text));
            case 'check': return need().check();
            case 'uncheck': return need().uncheck();
            case 'hover': return need().hover();
            case 'press': return el ? el.press(a.text) : page.keyboard.press(a.text);
            case 'scroll': return page.mouse.wheel(0, a.text === 'up' ? -900 : 900);
            case 'back': return page.goBack({ waitUntil: 'domcontentloaded' });
            case 'wait': return a.text && isNaN(a.text) ? page.getByText(a.text).first().waitFor({ timeout: 20000 }) : page.waitForTimeout(Math.min(Number(a.text) || 1000, 15000));
            default: throw new Error(`Unknown action "${a.type}"`);
        }
    }

    labelOf(s, ref) {
        const line = ref && s.snapshot.split('\n').find(l => l.includes(`[ref=${ref}]`));
        return line ? line.trim().replace(/^- /, '').replace(/\s*\[(ref|cursor)=[^\]]*\]/g, '').slice(0, 90) : '';
    }

    /** True when an action would click something like "Pay now" or "Delete account". */
    async isRisky(userId, actions) {
        const s = await Promise.resolve(this.sessions.get(String(userId))).catch(() => null);
        return !!s && (actions || []).some(a => /^(click|press)$/.test(a.type) && RISKY_LABEL.test(this.labelOf(s, a.ref)));
    }

    async read(userId, { search, offset = 0 } = {}) {
        const s = await this.session(userId);
        if (search) {
            await this.snapshot(s);
            const lines = s.snapshot.split('\n').filter(l => l.toLowerCase().includes(search.toLowerCase()));
            return lines.length ? lines.slice(0, 60).join('\n').slice(0, 12000) : `Nothing on the page matches "${search}".`;
        }
        await this.snapshot(s); // also checks the address
        const text = await s.page.evaluate(() => (document.querySelector('main, article, [role=main]') || document.body).innerText);
        const start = Number(offset) || 0;
        const more = text.length - start - 12000;
        return `${s.page.url()}\n\n${text.slice(start, start + 12000)}${more > 0 ? `\n… (${more} more characters; continue with offset ${start + 12000})` : ''}`;
    }

    async screenshot(userId, file) {
        const s = await this.session(userId);
        await this.snapshot(s);
        await s.page.screenshot({ path: file });
        return s.page.url();
    }
}

module.exports = new BrowserService();
