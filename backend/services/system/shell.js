const { spawn, execFile } = require('child_process');
const platform = require('./platform');
const { readEnvFile } = require('../../config/env');

/** The environment for child processes, without API keys and tokens. */
function cleanEnv() {
    const ours = new Set(Object.keys(readEnvFile()));
    return Object.fromEntries(Object.entries(process.env).filter(([k]) => !ours.has(k) && !/KEY|TOKEN|SECRET|PASSWORD|PASSWD|MONGO|CREDENTIAL/i.test(k)));
}

/** Runs a shell command, streaming output. Kills the whole process tree on timeout or abort. */
function runShell(command, { cwd, timeout = 60000, onData, signal } = {}) {
    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(command, { cwd, env: cleanEnv(), shell: platform.getShell(), windowsHide: true, detached: !platform.isWindows, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        let stopped = '';
        const kill = (why) => {
            stopped = why;
            if (platform.isWindows) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => { });
            else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
        };
        const timer = setTimeout(() => kill(`timed out after ${timeout / 1000}s`), timeout);
        const onAbort = () => kill('stopped by user');
        signal?.addEventListener('abort', onAbort, { once: true });

        const collect = (d) => {
            const text = d.toString();
            output = (output + text).slice(-200000);
            onData?.(text);
        };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        const finish = (exitCode, extra = '') => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            resolve({ success: exitCode === 0 && !stopped, exitCode, output: (output + extra + (stopped ? `\n[${stopped}]` : '')).trim(), elapsed: Date.now() - started });
        };
        child.on('error', (e) => finish(-1, e.message));
        child.on('close', (code) => finish(code ?? -1));
    });
}

module.exports = { runShell, cleanEnv };
