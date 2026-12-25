import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import test from 'node:test';
import { checkPage, openBrowser } from './checks.js';

const site = 'http://127.0.0.1:51988/';
const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
const cargo = await readFile(new URL('../../Cargo.toml', import.meta.url), 'utf8');
const version = cargo.match(/^version = "([^"]+)"/m)[1];
const image = 'juanfontes/one-time-secret-share';
const compose = `https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v${version}/compose.yaml`;
const startup = readme.match(/```sh\n(docker run [\s\S]+?)\n```/)?.[1];
const brewInstall = 'brew install juanfontes/tap/secret-share';
const brewStart = 'secret-share serve --port 5050 --data-dir "$HOME/.secret-share"';
const releaseStart = './secret-share serve --port 5050';
const windowsStart = '.\\secret-share.exe serve --port 5050';
const sourceStart = './target/release/secret-share serve --port 5050';

async function serveSite(t) {
    const root = new URL('../../website/', import.meta.url);
    const types = new Map([
        ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
        ['.svg', 'image/svg+xml'], ['.jpg', 'image/jpeg'], ['.woff2', 'font/woff2'],
    ]);
    const server = createServer(async (req, res) => {
        const path = req.url === '/' ? '/index.html' : req.url;
        const type = types.get(extname(path));
        if (req.method === 'GET' && type && /^\/(?:fonts\/|images\/)?[\w-]+\.\w+$/.test(path)) {
            const data = await readFile(new URL(path.slice(1), root)).catch(() => null);
            if (data) return res.writeHead(200, { 'Content-Type': type }).end(data);
        }
        res.writeHead(404).end();
    });
    server.listen(51988, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
}

test('project page works at desktop and phone sizes without a backend', { timeout: 30000 }, async t => {
    assert.ok(startup?.endsWith(`${image}:${version}`), 'Pin the Docker Hub command to the release');
    assert.ok(startup.includes('127.0.0.1:5050:5050'));
    assert.ok(startup.includes('secret-share-data:/data'));
    assert.ok(readme.includes(`](${compose})`), 'Link to the Compose file for this release');
    for (const command of [brewInstall, brewStart, releaseStart, windowsStart, sourceStart]) {
        assert.ok(readme.includes(`\n${command}\n`), `Missing README command: ${command}`);
    }
    await serveSite(t);
    const browser = await openBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', res => {
        // Chrome may revalidate SVGs instead of requesting the full asset again.
        if (!res.ok() && res.status() !== 304) errors.push([res.status(), res.url()]);
    });
    page.on('requestfailed', req => errors.push([req.url(), req.failure()?.errorText]));
    page.on('request', req => {
        if (!req.url().startsWith(site) || req.method() !== 'GET') errors.push(req.url());
    });
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: async text => { window.copied = text; } },
        });
    });
    await page.goto(site);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('form, textarea, input').count(), 0);
    assert.equal(await page.locator('h1').count(), 1);
    assert.match(await page.locator('.stack').innerText(), /Rust/);
    assert.equal(await page.locator('#docker a[href*="hub.docker.com"]').getAttribute('href'),
        `https://hub.docker.com/r/${image}`);
    assert.equal(await page.getByRole('link', { name: 'Download compose.yaml' }).getAttribute('href'), compose);
    assert.ok((await page.locator('#docker').innerText()).includes('docker compose up -d --wait'));
    assert.equal(await page.locator('#docker .small code').first().innerText(), '127.0.0.1:5050');
    assert.ok((await page.locator('#terminal').textContent()).includes(windowsStart));
    assert.deepEqual(await page.evaluate(() => Array.from(document.links)
        .filter(a => a.hash && a.href.startsWith(location.origin) && !document.querySelector(a.hash))
        .map(a => a.hash)), []);
    for (const width of [1440, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        await checkPage(page);
        if (process.env.PREVIEW_DIR) {
            await page.screenshot({ path: `${process.env.PREVIEW_DIR}/site-${width}.png`, fullPage: true });
        }
    }
    for (const [button, state] of [
        ['Reveal example', 'Link used'],
        ['Try the link again', 'Unavailable'],
        ['Replay example', '1 reveal left'],
    ]) {
        await page.getByRole('button', { name: button }).click();
        assert.equal(await page.locator('#state').innerText(), state);
    }
    for (const link of await page.locator('.steps a').all()) {
        await link.click();
        const expected = await link.evaluate(a => a.href);
        assert.equal(await page.locator('#screen').evaluate(async img => {
            await img.decode();
            return img.src;
        }), expected);
        assert.equal(await page.locator('figcaption a').evaluate(a => a.href), expected);
    }
    const installs = [
        ['Run with Docker', '#docker', '#copy', startup],
        ['Install with Homebrew', '#homebrew', '#copy-brew', `${brewInstall}\n${brewStart}`],
        ['Terminal', '#terminal', '#copy-release', releaseStart],
        ['Build from source', '#source', '#copy-source', sourceStart],
    ];
    for (const [name, anchor, copy, commands] of installs) {
        await page.getByRole('link', { name, exact: true }).click();
        assert.equal(page.url(), site + anchor);
        await page.locator(copy).click();
        assert.equal(await page.evaluate(() => window.copied), commands);
        assert.match(await page.locator(copy).innerText(), /Copied/);
    }
    await checkPage(page);
    assert.equal(await page.locator('#homebrew a').getAttribute('href'),
        'https://github.com/JuanFontes/homebrew-tap#one-time-secret-share');
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(); });
    for (const [, , copy, commands] of installs) {
        await page.locator(copy).click();
        assert.equal(await page.evaluate(() => getSelection().toString()), commands);
    }
    await checkPage(page);
    assert.deepEqual(errors, []);
});
