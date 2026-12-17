import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { client, field } from './http-client.mjs';

const binary = resolve(process.env.SECRET_SHARE_BINARY || 'target/debug/secret-share');

async function workspace(t) {
    const root = await mkdtemp(join(tmpdir(), 'secret-share-http-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    return join(root, 'state');
}

async function serve(dir, run, env = {}) {
    const args = ['serve', '--bind', '127.0.0.1', '--port', '0', '--data-dir', dir];
    const child = spawn(binary, args, {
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

test('the server checks the Host header and serves only public assets', async t => {
    await serve(await workspace(t), async ({ request }) => {
        assert.equal((await request('/healthz')).status, 200);
        assert.equal((await request('/', { headers: { host: 'foreign.example' } })).status, 400);
        assert.equal((await request('/static/styles.css')).status, 200);
        assert.equal((await request('/static/secret.key')).status, 404);
        assert.equal((await request('/static/secrets.db')).status, 404);
    });
});

test('a private key and a one-time link survive restart', async t => {
    const dir = await workspace(t);
    const { path } = await serve(dir, app => app.create('survives restart'));
    if (process.platform !== 'win32') {
        assert.equal((await stat(dir)).mode & 0o077, 0);
        assert.equal((await stat(join(dir, 'secret.key'))).mode & 0o077, 0);
    }
    await serve(dir, async ({ form, post }) => {
        const result = await post(path, await form(path));
        assert.equal(result.status, 200);
        assert.match(result.html, /survives restart/);
        const retry = await post(path, await form(path));
        assert.equal(retry.status, 404);
        assert.doesNotMatch(retry.html, /survives restart/);
    });
});

test('signed forms bind the browser, action and link, and block duplicate creation', async t => {
    await serve(await workspace(t), async ({ create, form, post }) => {
        const { path, sender, html } = await create('revocable message');
        const other = await create('another message');
        const reader = await form(path);
        assert.equal((await post(other.path, reader)).status, 403);
        assert.equal((await post('/', reader, { secret: 'wrong action' })).status, 403);
        assert.equal((await post(path, { ...reader, token: reader.token + 'x' })).status, 403);

        const revoke = { cookie: sender.cookie, token: field(html, 'form_token') };
        const fields = { revoke_token: field(html, 'revoke_token') };
        assert.equal((await post('/revoke', { ...revoke, cookie: reader.cookie }, fields)).status, 403);
        assert.equal((await post('/revoke', revoke, fields)).status, 200);
        assert.equal((await post('/revoke', revoke, fields)).status, 404);
        assert.equal((await post(path, reader)).status, 404);
        assert.equal((await post('/', sender, { secret: 'replay' })).status, 409);
    });
});

test('validation counts UTF-8 bytes and limits creation attempts', async t => {
    await serve(await workspace(t), async ({ form, post }) => {
        for (const [fields, expected] of [
            [{ secret: '   ' }, 400],
            [{ secret: 'a\0b' }, 400],
            [{ secret: 'invalid duration', expire: '2' }, 400],
            [{ secret: '🔑'.repeat(4097) }, 413],
            [{ secret: '🔑'.repeat(4096) }, 200],
            [{ secret: 'limited' }, 429],
        ]) {
            const { status, html, headers } = await post('/', await form('/'), fields);
            assert.equal(status, expected);
            assert.doesNotMatch(html, /🔑|invalid duration/);
            if (status === 429) assert.equal(headers['retry-after'], '60');
        }
    }, { CREATIONS_PER_MINUTE: '5' });
});

test('a maximum-size form with encoded line breaks fits and uses the global quota', async t => {
    await serve(await workspace(t), async ({ create, form, post }) => {
        // Browsers encode each normalized newline as six bytes (%0D%0A).
        await create('x' + '\r\n'.repeat(16383));
        const result = await post('/', await form('/'), { secret: 'over quota' });
        assert.equal(result.status, 429);
        assert.equal(result.headers['retry-after'], '60');
    }, { GLOBAL_CREATIONS_PER_MINUTE: '1' });
});

test('a v1 Fernet link survives an incorrect key and works once after rotation', async t => {
    const dir = await workspace(t);
    const token = 'old-link';
    const path = `/secret/${token}`;
    // Use the v1 table declarations and the synthetic Fernet fixture from src/store.rs.
    const oldKey = Buffer.alloc(32).toString('base64');
    const newKey = Buffer.alloc(32, 1).toString('base64');
    const blob = 'gAAAAABrI9yM2itLfNJx9aDwZ3L_b2fs36RbmwvSSg-35JitAr7Yh12PozaglQYFtOo6o8rixFLN0pyIoHg8IvQrOoPb4bXUckz25uV8bG-CiX5IOX6ijEI=';
    await mkdir(dir, { mode: 0o700 });
    const db = new DatabaseSync(join(dir, 'secrets.db'));
    try {
        db.exec(`
            CREATE TABLE secrets (id BLOB PRIMARY KEY NOT NULL, secret BLOB NOT NULL,
                expires_at INTEGER NOT NULL, revoke_hash BLOB UNIQUE);
            CREATE TABLE submissions (request_hash BLOB PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL);
            CREATE TABLE rate_limits (bucket TEXT PRIMARY KEY NOT NULL,
                attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL);
        `);
        db.prepare('INSERT INTO secrets (id, secret, expires_at) VALUES (?, ?, unixepoch() + 600)')
            .run(createHash('sha256').update(token).digest(), Buffer.from(blob));
    } finally {
        db.close();
    }
    await serve(dir, async ({ form, post }) => {
        const result = await post(path, await form(path));
        assert.equal(result.status, 503);
        assert.equal(result.headers['retry-after'], '5');
        assert.doesNotMatch(result.html, /déjà/);
    }, { SECRET_KEY: newKey });
    await serve(dir, async ({ form, post }) => {
        const result = await post(path, await form(path));
        assert.equal(result.status, 200);
        assert.match(result.html, /\n  déjà 🔑 &lt;&amp;&gt;\n/);
        assert.equal((await post(path, await form(path))).status, 404);
    }, { SECRET_KEY: newKey, PREVIOUS_SECRET_KEYS: oldKey });
});
