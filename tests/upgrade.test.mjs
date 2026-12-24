import assert from 'node:assert/strict';
import test from 'node:test';
import { field } from './http-client.mjs';
import { serve, workspace } from './http-server.mjs';

async function createWithPreview(app, message) {
    const link = await app.create(message);
    return { ...link, reader: await app.form(link.path) };
}

async function revoke(app, { sender, html }) {
    const form = { cookie: sender.cookie, token: field(html, 'form_token') };
    const result = await app.post('/revoke', form, { revoke_token: field(html, 'revoke_token') });
    assert.equal(result.status, 200);
}

test('upgrading preserves pending links, signed forms and one-time delivery', async t => {
    const previous = process.env.PREVIOUS_SECRET_SHARE_BINARY;
    assert.ok(previous, 'Set PREVIOUS_SECRET_SHARE_BINARY to the previous release executable');
    const dir = await workspace(t);

    const before = await serve(dir, async app => {
        const pending = await createWithPreview(app, 'Pending across upgrade');
        const revocable = await createWithPreview(app, 'Revoke after upgrade');
        const revoked = await createWithPreview(app, 'Revoked before upgrade');
        const consumed = await createWithPreview(app, 'Consumed before upgrade');
        await revoke(app, revoked);
        const result = await app.post(consumed.path, consumed.reader);
        assert.equal(result.status, 200);
        assert.match(result.html, /Consumed before upgrade/);
        return {
            pending, revocable, revoked, consumed,
            creator: await app.form('/'),
        };
    }, { binary: previous });

    await serve(dir, async app => {
        const { pending, revocable, revoked, consumed, creator } = before;
        const preview = await app.form(pending.path);
        const deadline = /<time datetime="([^"]+)"/;
        const original = pending.html.match(deadline);
        assert.ok(original, 'The previous release must provide a sender deadline');
        assert.equal(preview.html.match(deadline)?.[1], original[1]);
        assert.doesNotMatch(preview.html, /Pending across upgrade/);
        const result = await app.post(pending.path, pending.reader);
        assert.equal(result.status, 200);
        assert.match(result.html, /Pending across upgrade/);
        await revoke(app, revocable);
        for (const [name, { path, reader }] of Object.entries({ pending, revocable, revoked, consumed })) {
            const retry = await app.request(path);
            assert.equal(retry.status, 404, `Expected the ${name} link to be unavailable`);
            assert.doesNotMatch(retry.html, /<form|across upgrade|after upgrade|before upgrade/);
            assert.equal((await app.post(path, reader)).status, 404);
        }
        const created = await app.post('/', creator, { secret: 'New after upgrade' });
        assert.equal(created.status, 200);
        assert.match(created.html, /id="secret-url"/);
        assert.equal((await app.post('/', pending.sender, { secret: 'Duplicate' })).status, 409);
    });
});
