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

test('without JavaScript the result shows the original duration and UTC deadline', async t => {
    const browser = await openBrowser(t);
    const page = await browser.newPage({ javaScriptEnabled: false });
    page.setDefaultTimeout(4000);
    await create(page);
    assert.equal(await page.getByRole('timer').innerText(), '1 minute from creation');
    assert.match(await page.locator('time').innerText(), /\d\d:\d\d:\d\d UTC$/);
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
