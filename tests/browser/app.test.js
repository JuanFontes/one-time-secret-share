import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPage, openBrowser } from './checks.js';

const home = `http://127.0.0.1:${Number(process.env.PORT || 51986)}/`;
const sample = '\n  Room 42 🔑\n';
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function create(page) {
    await page.goto(home);
    await page.getByLabel('Secret', { exact: true }).fill(sample);
    await page.getByLabel('Expiration').selectOption('1');
    await button(page, 'Create link').click();
    return page.getByLabel('One-time link').inputValue();
}

test('a stale editor keeps the draft on refresh failure and submits only once on retry', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.clock.install();
    await page.goto(home);
    const draft = page.getByLabel('Secret', { exact: true });
    const expiry = page.getByLabel('Expiration');
    const submit = button(page, 'Create link');
    await draft.fill(sample);
    await expiry.selectOption('60');
    await page.clock.fastForward(31 * 60 * 1000);
    // The browser clock does not age server signatures. Invalidate the old session as well.
    await page.context().clearCookies();
    let posts = 0;
    let refreshes = 0;
    await page.route(home, async route => {
        const request = route.request();
        if (request.method() === 'POST') posts++;
        if (request.method() === 'GET') {
            if (++refreshes === 1) return route.abort();
            if (refreshes === 2) return route.fulfill({
                contentType: 'text/html', body: '<input name="form_token" value="unrelated">',
            });
        }
        await route.continue();
    });
    for (let attempt = 0; attempt < 2; attempt++) {
        await submit.click();
        await page.getByRole('alert').filter({ hasText: /try again/i }).waitFor();
        assert.equal(posts, 0);
        assert.equal(await draft.inputValue(), sample);
        assert.equal(await expiry.inputValue(), '60');
        assert.ok(await submit.isEnabled());
    }
    await submit.click();
    const link = await page.getByLabel('One-time link').inputValue();
    assert.equal(posts, 1);
    assert.equal(refreshes, 3);
    const duration = Number(await page.locator('time').getAttribute('data-remaining-ms'));
    assert.ok(duration > 3500000 && duration <= 3600000);
    await page.goto(link);
    await button(page, 'Reveal secret').click();
    assert.equal(await page.getByLabel('Your secret').inputValue(), sample);
});

test('an acknowledged submission cannot create a second link after the refresh threshold', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.clock.install();
    await page.goto(home);
    await page.locator('#secret').fill(sample);
    const statuses = [];
    await page.route(home, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        statuses.push(response.status());
        // The server processed the POST, but the sender stayed on the editor.
        await route.fulfill({ status: 204 });
    });
    for (let attempt = 0; attempt < 2; attempt++) {
        const done = page.waitForResponse(r => r.request().method() === 'POST');
        await button(page, 'Create link').click();
        await done;
        await page.clock.fastForward(29 * 60 * 1000);
    }
    assert.deepEqual(statuses, [200, 409]);
});

test('a cancelled submit allows a retry and clock changes do not alter the countdown', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
    page.setDefaultTimeout(4000);
    await page.clock.install();
    await page.goto(home);
    await checkPage(page);
    await page.locator('#secret').fill(sample);
    await page.locator('#expire').selectOption('1');
    await page.evaluate(() => document.addEventListener('submit', e => e.preventDefault(), { once: true }));
    const submit = button(page, 'Create link');
    await submit.click();
    await page.clock.fastForward(3000);
    assert.ok(await submit.isEnabled(), 'Submit stayed disabled');
    await submit.click();
    await page.locator('#secret-url').waitFor();
    await checkPage(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000));
    const timer = page.getByRole('timer');
    const seconds = Number.parseInt(await timer.innerText(), 10);
    assert.ok(seconds > 12 && seconds < 60);
    assert.equal(await timer.getAttribute('aria-live'), 'off');
    await page.clock.fastForward(10000);
    assert.equal(await timer.innerText(), `${seconds - 10} sec left`);
    await page.clock.setSystemTime(await page.evaluate(() => Date.now() + 3600000));
    await page.clock.fastForward(1000);
    assert.equal(await page.locator('form[action="/revoke"]').count(), 1,
        'Moving the clock forward removed the only way to revoke a live link');
    await page.clock.setSystemTime(await page.evaluate(() => Date.now() - 7200000));
    await page.clock.fastForward((seconds - 12) * 1000);
    assert.equal(await timer.innerText(), '1 sec left');
    await button(page, 'Copy link').focus();
    await page.clock.fastForward(1000);
    assert.equal(await page.locator('h1').innerText(), 'Link expired');
    assert.equal(await page.locator('textarea, [data-copy], details, form, time').count(), 0);
    assert.equal(await page.locator(':focus').innerText(), 'Create another');
});

