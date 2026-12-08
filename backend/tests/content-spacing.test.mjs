// Worksheet content uses all of the space between the header and the footer: it starts
// right under the header, blank space around it does not zoom it out, and when it is
// zoomed out it reaches down to just above the footer. The editor preview and the
// PDF/print export must agree.
//
// Run from backend/: npm test

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { wrapInTemplate } from '../../frontend/src/engine/templateWrapper.js';
import { wrapInSinhalaTemplate } from '../../frontend/src/engine/sinhalaTemplateWrapper.js';
import { RENDERERS } from './render.mjs';

// The gap the template leaves between the content and the footer: 4mm at 96dpi.
const FOOTER_GAP = (4 * 96) / 25.4;

// A pasted document with blank space at the top: a page-like wrapper with padding, and
// a heading margin nested inside it, where the template's own CSS does not reach.
const PADDED = `<!DOCTYPE html><html><head><style>
  body { padding: 20px; }
  .sheet { padding: 30px 0 40px; }
  .sheet h2 { margin: 24px 0 12px; font-size: 22px; }
  .q { height: 60px; border: 2px solid #333; margin-bottom: 20px; }
</style></head><body>
<div class="sheet">
  <h2 id="first">Shapes</h2>
  <div class="q">(1) Circle the square.</div>
  <div class="q">(2) Colour the triangle.</div>
</div>
</body></html>`;

// Fits as it is, but has a large margin after its last box.
const TRAILING_MARGIN = `<style>
  .box { height: 100px; border: 2px solid #333; margin-bottom: 10px; }
  .box:last-child { margin-bottom: 200px; }
</style>
${Array.from({ length: 7 }, (_, i) => `<div class="box">(${i + 1})</div>`).join('\n')}`;

// Too long, with nothing that re-wraps, so the zoomed content can fill the page exactly.
const TALL = `<style>
  .box { height: 100px; border: 2px solid #333; margin-bottom: 10px; white-space: nowrap; }
  .box:last-child { margin-bottom: 60px; }
</style>
${Array.from({ length: 12 }, (_, i) => `<div class="box">(${i + 1}) ${i} + ${i} =</div>`).join('\n')}`;

const ROWS = (firstStyle) => `<style>.box { height: 80px; border: 2px solid #333; margin-bottom: 10px; }</style>
<div class="box" id="b1" style="${firstStyle}">1</div>
<div class="box" id="b2">2</div>
<div class="box" id="b3">3</div>`;

// An answer box whose label sticks out above it, as the "subject / verb / object" boxes do.
const LABELLED = `<style>
  .holder { position: relative; display: inline-block; }
  .holder span { position: absolute; top: -11px; left: 20px; font-size: 11px; background: #fff; }
  .holder div { width: 150px; height: 38px; border: 1px solid #000; }
</style>
<div class="row"><div class="holder"><span id="label">subject</span><div></div></div></div>`;

let browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});
after(async () => {
  await browser?.close();
});

const top = (page, selector) => page.$eval(selector, (el) => el.getBoundingClientRect().top);
const bottom = (page, selector) => page.$eval(selector, (el) => el.getBoundingClientRect().bottom);
const near = (actual, expected, tolerance, what) => {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${what}: ${actual.toFixed(2)}, expected ${expected.toFixed(2)} (±${tolerance})`);
};

for (const [path, renderWith] of RENDERERS) {
  const render = (html) => renderWith(browser, html);

  describe(path, () => {
    for (const [language, wrap] of [['English', wrapInTemplate], ['Sinhala', wrapInSinhalaTemplate]]) {
      test(`${language}: content starts right under the header`, async () => {
        const { page } = await render(wrap(PADDED));
        near(await top(page, '#first'), await bottom(page, '#ws-template-header'), 0.5, 'first item top');
        await page.close();
      });
    }

    test('blank space after the last item does not zoom the content out', async () => {
      const { page, scale, pageHeight } = await render(wrapInTemplate(TRAILING_MARGIN));
      assert.equal(scale, 1);
      assert.ok(Math.abs(pageHeight - 1054.5) < 1, `page height ${pageHeight} should stay one sheet`);
      await page.close();
    });

    test('zoomed-out content reaches down to just above the footer', async () => {
      const { page, scale } = await render(wrapInTemplate(TALL));
      assert.ok(scale < 1, `expected the content to be zoomed out, got ${scale}`);
      const lastBox = await page.$$eval('.box', (boxes) => boxes[boxes.length - 1].getBoundingClientRect().bottom);
      near(await top(page, '#ws-template-footer') - lastBox, FOOTER_GAP, 2, 'gap above the footer');
      await page.close();
    });

    test('moving an item (as the editor does) leaves the others in place', async () => {
      const reference = await render(wrapInTemplate(ROWS('')));
      const expected = [await top(reference.page, '#b1'), await top(reference.page, '#b2'), await top(reference.page, '#b3')];
      await reference.page.close();

      const { page } = await render(wrapInTemplate(ROWS('position: relative; top: 40px; left: 20px;')));
      near(await top(page, '#b1'), expected[0] + 40, 0.5, 'moved item');
      near(await top(page, '#b2'), expected[1], 0.5, 'second item');
      near(await top(page, '#b3'), expected[2], 0.5, 'third item');
      await page.close();
    });

    test('a label sticking out above the first box stays visible', async () => {
      const { page } = await render(wrapInTemplate(LABELLED));
      near(await top(page, '#label'), await bottom(page, '#ws-template-header'), 0.5, 'label top');
      await page.close();
    });
  });
}
