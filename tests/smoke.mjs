// Run only against a disposable local container.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { client } from './http-client.mjs';

const { request, create, form, post } = client(Number(process.env.PORT || 51986));

for (let i = 0; i < 10; i++) {
    const message = randomBytes(16).toString('hex');
    const { path } = await create(message);
    const head = await request(path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.html, '');

    // Have both readers finish their GET previews before racing the POSTs.
    const readers = await Promise.all([form(path), form(path)]);
    for (const reader of readers) assert.ok(!reader.html.includes(message));
    const results = await Promise.all(readers.map(reader => post(path, reader)));
    assert.deepEqual(results.map(r => [r.status, r.html.includes(message)]).sort(), [
        [200, true], [404, false],
    ]);
    const reopened = await request(path);
    assert.equal(reopened.status, 404);
    assert.doesNotMatch(reopened.html, /<form|Reveal secret/);
}

console.log('10/10 links survived previews and allowed exactly one concurrent reveal.');