test('without JavaScript the result and preview show the same UTC deadline', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage({ javaScriptEnabled: false });
    page.setDefaultTimeout(4000);
    const link = await create(page);
    assert.equal(await page.getByRole('timer').innerText(), '1 minute from creation');
    const deadline = await page.locator('time').innerText();
    assert.match(deadline, /\d\d:\d\d:\d\d UTC$/);
    await page.goto(link);
    assert.equal(await page.locator('time').innerText(), deadline);
    assert.ok(!(await page.content()).includes('Room 42'));
    await button(page, 'Reveal secret').click();
    assert.equal(await page.getByLabel('Your secret').inputValue(), sample);
});

test('the preview countdown expires without submitting the reveal form', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
    page.setDefaultTimeout(4000);
    await page.clock.install();
    const link = await create(page);
    const deadline = await page.locator('time').innerText();
    let posts = 0;
    page.on('request', req => { if (req.method() === 'POST') posts++; });
    await page.goto(link);
    assert.equal(await page.locator('time').innerText(), deadline);
    await checkPage(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000));
    const timer = page.getByRole('timer');
    assert.equal(await timer.getAttribute('aria-live'), 'off');
    const seconds = Number.parseInt(await timer.innerText(), 10);
    assert.ok(seconds > 1 && seconds < 60);
    await page.clock.fastForward(1000);
    assert.equal(await timer.innerText(), `${seconds - 1} sec left`);
    await button(page, 'Reveal secret').focus();
    await page.clock.fastForward(60000);
    assert.equal(await page.locator('h1').innerText(), 'Link expired');
    assert.match(await page.getByRole('status').innerText(), /Ask the sender/);
    assert.equal(await page.locator(':focus').getAttribute('role'), 'status');
    assert.equal(await page.locator('form, button, input, time').count(), 0);
    assert.equal(posts, 0);
});

test('clipboard fallback, explicit reveal and history preserve one-time delivery', async t => {
    const browser = await openBrowser(t);
    const sender = await browser.newPage();
    const reader = await browser.newPage({ viewport: { width: 390, height: 844 } });
    for (const page of [sender, reader]) page.setDefaultTimeout(4000);
    await sender.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: async value => { window.copied = value; } },
        });
    });
    await reader.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: async () => { throw new Error('Denied'); } },
        });
    });

    const link = await create(sender);
    assert.ok(link.startsWith(home + 'secret/'));
    await button(sender, 'Copy link').click();
    assert.equal(await sender.evaluate(() => window.copied), link);
    await sender.getByText('Create another').click();
    await sender.goBack();
    assert.equal(sender.url(), home + 'closed');
    assert.ok(!(await sender.content()).includes(link));

    let posts = 0;
    reader.on('request', req => { if (req.method() === 'POST') posts++; });
    await reader.goto(link);
    await reader.reload();
    await checkPage(reader);
    await button(reader, 'Reveal secret').click();
    await button(reader, 'Copy secret').click();
    await reader.getByText(/Couldn’t copy/).waitFor();
    const selected = await reader.locator('#secretText').evaluate(field =>
        field.value.substring(field.selectionStart, field.selectionEnd));
    assert.equal(selected, sample);
    await checkPage(reader);
    await reader.reload();
    assert.equal(reader.url(), home + 'closed');
    assert.equal(await reader.locator('textarea, input[type=hidden]').count(), 0);
    assert.ok(!(await reader.content()).includes('Room 42'));
    assert.equal(posts, 1);
    await reader.goto(link);
    await button(reader, 'Reveal secret').click();
    await reader.getByRole('heading', { name: 'Link unavailable' }).waitFor();
    assert.equal(posts, 2);
});

test('readers can refresh a rejected reveal without consuming the link', async t => {
    const browser = await openBrowser(t);
    for (const javaScriptEnabled of [true, false]) {
        const page = await browser.newPage({ javaScriptEnabled });
        page.setDefaultTimeout(4000);
        const link = await create(page);
        await page.goto(link);
        await page.context().clearCookies();
        const navigations = [];
        page.on('response', response => {
            const req = response.request();
            if (req.isNavigationRequest()) navigations.push([req.method(), response.status()]);
        });

        await button(page, 'Reveal secret').click();
        assert.deepEqual(navigations, [['POST', 403]]);
        assert.ok(!(await page.content()).includes('Room 42'));
        if (javaScriptEnabled) await checkPage(page);
        await button(page, 'Refresh preview').click();
        assert.deepEqual(navigations, [['POST', 403], ['GET', 200]]);
        assert.equal(new URL(page.url()).pathname, new URL(link).pathname);
        assert.ok(!(await page.content()).includes('Room 42'));

        await button(page, 'Reveal secret').click();
        assert.equal(await page.getByLabel('Your secret').inputValue(), sample);
        await page.goto(link);
        await button(page, 'Reveal secret').click();
        await page.getByRole('heading', { name: 'Link unavailable' }).waitFor();
    }
});
