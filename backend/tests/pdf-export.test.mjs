// PDF export through Puppeteer, as POST /api/worksheets/generate-pdf runs it.
//
// Run from backend/: npm test

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { wrapInTemplate } from '../../frontend/src/engine/templateWrapper.js';
import { checkPdfEngine, closeBrowser, generatePDFFromHTML } from '../services/pdfGenerator.js';
import { PdfEngineError } from '../services/pdfBrowser.js';

const LONG = `<style>
  .row { font-size: 22px; margin-bottom: 14px; }
  .box { height: 60px; border: 2px solid #9edcc9; margin-top: 6px; }
</style>
${Array.from({ length: 9 }, (_, i) => `<div class="row">(${i + 1}) ${i} + ${i} = ____<div class="box"></div></div>`).join('\n')}`;

const pageCount = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;

after(async () => {
  await closeBrowser();
});

test('PDF export of long content is a single Letter page', async () => {
  const { pdf, missingImages } = await generatePDFFromHTML(wrapInTemplate(LONG));
  assert.equal(pageCount(pdf), 1);
  assert.deepEqual(missingImages, [], 'the logo and watermarks must load');
});

// One slow image (a host that never answers) used to fail the whole export after 30s.
test('an image that never loads does not stop the PDF export', async () => {
  const server = createServer(() => {}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const slowImage = `http://127.0.0.1:${server.address().port}/picture.png`;
  try {
    const html = wrapInTemplate(`<p>(1) Look at the picture.</p><img src="${slowImage}" style="width:200px">`);
    const { pdf, missingImages } = await generatePDFFromHTML(html, { resourceTimeout: 1500 });
    assert.equal(pageCount(pdf), 1);
    assert.deepEqual(missingImages, [slowImage]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// What GET /api/health/pdf and the startup log report
test('the PDF self-test reports a working engine', async () => {
  const status = await checkPdfEngine();
  assert.equal(status.ok, true, `self-test failed: ${status.error}`);
  assert.match(status.version, /Chrome\/\d+/);
  assert.equal(status.node, process.version);
});

test('a browser that cannot start comes with a fix for the server', () => {
  const missingLibrary = new PdfEngineError([{
    name: "Puppeteer's Chrome",
    message: 'Failed to launch the browser process! chrome: error while loading shared libraries: libnss3.so: cannot open shared object file',
  }]);
  assert.match(missingLibrary.message, /libnss3/);
  assert.match(missingLibrary.hint, /libnss3\.so.*--install-deps/);

  const notInstalled = new PdfEngineError([{ name: "Puppeteer's Chrome", message: 'Could not find Chrome (ver. 149.0.7827.22).' }]);
  assert.match(notInstalled.hint, /npx puppeteer browsers install chrome-headless-shell/);
});
