import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, workspace } from '../http-server.mjs';
import { checkPage, openBrowser } from './checks.js';

const publicOrigin = 'https://share.example.org:8443';
const share = page => page.getByRole('button', { name: 'Share link', exact: true });
const copy = page => page.getByRole('button', { name: 'Copy link', exact: true });

async function withResult(t, run, origin = publicOrigin) {
    const browser = await openBrowser(t);
    await serve(await workspace(t), async ({ request, create }) => {
        const { html, path, headers } = await create('Fictional share test');
        async function open(mode) {
            const page = await browser.newPage({ viewport: { width: 320, height: 750 } });
            page.setDefaultTimeout(4000);
            await page.clock.install();
            await page.addInitScript(mode => {
                window.shares = [];
                window.copies = [];
                Object.defineProperty(navigator, 'clipboard', {
                    value: { writeText: async text => window.copies.push(text) },
                });
                navigator.share = mode === 'unsupported' ? undefined : async data => {
                    window.shares.push(data);
                    if (window.failure) throw new DOMException('Test error', window.failure);
                };
                navigator.canShare = mode === 'optional' ? undefined : data => {
                    window.checked = data;
                    if (mode === 'throws') throw new Error();
                    return mode !== 'denied';
                };
            }, mode);
            const address = mode === 'insecure' ? origin.replace('https:', 'http:') : origin;
            await page.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.origin !== address) return route.abort();
                if (url.pathname === '/') return route.fulfill({
                    contentType: 'text/html', body: html,
                    headers: { 'content-security-policy': headers['content-security-policy'] },
                });
                if (!url.pathname.startsWith('/static/')) return route.abort();
                const asset = await request(url.pathname);
                await route.fulfill({ contentType: asset.headers['content-type'], body: asset.html });
            });
            await page.goto(address);
            return page;
        }
        await run(open, origin + path);
    }, { env: { PUBLIC_ORIGIN: origin } });
}

test('only a click shares the one-time URL, never a cleared or expired link', async t => {
    await withResult(t, async (open, url) => {
        const page = await open();
        assert.ok(await share(page).isVisible());
        assert.ok(await page.locator('#secret-url').evaluate(el => el.scrollHeight <= el.clientHeight));
        await checkPage(page);
        assert.deepEqual(await page.evaluate(() => window.checked), { url });
        await share(page).evaluate(el => el.click());
        assert.deepEqual(await page.evaluate(() => window.shares), []);
        await share(page).click();
        assert.deepEqual(await page.evaluate(() => window.shares), [{ url }]);
        await page.locator('#secret-url').evaluate(field => { field.value = ''; });
        await share(page).click();
        const button = await share(page).elementHandle();
        await page.clock.fastForward(600000);
        assert.equal(await page.locator('h1').innerText(), 'Link expired');
        assert.equal(await page.locator('#share-link').count(), 0);
        await button.evaluate(el => el.click());
        assert.deepEqual(await page.evaluate(() => window.shares), [{ url }]);
        assert.deepEqual(await page.evaluate(() => window.copies), []);
    });
});

test('cancellation stays silent, errors leave copying manual, and closing clears the link', async t => {
    await withResult(t, async (open, url) => {
        const page = await open('optional');
        const status = page.locator('#copy-status');
        await page.evaluate(() => { window.failure = 'AbortError'; });
        await share(page).click();
        assert.equal(await status.innerText(), '');
        await page.evaluate(() => { window.failure = 'NotAllowedError'; });
        await share(page).click();
        assert.match(await status.innerText(), /Copy link/);
        assert.deepEqual(await page.evaluate(() => window.copies), []);
        await copy(page).click();
        assert.deepEqual(await page.evaluate(() => window.copies), [url]);
        assert.equal(await status.innerText(), 'Copied');
        await page.evaluate(() => {
            const button = document.getElementById('share-link');
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            button.click();
        });
        assert.equal(await page.locator('#share-link').count(), 0);
        assert.deepEqual(await page.evaluate(() => window.shares), [{ url }, { url }]);
    });
});

test('copy remains available when native sharing cannot be offered', async t => {
    await withResult(t, async (open, url) => {
        for (const mode of ['unsupported', 'denied', 'throws', 'insecure']) {
            const page = await open(mode);
            assert.ok(await share(page).isHidden(), mode);
            await copy(page).click();
            if (mode === 'insecure') assert.match(await page.locator('#copy-status').innerText(), /Copy command/);
            else assert.deepEqual(await page.evaluate(() => window.copies), [url], mode);
            await page.close();
        }
    });
});

test('localhost never offers native sharing, even on HTTPS', async t => {
    await withResult(t, async open => {
        const page = await open();
        assert.equal(await page.locator('#share-link').count(), 0);
        assert.equal(await page.evaluate(() => window.checked), undefined);
        assert.ok(await copy(page).isVisible());
    }, 'https://localhost:8443');
});
