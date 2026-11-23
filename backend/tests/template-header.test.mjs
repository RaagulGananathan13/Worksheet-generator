// The GeniusBees header must look the same on every worksheet.
//
// Wraps worksheets the way the upload screens do, renders them the way the editor
// preview and the PDF/print export do, and checks that the header, footer and vertical
// copyright are pixel-identical to a worksheet whose content needs no fitting.
//
// Network requests are blocked, so fonts fall back to system fonts; every comparison
// is between renders in the same browser, so that does not matter.
//
// Run from backend/: npm test

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { buildScaleToFitScript, wrapInTemplate } from '../../frontend/src/engine/templateWrapper.js';
import { wrapInSinhalaTemplate } from '../../frontend/src/engine/sinhalaTemplateWrapper.js';
import {
  buildExportFrameCSS,
  fitWorksheetToPage,
  MIN_CONTENT_SCALE,
  PRINT_PAGE_HEIGHT_PX,
} from '../../frontend/src/engine/pageFit.js';
import { closeBrowser, generatePDFFromHTML } from '../services/pdfGenerator.js';

const asset = (file, type) => {
  const data = readFileSync(new URL(`../../frontend/public/${file}`, import.meta.url));
  return `data:${type};base64,${data.toString('base64')}`;
};
const LOGO = asset('logo.jpg', 'image/jpeg');
const WATERMARK = asset('watermark.svg', 'image/svg+xml');

const SHORT = '<p style="font-size:20px">(1) Circle the biggest number: 12, 45, 9</p>';

const LONG = `<style>
  .row { font-size: 22px; margin-bottom: 14px; }
  .box { height: 60px; border: 2px solid #9edcc9; margin-top: 6px; }
</style>
${Array.from({ length: 9 }, (_, i) => `<div class="row">(${i + 1}) ${i} + ${i} = ____<div class="box"></div></div>`).join('\n')}`;

// Pasted CSS that used to shrink, move or restyle the header.
const HOSTILE = `<!DOCTYPE html><html><head><style>
  * { margin: 0 !important; padding: 0 !important; box-sizing: content-box !important;
      font: italic 24px/2 'Comic Sans MS', cursive !important; color: red !important;
      text-transform: uppercase !important; letter-spacing: 2px !important; text-align: center !important;
      background: #ffe !important; border: 1px solid green !important; outline: 2px dotted orange !important;
      direction: rtl !important; unicode-bidi: bidi-override !important; -webkit-text-fill-color: purple !important; }
  html, body, :root, html body { zoom: .8 !important; scale: .9 !important; transform: scale(.9) !important;
      width: 600px !important; margin: 40px !important; display: grid !important; columns: 2 !important;
      writing-mode: vertical-rl !important; overflow-y: scroll !important; }
  body::before { content: "BANNER" !important; display: block !important; height: 100px !important; }
  div { display: grid !important; gap: 20px !important; align-items: center !important; zoom: 1.2 !important; }
  span { font-size: 30px !important; display: inline-block !important; }
  img { width: 100% !important; border-radius: 50% !important; }
  td { padding: 12px !important; font-size: 30px !important; }
  *::before, *::after { content: "*" !important; }
  .ws-page, .ws-header, .ws-footer, .ws-body, .ws-body-content, .ws-grade-table td,
  .ws-activity-id, .ws-vertical-copyright { display: none !important; }
  .cover { position: absolute !important; top: -150px !important; left: -40px !important;
      width: 900px !important; height: 120px !important; background: red !important; }
</style></head><body>
<div class="cover">tries to cover the header</div>
<table><tr><td>1</td><td>2</td></tr></table>
<p><span>Write</span> the missing numbers.</p>
</body></html>`;

const TEMPLATES = [
  ['English', wrapInTemplate],
  ['Sinhala', wrapInSinhalaTemplate],
];
const CHROME = ['ws-template-header', 'ws-template-footer', 'ws-template-copyright'];

let browser;
before(async () => {
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
});
after(async () => {
  await browser?.close();
  await closeBrowser();
});

async function openPage() {
  const page = await browser.newPage();
  await page.setViewport({ width: 816, height: 1054 });
  await page.setRequestInterception(true);
  page.on('request', (req) => (req.url().startsWith('data:') ? req.continue() : req.abort()));
  return page;
}

const withAssets = (html) => html
  .replaceAll('src="logo.jpg"', `src="${LOGO}"`)
  .replaceAll('src="watermark.svg"', `src="${WATERMARK}"`);

// Records the PAGE_SCALED messages the fit script sends to the editor canvas.
const FIT_RECORDER = `<script>
  window.__fits = [];
  addEventListener('message', (e) => { if (e.data && e.data.type === 'PAGE_SCALED') window.__fits.push(e.data); });
</script>`;

