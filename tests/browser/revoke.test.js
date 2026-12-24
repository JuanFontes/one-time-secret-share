import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { serve, workspace } from '../http-server.mjs';
import { checkPage, openBrowser, openUnavailable } from './checks.js';

const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor();

async function confirmWhileBusy(sender, dir) {
    const db = new DatabaseSync(join(dir, 'secrets.db'));
    try {
        db.exec('PRAGMA busy_timeout = 2000; BEGIN IMMEDIATE');
        await click(sender, 'Confirm revocation');
        await heading(sender, 'Revocation not confirmed');
    } finally {
        db.close();
    }
}

for (const javaScriptEnabled of [true, false]) {
    const mode = javaScriptEnabled ? 'with JavaScript' : 'without JavaScript';
    test(`senders can revoke directly or retry a busy database ${mode}`, async t => {
        const browser = await openBrowser(t);
        const dir = await workspace(t);
        await serve(dir, async ({ origin }) => {
            const sender = await browser.newPage({ javaScriptEnabled });
            const reader = await browser.newPage({ javaScriptEnabled });
            for (const page of [sender, reader]) page.setDefaultTimeout(4000);
            const statuses = [];
            sender.on('response', response => {
                if (response.url() === origin + '/revoke') statuses.push(response.status());
            });

            for (const retry of [false, true]) {
                const sample = retry ? 'Revoke after retry' : 'Revoke directly';
                await sender.goto(origin);
                await sender.getByLabel('Secret', { exact: true }).fill(sample);
                await click(sender, 'Create link');
                const link = await sender.getByLabel('One-time link').inputValue();
                const token = link.split('/').at(-1);
                // A reader with an already open preview must also lose access.
                await reader.goto(link);
                await heading(reader, 'One-time access');
                await sender.getByText('Revoke link', { exact: true }).click();
                if (retry) {
                    await confirmWhileBusy(sender, dir);
                    assert.deepEqual(statuses, [200, 503]);
                    const html = await sender.content();
                    assert.ok(!html.includes(token) && !html.includes(sample));
                    if (javaScriptEnabled) {
                        assert.equal(sender.url(), origin + '/closed');
                        await checkPage(sender);
                    }
                    await click(sender, 'Retry revocation');
                } else {
                    await click(sender, 'Confirm revocation');
                }
                await heading(sender, 'Link revoked');
                await click(reader, 'Reveal secret');
                await heading(reader, 'Link unavailable');
                assert.ok(!(await reader.content()).includes(sample));
                await openUnavailable(reader, link);

                if (javaScriptEnabled) {
                    await sender.goBack();
                    await heading(sender, 'Closed');
                    assert.equal(sender.url(), origin + '/closed');
                    assert.equal(await sender.locator('textarea, form, input').count(), 0);
                    assert.ok(!(await sender.content()).includes(token));
                }
            }
            assert.deepEqual(statuses, [200, 503, 200]);
        });
    });
}
