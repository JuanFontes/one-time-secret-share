import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { field } from './http-client.mjs';
import { serve, workspace } from './http-server.mjs';

test('the server checks the Host header and serves only public assets', async t => {
    await serve(await workspace(t), async ({ request }) => {
        assert.equal((await request('/healthz')).status, 200);
        assert.equal((await request('/', { headers: { host: 'foreign.example' } })).status, 400);
        assert.equal((await request('/static/styles.css')).status, 200);
        assert.equal((await request('/static/secret.key')).status, 404);
        assert.equal((await request('/static/secrets.db')).status, 404);
    });
});

test('local senders see the device limit before creating and copying a link', async t => {
    await serve(await workspace(t), async ({ create, form, post }) => {
        const { sender, path, html } = await create('Disposable test message');
        assert.match(sender.headers['content-security-policy'], /connect-src 'self'/);
        assert.doesNotMatch((await form(path)).headers['content-security-policy'], /connect-src/);
        assert.match(sender.cookie, /^ots2=/);
        assert.doesNotMatch(sender.headers['set-cookie'][0], /; Secure/);
        assert.equal(sender.headers['strict-transport-security'], undefined);
        const invalid = await post('/', await form('/'), { secret: ' ' });
        assert.equal(invalid.status, 400);
        for (const page of [sender.html, invalid.html, html]) {
            const warning = page.indexOf('only on this device');
            assert.ok(warning >= 0 && warning < page.indexOf('<textarea'),
                'Expected the local link warning before the secret or link field');
            assert.ok(!page.includes('trusted channel'));
            assert.ok(!page.includes('Show QR code'));
        }
    });
});

test('a TLS-terminating proxy preserves the public origin and one-time delivery', async t => {
    const origin = 'https://share.example.org:8443';
    await serve(await workspace(t), async ({ request, create, form, post }) => {
        const accepted = await request('/healthz', { headers: { host: 'SHARE.EXAMPLE.ORG:8443' } });
        assert.equal(accepted.status, 200);
        for (const host of ['share.example.org', 'share.example.org:443', 'other.example.org:8443', '127.0.0.1:8443']) {
            const headers = { host, 'x-forwarded-host': 'share.example.org:8443' };
            const rejected = await request('/', { headers });
            assert.equal(rejected.status, 400, host);
            assert.equal(rejected.headers['set-cookie'], undefined);
        }
        const { sender, path, html } = await create('Disposable proxy message');
        assert.ok(!sender.html.includes('only on this device'));
        assert.ok(!html.includes('only on this device'));
        assert.ok(html.includes('trusted channel'));
        assert.ok(html.includes('Show QR code'));
        assert.ok(!sender.html.includes('Show QR code'));

        const reader = await form(path);
        assert.doesNotMatch(reader.html, /Disposable proxy message/);
        for (const { cookie, headers } of [sender, reader]) {
            assert.match(cookie, /^__Host-ots2=/);
            const [session] = headers['set-cookie'];
            assert.match(session, /; Path=\/(?:;|$)/);
            assert.match(session, /; Secure(?:;|$)/);
            assert.doesNotMatch(session, /; Domain=/i);
            assert.equal(headers['strict-transport-security'], 'max-age=31536000');
        }
        const reveal = await post(path, reader);
        assert.equal(reveal.status, 200);
        assert.match(reveal.html, /Disposable proxy message/);
        const repeat = await request(path);
        assert.equal(repeat.status, 404);
        assert.doesNotMatch(repeat.html, /Disposable proxy message/);
    }, { env: { PUBLIC_ORIGIN: origin } });
});

test('previews show the original deadline only while a link is pending', async t => {
    const dir = await workspace(t);
    await serve(dir, async ({ create, request, form, post }) => {
        const { path, html } = await create('Disposable deadline test');
        const deadline = /<time datetime="([^"]+)" data-remaining-ms="(\d+)">/;
        const [, expires, initial] = html.match(deadline);
        assert.equal((await request(path, { method: 'HEAD' })).status, 200);
        const reader = await form(path);
        assert.doesNotMatch(reader.html, /Disposable deadline test|revoke_token/);
        const [, previewExpiry, remaining] = reader.html.match(deadline);
        assert.equal(previewExpiry, expires);
        assert.ok(Number(remaining) > 0 && Number(remaining) <= Number(initial));
        const other = await form(path);
        assert.equal(other.html.match(deadline)[1], expires);
        const reveal = await post(path, reader);
        assert.equal(reveal.status, 200);
        assert.match(reveal.html, /Disposable deadline test/);

        const revoked = await create('Revoked deadline test');
        const sender = { cookie: revoked.sender.cookie, token: field(revoked.html, 'form_token') };
        const fields = { revoke_token: field(revoked.html, 'revoke_token') };
        assert.equal((await post('/revoke', sender, fields)).status, 200);
        const expired = await create('Expired deadline test');
        const stale = await form(expired.path);
        const db = new DatabaseSync(join(dir, 'secrets.db'));
        try {
            db.exec('PRAGMA busy_timeout = 2000; UPDATE secrets SET expires_at = unixepoch()');
        } finally {
            db.close();
        }
        const unknown = await request('/secret/unknown');
        assert.equal(unknown.status, 404);
        assert.match(unknown.html, /<h1>Link unavailable<\/h1>/);
        assert.doesNotMatch(unknown.html, /<form|form_token|data-remaining-ms|Reveal secret/);
        assert.doesNotMatch(unknown.headers['content-security-policy'], /connect-src/);
        for (const url of [path, revoked.path, expired.path, '/secret/%FF']) {
            const preview = await request(url);
            assert.equal(preview.status, 404);
            assert.equal(preview.html, unknown.html);
            assert.equal(preview.headers['set-cookie'], undefined);
            assert.equal(preview.headers.location, undefined);
            const head = await request(url, { method: 'HEAD' });
            assert.equal(head.status, 404);
            assert.equal(head.html, '');
        }

        // A preview opened earlier still needs a server-side check on submission.
        for (const [url, opened] of [[path, other], [expired.path, stale]]) {
            const late = await post(url, opened);
            assert.equal(late.status, 404);
            assert.equal(late.html, unknown.html);
        }
    });
});