// Editor preview: the wrapped worksheet plus the fit script the canvas injects.
async function renderPreview(wrapped) {
  const page = await openPage();
  const html = withAssets(wrapped)
    .replace('<head>', `<head>${FIT_RECORDER}`)
    .replace('</body>', `${buildScaleToFitScript()}</body>`);
  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__fits.length > 0);
  // Wait until the script stops refitting.
  let count = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, 600));
    const now = await page.evaluate(() => window.__fits.length);
    if (now === count) break;
    count = now;
  }
  const fit = await page.evaluate(() => window.__fits[window.__fits.length - 1]);
  return { page, scale: fit.scaleFactor, pageHeight: fit.height };
}

// PDF export and printing: Letter frame CSS plus the same fit.
async function renderExport(wrapped) {
  const page = await openPage();
  await page.setContent(withAssets(wrapped), { waitUntil: 'load' });
  await page.emulateMediaType('print');
  await page.addStyleTag({ content: buildExportFrameCSS() });
  const fit = await page.evaluate(fitWorksheetToPage, {
    pageHeight: PRINT_PAGE_HEIGHT_PX,
    minScale: MIN_CONTENT_SCALE,
    styleId: 'ws-pdf-scale',
  });
  return { page, scale: fit.scale, pageHeight: fit.height };
}

// Whole pixels inside each element's box. Pixels shared with a neighbour (the body area
// below the header, say) belong to that neighbour, where worksheet content may paint.
async function chromeBoxes(page) {
  return page.evaluate((ids) => Object.fromEntries(ids.map((id) => {
    const r = document.getElementById(id).getBoundingClientRect();
    const x = Math.ceil(r.left);
    const y = Math.ceil(r.top);
    return [id, { x, y, width: Math.floor(r.right) - x, height: Math.floor(r.bottom) - y }];
  })), CHROME);
}

async function screenshots(page, boxes) {
  const shots = {};
  for (const [id, clip] of Object.entries(boxes)) shots[id] = await page.screenshot({ clip });
  return shots;
}

for (const [language, wrap] of TEMPLATES) {
  describe(`${language} template`, () => {
    for (const [path, render] of [['editor preview', renderPreview], ['PDF/print export', renderExport]]) {
      test(`${path}: header, footer and copyright never change`, async () => {
        const reference = await render(wrap(SHORT));
        assert.equal(reference.scale, 1, 'short content needs no fitting');
        const boxes = await chromeBoxes(reference.page);
        const expected = await screenshots(reference.page, boxes);
        await reference.page.close();

        for (const [name, html] of [['long content', LONG], ['hostile CSS', HOSTILE]]) {
          const sample = await render(wrap(html));
          assert.deepEqual(await chromeBoxes(sample.page), boxes, `${name}: header/footer moved or resized`);
          const actual = await screenshots(sample.page, boxes);
          for (const id of CHROME) {
            assert.ok(actual[id].equals(expected[id]), `${name}: #${id} looks different from the standard`);
          }
          await sample.page.close();
        }
      });
    }

    // The standard header in absolute terms, so a change to the template itself is
    // caught too (the comparisons above only see changes caused by content). These
    // follow from the template CSS: 7mm/12mm padding, a 140px logo (2811x968 image),
    // a 120px left column (it squeezes the 40px grade cells to ~38.9px) and a 15px gap.
    test('header has the standard size and layout', async () => {
      const { page } = await renderPreview(wrap(SHORT));
      const box = await page.evaluate(() => {
        const rect = (selector) => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom };
        };
        return {
          page: rect('#ws-template-page'),
          header: rect('#ws-template-header'),
          logo: rect('#ws-template-header .ws-header-left img'),
          titles: rect('#ws-template-header .ws-header-mid'),
          cell: rect('#ws-template-header .ws-grade-table td'),
          footer: rect('#ws-template-footer'),
        };
      });
      const near = (actual, expected, what) => {
        assert.ok(Math.abs(actual - expected) < 0.5, `${what} is ${actual.toFixed(2)}, expected ${expected}`);
      };
      near(box.header.height, 175.55, 'header height');
      near(box.logo.x, 35.35, 'logo left');
      near(box.logo.y, 26.46, 'logo top');
      near(box.logo.width, 140, 'logo width');
      near(box.logo.height, 48.21, 'logo height');
      near(box.titles.x, 180.35, 'title block left');
      near(box.cell.width, 38.9, 'grade cell width');
      near(box.cell.height, 35, 'grade cell height');
      near(box.footer.bottom, box.page.bottom, 'footer bottom');
      await page.close();
    });

    test('long content is zoomed out to fit one page', async () => {
      const preview = await renderPreview(wrap(LONG));
      assert.ok(preview.scale < 1, `expected the content to be fitted, got scale ${preview.scale}`);
      assert.equal(preview.pageHeight, 1054, 'the editor page should stay one Letter sheet');
      await preview.page.close();
    });
  });
}

test('PDF export of long content is a single Letter page', async () => {
  const pdf = await generatePDFFromHTML(wrapInTemplate(LONG));
  const pages = pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || [];
  assert.equal(pages.length, 1);
});
