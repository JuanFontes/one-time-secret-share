import assert from 'node:assert/strict';
import test from 'node:test';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { serve, workspace } from '../http-server.mjs';
import { checkPage, openBrowser } from './checks.js';

test('the optional QR encodes only the one-time URL and disappears at expiry', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage({ viewport: { width: 320, height: 750 } });
    page.setDefaultTimeout(4000);
    await page.clock.install();
    const origin = 'https://share.example.org:8443';
    await serve(await workspace(t), async ({ request, create }) => {
        const { html, path, headers } = await create('Fictional QR test');
        // Render the proxy response and real assets without contacting a public host.
        const requests = [];
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            requests.push(url);
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/') return route.fulfill({
                contentType: 'text/html', body: html,
                headers: { 'content-security-policy': headers['content-security-policy'] },
            });
            const asset = await request(url.pathname);
            await route.fulfill({ contentType: asset.headers['content-type'], body: asset.html });
        });
        await page.goto(origin);
        const code = page.getByRole('img', { name: 'One-time link', exact: true });
        assert.ok(await code.isHidden());
        const before = requests.length;
        await page.getByRole('button', { name: 'Show QR code' }).click();
        const { width, height, data } = PNG.sync.read(await code.screenshot());
        const decoded = jsQR(new Uint8ClampedArray(data), width, height);
        assert.ok(decoded?.data === origin + path, 'The QR must contain exactly the displayed link');
        assert.equal(requests.length, before);
        assert.ok(requests.every(url => url.origin === origin && !url.pathname.startsWith('/secret/')));
        await checkPage(page);
        await page.getByRole('button', { name: 'Hide QR code' }).click();
        assert.ok(await code.isHidden());
        await page.getByRole('button', { name: 'Show QR code' }).click();
        const drawing = await code.locator('path').elementHandle();
        await page.clock.fastForward(600000);
        assert.ok(!await drawing.getAttribute('d'), 'A detached QR still encodes the link');
        assert.equal(await page.locator('h1').innerText(), 'Link expired');
        assert.equal(await page.locator('#qr-code, [aria-controls="qr-code"]').count(), 0);
    }, { env: { PUBLIC_ORIGIN: origin } });
});