test('a private key and a one-time link survive restart', async t => {
    const dir = await workspace(t);
    const { path } = await serve(dir, app => app.create('survives restart'));
    if (process.platform !== 'win32') {
        assert.equal((await stat(dir)).mode & 0o077, 0);
        assert.equal((await stat(join(dir, 'secret.key'))).mode & 0o077, 0);
    }
    await serve(dir, async ({ form, post, request }) => {
        const result = await post(path, await form(path));
        assert.equal(result.status, 200);
        assert.match(result.html, /survives restart/);
        const retry = await request(path);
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
        const invalid = { ...reader, token: reader.token + 'x' };
        const rejected = await post(path, invalid);
        assert.equal(rejected.status, 403);
        assert.match(rejected.html, /Refresh preview/);
        assert.equal((await post('/secret/unknown', invalid)).html, rejected.html);

        const revoke = { cookie: sender.cookie, token: field(html, 'form_token') };
        const fields = { revoke_token: field(html, 'revoke_token') };
        assert.equal((await post('/revoke', { ...revoke, cookie: reader.cookie }, fields)).status, 403);
        assert.equal((await post('/revoke', revoke, fields)).status, 200);
        assert.equal((await post('/revoke', revoke, fields)).status, 404);
        assert.equal((await post(path, invalid)).html, rejected.html);
        assert.equal((await post(path, reader)).status, 404);
        assert.equal((await post('/', sender, { secret: 'replay' })).status, 409);
    });
});

test('a busy database lets the original sender retry revocation without sharing the link', async t => {
    const dir = await workspace(t);
    await serve(dir, async ({ create, form, post }) => {
        const { path, sender, html } = await create('Temporary revocation test');
        const credentials = { cookie: sender.cookie, token: field(html, 'form_token') };
        const fields = { revoke_token: field(html, 'revoke_token') };
        const db = new DatabaseSync(join(dir, 'secrets.db'));
        let busy;
        try {
            db.exec('PRAGMA busy_timeout = 2000; BEGIN IMMEDIATE');
            busy = await post('/revoke', credentials, fields);
        } finally {
            db.close();
        }
        assert.equal(busy.status, 503);
        assert.equal(busy.headers['retry-after'], '5');
        assert.ok(busy.html.includes('action="/revoke" method="post"'), 'Missing retry form');
        assert.ok(busy.html.includes('data-closed-url="/closed"'));
        assert.ok(!busy.html.includes(path.split('/').at(-1)));
        assert.ok(!busy.html.includes('Temporary revocation test'));
        const retry = { cookie: sender.cookie, token: field(busy.html, 'form_token') };
        const retryFields = { revoke_token: field(busy.html, 'revoke_token') };
        assert.equal(retry.token, credentials.token);
        assert.deepEqual(retryFields, fields);

        const reader = await form(path);
        const denied = await post('/revoke', { ...retry, cookie: reader.cookie }, retryFields);
        assert.equal(denied.status, 403);
        assert.ok(!denied.html.includes(fields.revoke_token));
        assert.equal((await post('/revoke', retry, retryFields)).status, 200);
        assert.equal((await post(path, reader)).status, 404);
        const repeat = await post('/revoke', retry, retryFields);
        assert.equal(repeat.status, 404);
        assert.doesNotMatch(repeat.html, /Ask the sender|revoke_token/);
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
    }, { env: { CREATIONS_PER_MINUTE: '5' } });
});

test('a maximum-size form with encoded line breaks fits and uses the global quota', async t => {
    await serve(await workspace(t), async ({ create, form, post }) => {
        // Browsers encode each normalized newline as six bytes (%0D%0A).
        await create('x' + '\r\n'.repeat(16383));
        const result = await post('/', await form('/'), { secret: 'over quota' });
        assert.equal(result.status, 429);
        assert.equal(result.headers['retry-after'], '60');
    }, { env: { GLOBAL_CREATIONS_PER_MINUTE: '1' } });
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
        const reader = await form(path);
        // An older link's deadline is available even when the current key cannot decrypt it.
        assert.match(reader.html, /data-remaining-ms/);
        assert.doesNotMatch(reader.html, /déjà/);
        const result = await post(path, reader);
        assert.equal(result.status, 503);
        assert.equal(result.headers['retry-after'], '5');
        assert.doesNotMatch(result.html, /déjà/);
    }, { env: { SECRET_KEY: newKey } });
    await serve(dir, async ({ form, post, request }) => {
        const result = await post(path, await form(path));
        assert.equal(result.status, 200);
        assert.match(result.html, /\n  déjà 🔑 &lt;&amp;&gt;\n/);
        assert.equal((await request(path)).status, 404);
    }, { env: { SECRET_KEY: newKey, PREVIOUS_SECRET_KEYS: oldKey } });
});
