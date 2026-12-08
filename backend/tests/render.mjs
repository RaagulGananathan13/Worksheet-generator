// Renders wrapped worksheets the way the editor preview and the PDF/print export do.
// Shared by the tests; not a test file itself.
//
// Network requests are blocked, so fonts fall back to system fonts; tests compare
// renders made in the same browser, so that does not matter.

import { readFileSync } from 'node:fs';
import { buildScaleToFitScript } from '../../frontend/src/engine/templateWrapper.js';
import {
  buildExportFrameCSS,
  fitWorksheetToPage,
  MIN_CONTENT_SCALE,
  PRINT_PAGE_HEIGHT_PX,
} from '../../frontend/src/engine/pageFit.js';

const asset = (file, type) => {
  const data = readFileSync(new URL(`../../frontend/public/${file}`, import.meta.url));
  return `data:${type};base64,${data.toString('base64')}`;
};
const LOGO = asset('logo.jpg', 'image/jpeg');
const WATERMARK = asset('watermark.svg', 'image/svg+xml');

const withAssets = (html) => html
  .replaceAll('src="logo.jpg"', `src="${LOGO}"`)
  .replaceAll('src="watermark.svg"', `src="${WATERMARK}"`);

export async function openPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 816, height: 1054 });
  await page.setRequestInterception(true);
  page.on('request', (req) => (req.url().startsWith('data:') ? req.continue() : req.abort()));
  return page;
}

// Records the PAGE_SCALED messages the fit script sends to the editor canvas.
const FIT_RECORDER = `<script>
  window.__fits = [];
  addEventListener('message', (e) => { if (e.data && e.data.type === 'PAGE_SCALED') window.__fits.push(e.data); });
</script>`;

// Editor preview: the wrapped worksheet plus the fit script the canvas injects.
export async function renderPreview(browser, wrapped) {
  const page = await openPage(browser);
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
export async function renderExport(browser, wrapped) {
  const page = await openPage(browser);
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

export const RENDERERS = [['editor preview', renderPreview], ['PDF/print export', renderExport]];
