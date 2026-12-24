import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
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

export async function serve(dir, run, { binary = candidate, env = {} } = {}) {
    const args = ['serve', '--bind', '127.0.0.1', '--port', '0', '--data-dir', dir];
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
        const match = line.match(/http:\/\/127\.0\.0\.1:(\d+)$/);
        assert.ok(match, 'Expected a loopback address on startup');
        return await run(client(Number(match[1])));
    } finally {
        lines.close();
        child.kill();
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000).unref();
        await exited;
        clearTimeout(timer);
    }
}
