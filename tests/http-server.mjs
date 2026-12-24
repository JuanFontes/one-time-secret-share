import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { client } from './http-client.mjs';

const candidate = process.env.SECRET_SHARE_BINARY || 'target/debug/secret-share';

export async function workspace(t) {
    const root = await mkdtemp(join(tmpdir(), 'secret-share-http-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    return join(root, 'state');
}

// In proxy mode the startup line reports only the public origin, not the bound port.
async function loopbackPort() {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    return port;
}

export async function serve(dir, run, { binary = candidate, env = {} } = {}) {
    const origin = env.PUBLIC_ORIGIN || undefined;
    let port = origin ? await loopbackPort() : 0;
    const args = ['serve', '--bind', '127.0.0.1', '--port', String(port), '--data-dir', dir];
    const child = spawn(resolve(binary), args, {
        cwd: dirname(dir),
        env: { PATH: process.env.PATH, ...env },
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    const exited = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    try {
        const [line] = await Promise.race([
            once(lines, 'line', { signal: AbortSignal.timeout(5000) }),
            exited.then(([code]) => assert.fail(`Server exited during startup (${code})`)),
        ]);
        if (origin) {
            assert.ok(line.endsWith(` ${origin}`), 'Expected the public origin on startup');
        } else {
            const match = line.match(/http:\/\/127\.0\.0\.1:(\d+)$/);
            assert.ok(match, 'Expected a loopback address on startup');
            port = Number(match[1]);
        }
        return await run(client(port, origin));
    } finally {
        lines.close();
        child.kill();
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000).unref();
        await exited;
        clearTimeout(timer);
    }
}
