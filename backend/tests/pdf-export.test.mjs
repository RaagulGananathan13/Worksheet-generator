// PDF export through Puppeteer, as POST /api/worksheets/generate-pdf runs it.
//
// Run from backend/: npm test

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import { wrapInTemplate } from '../../frontend/src/engine/templateWrapper.js';
import { checkPdfEngine, closeBrowser, generatePDFFromHTML } from '../services/pdfGenerator.js';
import { PdfEngineError, runningBrowser, storagePlan, unusedChromeBuilds } from '../services/pdfBrowser.js';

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
  assert.ok(status.server.totalMemoryMB > 0, 'reports the server memory');
});

test('several exports at once all succeed', async () => {
  const results = await Promise.all([1, 2, 3].map((n) => generatePDFFromHTML(wrapInTemplate(`<p>(${n}) Export ${n}</p>`))));
  for (const { pdf } of results) assert.equal(pageCount(pdf), 1);
});

// A Chrome that stops responding used to hold the export for minutes. A page whose script
// never ends keeps the renderer just as busy.
test('an export in a browser that stops responding fails fast, then the next one works', async () => {
  const started = Date.now();
  await assert.rejects(
    generatePDFFromHTML(wrapInTemplate('<p>(1) Busy</p><script>for (;;) {}</script>'), { resourceTimeout: 1000 }),
    (err) => {
      assert.match(err.message, /did not respond within \d+ s \(while loading the worksheet, in .+\); the first try: /);
      return true;
    },
  );
  assert.ok(Date.now() - started < 30000, `took ${Date.now() - started} ms`);

  const { pdf } = await generatePDFFromHTML(wrapInTemplate('<p>(1) Back to normal</p>'));
  assert.equal(pageCount(pdf), 1);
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

test('Chrome keeps its working files in /dev/shm when it has room and the disk does not', () => {
  const tmp = os.tmpdir();
  // A server like the live one: roomy /dev/shm, nearly full disk
  assert.deepEqual(storagePlan({ shmFreeMB: 454, tempFreeMB: 135 }), { sharedMemory: '/dev/shm', profileFolder: '/dev/shm' });
  // Plenty of both: shared memory in /dev/shm as Chrome normally does, profile on disk
  assert.deepEqual(storagePlan({ shmFreeMB: 2000, tempFreeMB: 50000 }), { sharedMemory: '/dev/shm', profileFolder: tmp });
  // A container's 64 MB /dev/shm is too small: everything in the temp folder
  assert.deepEqual(storagePlan({ shmFreeMB: 64, tempFreeMB: 135 }), { sharedMemory: tmp, profileFolder: tmp });
  // No /dev/shm (Windows, macOS)
  assert.deepEqual(storagePlan({ shmFreeMB: null, tempFreeMB: 50000 }), { sharedMemory: tmp, profileFolder: tmp });
});

test("a closed browser's profile folder is deleted", async () => {
  await generatePDFFromHTML(wrapInTemplate('<p>(1) Profile</p>'));
  const { profile } = runningBrowser();
  assert.ok(existsSync(profile), 'the browser has its own profile folder');
  await closeBrowser();
  assert.equal(existsSync(profile), false);
});

test('Chrome builds left by older Puppeteer versions are listed for deleting', async () => {
  const unused = await unusedChromeBuilds();
  assert.ok(Array.isArray(unused));
  for (const build of unused) assert.doesNotMatch(build, /149\.0\.7827\.22$/);
});
