import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';

export function field(html, name) {
    const match = html.match(new RegExp(`name="${name}" value="([^"]+)"`));
    assert.ok(match, `Missing ${name}`);
    return match[1];
}

export function client(port, origin = `http://127.0.0.1:${port}`) {
    const { host } = new URL(origin);

    async function request(path, { method = 'GET', headers, body } = {}) {
        const req = httpRequest({
            host: '127.0.0.1', port, path, method, headers: { host, ...headers },
            agent: false, signal: AbortSignal.timeout(5000),
        });
        const response = once(req, 'response');
        req.end(body);
        const [res] = await response;
        res.setEncoding('utf8');
        let html = '';
        for await (const chunk of res) html += chunk;
        assert.equal(res.headers['cache-control'], 'no-store');
        assert.equal(res.headers['referrer-policy'], 'no-referrer');
        assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
        assert.doesNotMatch(res.headers['content-security-policy'], /unsafe-inline/);
        return { status: res.statusCode, headers: res.headers, html };
    }

    async function form(path) {
        const { status, html, headers } = await request(path);
        assert.equal(status, 200);
        const [session] = headers['set-cookie'] ?? [];
        assert.match(session, /; HttpOnly; SameSite=Lax/);
        return { cookie: session.split(';')[0], token: field(html, 'form_token'), html, headers };
    }

    function post(path, { cookie, token }, fields = {}) {
        return request(path, {
            method: 'POST',
            headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ form_token: token, ...fields }).toString(),
        });
    }

    async function create(secret) {
        const sender = await form('/');
        const { status, html, headers } = await post('/', sender, { secret });
        assert.equal(status, 200);
        assert.ok(!html.includes(secret));
        // MiniJinja escapes slashes inside the link textarea.
        const match = html.match(/id="secret-url"[^>]*>([^<]+)/);
        assert.ok(match, 'Missing one-time link');
        const link = match[1].replaceAll('&#x2f;', '/');
        const { pathname: path } = new URL(link);
        assert.match(path, /^\/secret\/[\w-]{43}$/);
        assert.equal(link, origin + path);
        return { path, sender, html, headers };
    }

    return { origin, request, form, post, create };
}
