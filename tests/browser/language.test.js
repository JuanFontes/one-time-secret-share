import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, workspace } from '../http-server.mjs';
import { checkPage, openBrowser } from './checks.js';

const sample = '\n  Segredo fictício 🔑\n';
const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).waitFor();

test('HTML uses the preferred supported language, including error pages', async t => {
    await serve(await workspace(t), async ({ request }) => {
        for (const [accept, language] of [
            ['pt-BR,pt;q=0.9,en;q=0.8', 'pt-BR'],
            ['fr,PT-pt;q=0.8,en;q=0.3', 'pt-BR'],
            ['pt, en', 'pt-BR'],
            ['pt;q=0.3,en-US;q=0.7', 'en'],
            ['pt;q=0', 'en'],
            ['pt-invalid!;q=1,pt;q=bad', 'en'],
            ['pt;q=1e0,pt;q=0.1234', 'en'],
            ['es,fr', 'en'],
            ['', 'en'],
        ]) {
            const headers = { 'accept-language': accept };
            const page = await request('/secret/missing', { headers });
            assert.equal(page.status, 404);
            assert.equal(page.headers['content-language'], language, accept);
            assert.equal(page.headers.vary, 'Accept-Language');
            assert.ok(page.html.includes(`lang="${language}"`));
            assert.ok(page.html.includes(language === 'pt-BR' ? 'Link indisponível' : 'Link unavailable'));
            assert.equal(page.headers['set-cookie'], undefined);
        }
        const headers = { 'accept-language': 'pt' };
        const page = await request('/', { headers });
        assert.ok(page.html.includes('Máximo de 16.384 bytes'));
        assert.ok(page.html.includes('Modo local'));
        const invalid = await request('/revoke', {
            method: 'POST', body: 'form_token=invalid',
            headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
        });
        assert.equal(invalid.status, 403);
        assert.ok(invalid.html.includes('Formulário indisponível'));
        assert.equal((await request('/healthz', { headers })).html, 'ok\n');
        assert.equal((await request('/static/app.js', { headers })).headers['content-language'], undefined);
    });
});

test('Portuguese validation, countdown and copy stay local to the sender', async t => {
    const browser = await openBrowser(t);
    await serve(await workspace(t), async ({ origin }) => {
        const sender = await browser.newPage({ locale: 'pt-BR', viewport: { width: 320, height: 680 } });
        sender.setDefaultTimeout(4000);
        await sender.clock.install();
        await sender.addInitScript(() => {
            Object.defineProperty(navigator, 'clipboard', {
                value: { writeText: async () => { throw new Error('Denied'); } },
            });
        });
        await sender.goto(origin);
        await heading(sender, 'Compartilhar um segredo');
        await checkPage(sender);
        const draft = sender.getByLabel('Segredo', { exact: true });
        await draft.fill('🔑'.repeat(4097));
        assert.equal(await sender.locator('#size').innerText(), '16.388 / 16.384 bytes');
        assert.match(await sender.locator('#secret-error').innerText(), /Reduza.*16\.384 bytes/);
        await draft.fill('  ');
        await click(sender, 'Criar link');
        assert.match(await sender.locator('#secret-error').innerText(), /Digite um segredo/);
        await draft.fill(sample);
        await sender.getByLabel('Validade').selectOption('1');
        await click(sender, 'Criar link');
        const link = await sender.getByLabel('Link de uso único').inputValue();
        assert.ok(link.startsWith(origin + '/secret/'));
        assert.equal(new URL(link).pathname, link.slice(origin.length));
        await sender.clock.fastForward(3000);
        assert.match(await sender.getByRole('timer').innerText(), /^\d+ s restantes$/);
        assert.match(await sender.locator('time').innerText(), / de /);
        await click(sender, 'Copiar link');
        assert.match(await sender.locator('#copy-status').innerText(), /Não foi possível copiar/);
        await checkPage(sender);

        const reader = await browser.newPage({ locale: 'en-US' });
        reader.setDefaultTimeout(4000);
        await reader.goto(link);
        await heading(reader, 'One-time access');
        await click(reader, 'Reveal secret');
        assert.equal(await reader.getByLabel('Your secret').inputValue(), sample);
        await sender.clock.fastForward(60000);
        await heading(sender, 'Link expirado');
        assert.equal(await sender.locator('textarea, form').count(), 0);
        await sender.goto(link);
        await heading(sender, 'Link indisponível');
        await checkPage(sender);
    });
});

test('Portuguese works without JavaScript and keeps the same UTC deadline and text', async t => {
    const browser = await openBrowser(t);
    await serve(await workspace(t), async ({ origin }) => {
        const page = await browser.newPage({ locale: 'pt-PT', javaScriptEnabled: false });
        page.setDefaultTimeout(4000);
        await page.goto(origin);
        await page.locator('#expire').selectOption('60');
        await page.locator('#secret').fill('  ');
        await click(page, 'Criar link');
        assert.match(await page.locator('#secret-error').innerText(), /Digite/);
        assert.equal(await page.locator('#expire').inputValue(), '60');
        await page.locator('#secret').fill(sample);
        await click(page, 'Criar link');
        const link = await page.getByLabel('Link de uso único').inputValue();
        assert.equal(await page.getByRole('timer').innerText(), '1 hora a partir da criação');
        const deadline = await page.locator('time').innerText();
        assert.match(deadline, /^\d{2}\/\d{2}\/\d{4} \d\d:\d\d:\d\d UTC$/);
        await page.goto(link);
        assert.equal(await page.locator('time').innerText(), deadline);
        assert.ok(!(await page.content()).includes('fictício'));
        await page.context().clearCookies();
        await click(page, 'Revelar segredo');
        await click(page, 'Atualizar prévia');
        await click(page, 'Revelar segredo');
        assert.equal(await page.getByLabel('Seu segredo').inputValue(), sample);
        await page.goto(link);
        await heading(page, 'Link indisponível');
    });
});

test('a failed refresh keeps the Portuguese draft, duration and revocation flow', async t => {
    const browser = await openBrowser(t);
    await serve(await workspace(t), async ({ origin }) => {
        const page = await browser.newPage({ locale: 'pt-BR' });
        page.setDefaultTimeout(4000);
        await page.clock.install();
        await page.goto(origin);
        await page.locator('#secret').fill(sample);
        await page.locator('#expire').selectOption('1440');
        await page.clock.fastForward(31 * 60000);
        await page.route(origin + '/', route => route.abort(), { times: 1 });
        await click(page, 'Criar link');
        await page.getByRole('alert').filter({ hasText: 'Seu rascunho continua aqui' }).waitFor();
        assert.equal(await page.locator('#secret').inputValue(), sample);
        assert.equal(await page.locator('#expire').inputValue(), '1440');
        await click(page, 'Criar link');
        const link = await page.getByLabel('Link de uso único').inputValue();
        assert.match(await page.getByRole('timer').innerText(), / h \d+ min restantes$/);
        await page.getByText('Revogar link', { exact: true }).click();
        await click(page, 'Confirmar revogação');
        await heading(page, 'Link revogado');
        await page.goBack();
        await heading(page, 'Página fechada');
        assert.ok(!(await page.content()).includes(link));
        await page.goto(link);
        await heading(page, 'Link indisponível');
    });
});
