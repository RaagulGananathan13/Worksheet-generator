// PDF export through Puppeteer, as POST /api/worksheets/generate-pdf runs it.
//
// Run from backend/: npm test

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { wrapInTemplate } from '../../frontend/src/engine/templateWrapper.js';
import { closeBrowser, generatePDFFromHTML } from '../services/pdfGenerator.js';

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
