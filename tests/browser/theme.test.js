import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, workspace } from '../http-server.mjs';
import { checkPage, openBrowser } from './checks.js';

const surface = page => page.locator('main').evaluate(el => getComputedStyle(el).backgroundColor);
const mobile = { viewport: { width: 320, height: 760 }, colorScheme: 'dark', locale: 'en-US' };

async function checkDarkSurfaces(page) {
    const colors = await page.locator('html, main, textarea, select').evaluateAll(elements =>
        elements.map(el => getComputedStyle(el).backgroundColor));
    assert.equal(colors[0], 'rgb(0, 0, 0)');
    for (const color of colors.slice(1)) {
        const [red, green, blue] = color.match(/\d+/g).map(Number);
        assert.ok(red === green && green === blue && red > 0 && red < 48,
            `Expected a charcoal surface, got ${color}`);
    }
}

test('the system theme follows changes, and an explicit choice survives navigation', async t => {
    const browser = await openBrowser(t);
    await serve(await workspace(t), async ({ origin }) => {
        const page = await browser.newPage(mobile);
        page.setDefaultTimeout(3000);
        await page.goto(origin);
        const theme = page.getByRole('combobox', { name: 'Theme' });
        assert.equal(await theme.inputValue(), 'auto');
        const dark = await surface(page);
        await checkDarkSurfaces(page);
        await checkPage(page);
        await page.emulateMedia({ colorScheme: 'light' });
        const light = await surface(page);
        assert.notEqual(light, dark);
        await page.locator('#secret').fill('A fictional draft');
        await theme.selectOption('dark');
        assert.equal(await surface(page), dark);
        await checkDarkSurfaces(page);
        assert.equal(await page.locator('#secret').inputValue(), 'A fictional draft');
        assert.deepEqual(await page.evaluate(() => Object.values(localStorage)), ['dark']);
        await page.getByRole('button', { name: 'Create link' }).click();
        const link = await page.locator('#secret-url').inputValue();
        assert.equal(await theme.inputValue(), 'dark');
        await checkPage(page);
        await page.goto(link);
        assert.equal(await surface(page), dark);
        await checkPage(page);
        await theme.selectOption('auto');
        assert.equal(await surface(page), light);
        assert.equal(await page.evaluate(() => localStorage.length), 0);
        await page.emulateMedia({ colorScheme: 'dark' });
        assert.equal(await surface(page), dark);
        await theme.selectOption('light');
        assert.equal(await surface(page), light);
    });
});

test('system colors work without scripts and switching works with storage blocked', async t => {
    const browser = await openBrowser(t);
    await serve(await workspace(t), async ({ origin }) => {
        const plain = await browser.newPage({ ...mobile, javaScriptEnabled: false });
        await plain.goto(origin);
        const dark = await surface(plain);
        await checkDarkSurfaces(plain);
        assert.ok(await plain.locator('#theme').isHidden());
        await plain.emulateMedia({ colorScheme: 'light' });
        const light = await surface(plain);
        assert.notEqual(light, dark);
        const page = await browser.newPage(mobile);
        page.setDefaultTimeout(3000);
        await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
            get() { throw new DOMException('Storage disabled', 'SecurityError'); },
        }));
        await page.goto(origin);
        assert.equal(await surface(page), dark);
        await page.locator('#theme').selectOption('light');
        assert.equal(await surface(page), light);
        await page.locator('#secret').fill('🔑');
        assert.match(await page.locator('#size').innerText(), /^4 \//);
    });
});
