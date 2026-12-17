import assert from 'node:assert/strict';
import axe from 'axe-core';
import { chromium } from 'playwright';

export async function openBrowser(t) {
    const browser = await chromium.launch({ channel: 'chrome' });
    t.after(() => browser.close());
    return browser;
}

export async function checkPage(page) {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, 'Page overflows the viewport');
    await page.evaluate(axe.source);
    const violations = await page.evaluate(async () => {
        const result = await axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
        });
        return result.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
    });
    assert.deepEqual(violations, []);
}
