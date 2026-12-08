import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
// Same page-fit code the editor preview runs, so the PDF matches what the user saw.
import {
  fitWorksheetToPage,
  buildExportFrameCSS,
  PRINT_PAGE_HEIGHT_PX,
  MIN_CONTENT_SCALE,
} from '../../frontend/src/engine/pageFit.js';
import { wrapInTemplate } from '../../frontend/src/engine/templateWrapper.js';
import {
  closeBrowser,
  firstLine,
  lastBrowserLaunch,
  leaseBrowser,
  PdfEngineError,
  resourceProblem,
  runningBrowser,
  serverResources,
  setupProblem,
  unusedChromeBuilds,
} from './pdfBrowser.js';

export { closeBrowser };

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Selector list for part of the template header/footer in both current documents
 * (ID-anchored, matching the template's own rules) and documents wrapped before the
 * IDs existed. Anchored to the template structure, so pasted content that reuses a
 * class name such as "ws-footer" is not restyled.
 */
function templateSelector(id, legacyClass, descendant = '') {
  const tail = descendant ? ` ${descendant}` : '';
  return `#${id}${tail}, .ws-page > .${legacyClass}${tail}`;
}
const HEADER = (descendant) => templateSelector('ws-template-header', 'ws-header', descendant);
const FOOTER = (descendant) => templateSelector('ws-template-footer', 'ws-footer', descendant);
const COPYRIGHT = templateSelector('ws-template-copyright', 'ws-vertical-copyright');

/**
 * How long images and fonts get to load. Worksheets link images and fonts on other
 * servers (S3, Google Fonts, any site a pasted worksheet uses). Waiting for every one
 * of them with a hard timeout made the whole export fail whenever a single one was slow
 * or never answered. Now the PDF is made from whatever has loaded by then. 30s is what
 * the export used to wait before failing, so nothing that made it in before is left
 * out now (a large S3 image can take over 20s on a slow connection).
 */
const RESOURCE_TIMEOUT_MS = 30000;
const FONT_TIMEOUT_MS = 5000;

/**
 * Time limits for the rest. A Chrome that stopped responding used to hold an export for
 * minutes and end in Cloudflare's "timed out" page. Now every step has a limit, and a
 * failed export is tried again in a fresh browser, all within TOTAL_TIME_MS, so the user
 * always gets an answer before Cloudflare gives up at 100s.
 */
const TOTAL_TIME_MS = 85000;
const STEP_TIMEOUT_MS = 15000; // steps that normally take well under a second
const PRINT_TIMEOUT_MS = 25000; // printing normally takes 1 to 3s
const AFTER_LOAD_MS = 12000; // kept free for the steps after loading
const RETRY_MIN_MS = 15000; // a retry needs at least this long
const QUEUE_WAIT_MS = 30000; // longest wait for a free export slot

/** The self-test result is reused for this long, so the health URL cannot overload Chrome. */
const CHECK_MAX_AGE_MS = 60000;

let engineStatus = null;
let engineCheck = null;

/**
 * Whether PDF export works on this server: exports a tiny worksheet the normal way.
 * Runs at startup (see index.js) and behind GET /api/health/pdf, at most once a minute;
 * concurrent callers share one run.
 *
 * @returns {Promise<{ok: boolean, browser?: string, version?: string, error?: string,
 *   hint?: string, server: object, chrome?: object, unusedChromeBuilds?: string[], node: string,
 *   ms: number, checkedAt: string}>}
 */
export function checkPdfEngine() {
  if (engineCheck) return engineCheck;
  if (engineStatus && Date.now() - Date.parse(engineStatus.checkedAt) < CHECK_MAX_AGE_MS) {
    return Promise.resolve(engineStatus);
  }
  engineCheck = (async () => {
    const started = Date.now();
    try {
      await generatePDFFromHTML(wrapInTemplate('<p>(1) PDF check</p>'), { resourceTimeout: 5000 });
      const { name, version } = runningBrowser() || {};
      engineStatus = { ok: true, browser: name, version };
    } catch (err) {
      engineStatus = { ok: false, error: err.message, hint: pdfFixHint(err) || 'See the server log for the full error.' };
    }
    engineStatus.server = serverResources();
    const launch = lastBrowserLaunch();
    if (launch) {
      engineStatus.chrome = {
        sharedMemory: launch.sharedMemory,
        profileFolder: launch.profileFolder,
        notStarted: launch.unavailable.map((f) => `${f.name}: ${f.message}`),
      };
    }
    const unused = await unusedChromeBuilds();
    if (unused.length) engineStatus.unusedChromeBuilds = unused;
    engineStatus.node = process.version;
    engineStatus.ms = Date.now() - started;
    engineStatus.checkedAt = new Date().toISOString();
    engineCheck = null;
    return engineStatus;
  })();
  return engineCheck;
}

/**
 * Helper to convert local images to Base64 Data URIs
 */
function getBase64Image(fileName, mimeType) {
  try {
    const filePath = join(__dirname, '..', '..', 'frontend', 'public', fileName);
    const fileData = readFileSync(filePath);
    return `data:${mimeType};base64,${fileData.toString('base64')}`;
  } catch (err) {
    console.error(`Failed to load image for PDF: ${fileName}`, err.message);
    return null;
  }
}

/**
 * How to fix the server for a failed export, or null when the cause is not the server
 * setup: a missing or broken Chrome, an old Node.js, too little memory or disk.
 */
export function pdfFixHint(err) {
  if (err instanceof PdfEngineError) return err.hint;
  return setupProblem() || resourceProblem();
}

/**
 * Convert an HTML string to a PDF.
 *   1. Set viewport to Letter width (216mm ≈ 816px at 96dpi)
 *   2. Load the worksheet, giving images and fonts a fixed time to arrive
 *   3. Inject the Letter page-frame CSS shared with browser printing
 *   4. Fit the worksheet content between the header and footer with the same
 *      fitWorksheetToPage() the editor preview uses (header and footer never scale)
 *   5. Generate the PDF
 *
 * If the export fails (Chrome crashed, stopped responding, or could not print), it is
 * tried once more in a fresh browser, of another kind if there is one. Throws a
 * PdfEngineError (with a `hint` for fixing the server) if no browser can start, and a
 * PdfBusyError if the server is too busy with other exports.
 *
 * @param {string} html - Full HTML document string
 * @param {{resourceTimeout?: number}} [options] resourceTimeout: ms images and fonts
 *   get to load (default 30s)
 * @returns {Promise<{pdf: Buffer, missingImages: string[]}>} the PDF, and the addresses
 *   of images that could not be loaded in time and are left out of it
 */
export async function generatePDFFromHTML(html, options = {}) {
  const deadline = Date.now() + TOTAL_TIME_MS;
  let firstFailure = null;
  for (;;) {
    const lease = await leaseBrowser({ waitMs: Math.min(QUEUE_WAIT_MS, deadline - Date.now() - RETRY_MIN_MS) });
    const run = { deadline, step: 'opening a page' };
    try {
      const result = await renderPDF(lease.browser, html, options, run);
      lease.release();
      return result;
    } catch (err) {
      lease.release(true);
      const failure = `${firstLine(err.message)} (while ${run.step}, in ${lease.engine})`;
      if (firstFailure || deadline - Date.now() < RETRY_MIN_MS) {
        throw new Error(firstFailure ? `${failure}; the first try: ${firstFailure}` : failure, { cause: err });
      }
      console.warn(`PDF export failed: ${failure}. Trying again in a fresh browser.`);
      firstFailure = failure;
    }
  }
}

/**
 * Runs one step of an export within `ms` (and the export's deadline), recording its name
 * in `run.step` for the error message.
 */
async function step(run, name, work, ms = STEP_TIMEOUT_MS) {
  run.step = name;
  const limit = Math.min(ms, run.deadline - Date.now());
  if (limit <= 0) throw new Error('Ran out of time');
  const task = Promise.resolve().then(work);
  task.catch(() => {}); // may fail after the time is up, when nothing waits for it
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Chrome did not respond within ${Math.round(limit / 1000)} s`)), limit);
  });
  try {
    return await Promise.race([task, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function renderPDF(browser, html, { resourceTimeout = RESOURCE_TIMEOUT_MS } = {}, run) {
  const page = await step(run, 'opening a page', () => browser.newPage());

  try {
    // ── Step 1: Inline images as Base64 Data URIs ──
    let processedHtml = html;

    const logoBase64 = getBase64Image('logo.jpg', 'image/jpeg');
    if (logoBase64) {
      processedHtml = processedHtml.replace(/src=["']\/?logo\.jpg["']/g, `src="${logoBase64}"`);
    }

    const watermarkBase64 = getBase64Image('watermark.svg', 'image/svg+xml');
    if (watermarkBase64) {
      processedHtml = processedHtml.replace(/src=["']\/?watermark\.svg["']/g, `src="${watermarkBase64}"`);
    }

    // ── Step 1b: Inject Google Fonts <link> tags for consistent rendering on all environments ──
    // ROOT CAUSE: On localhost (Windows), 'Times New Roman' is a system font and the OS provides
    // Sinhala fallback fonts (e.g., 'Iskoola Pota'). On AWS (Linux), NEITHER exists — headless
    // Chromium falls back to generic serif/sans-serif which looks completely different.
    //
    // FIX: Inject <link> tags (NOT @import which is unreliable in headless Chromium) for:
    //   - Poppins: Header font
    //   - Tinos: Metrically identical to Times New Roman (footer/copyright)
    //   - Noto Sans Sinhala: For Sinhala character rendering (no system Sinhala fonts on Linux)

    // Detect if this is a Sinhala worksheet
    const isSinhala = processedHtml.includes('Noto Sans Sinhala') || 
                      processedHtml.includes('Noto+Sans+Sinhala') ||
                      processedHtml.includes('ws-eng-text');

    const fontLinks = `
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700&family=Tinos:ital,wght@0,400;0,700;1,400;1,700&family=Noto+Sans+Sinhala:wght@300;400;500;600;700&family=Noto+Serif+Sinhala:wght@300;400;500;600;700&display=block" rel="stylesheet">
    `;

    // Selectors match the template's own ID-anchored rules (and the class-based rules of
    // older documents) at equal or higher specificity; injected last, these win.
    const fontOverrides = `
      <style id="ws-pdf-font-overrides">
        /* ── Footer & Copyright: Use Tinos (Google's TNR equivalent) ── */
        ${FOOTER()}, ${FOOTER('*')}, ${COPYRIGHT} {
          font-family: 'Tinos', 'Times New Roman', Times, serif !important;
        }
        ${FOOTER('.ws-eng-text')} {
          font-family: 'Tinos', 'Times New Roman', Times, serif !important;
        }
        ${FOOTER('.ws-footer-info')} {
          font-size: 9pt !important;
          font-weight: 400 !important;
        }
        ${COPYRIGHT} {
          font-size: 7pt !important;
          font-weight: 400 !important;
        }

        /* ── Header: Poppins + Sinhala fallback ── */
        ${HEADER()}, ${HEADER('*')} {
          font-family: 'Poppins', ${isSinhala ? "'Noto Sans Sinhala', " : ""}Arial, sans-serif !important;
        }
        ${HEADER('.ws-activity-id')} {
          font-size: 15px !important;
          font-weight: 700 !important;
        }
        ${HEADER('.ws-activity-title')} {
          font-size: 14px !important;
          font-weight: 700 !important;
        }
        ${HEADER('.ws-form-row')} {
          font-size: 12px !important;
        }

        ${isSinhala ? `
        /* ── Sinhala footer: Use Noto SERIF Sinhala to match Tinos/Times New Roman serif look ── */
        ${FOOTER('.ws-footer-info span:not(.ws-eng-text)')} {
          font-family: 'Noto Serif Sinhala', 'Tinos', 'Times New Roman', serif !important;
        }
        ${COPYRIGHT} {
          font-family: 'Noto Serif Sinhala', 'Tinos', 'Times New Roman', serif !important;
        }
        /* ── Sinhala body: Keep sans-serif for body/header ── */
        body {
          font-family: 'Noto Sans Sinhala', 'Poppins', Arial, sans-serif !important;
        }
        ` : ''}
      </style>
    `;

    // Inject <link> tags BEFORE </head> — <link> is more reliable than @import in headless Chromium
    if (processedHtml.includes('</head>')) {
      processedHtml = processedHtml.replace('</head>', fontLinks + fontOverrides + '</head>');
    } else if (processedHtml.includes('<body')) {
      processedHtml = processedHtml.replace('<body', fontLinks + fontOverrides + '<body');
    }

    // ── Step 2: Set viewport to exact Letter dimensions (matches frontend iframe width:216mm) ──
    await step(run, 'setting up the page', () => page.setViewport({
      width: 816,   // 216mm at 96dpi
      height: 1054, // 279mm at 96dpi
      deviceScaleFactor: 1,
    }));

    // ── Step 3: Load the worksheet, giving its images and fonts a fixed time ──
    // Chrome's own networkidle0 waits until downloads have really finished (Puppeteer's
    // waitForNetworkIdle() does not: it counts a large image as done once its headers
    // arrive). Running out of time is not an error: the PDF is made from what has loaded.
    const loadTimeout = Math.max(2000, Math.min(resourceTimeout, run.deadline - Date.now() - AFTER_LOAD_MS));
    try {
      await step(run, 'loading the worksheet', () => page.setContent(processedHtml, {
        waitUntil: ['domcontentloaded', 'networkidle0'],
        timeout: loadTimeout,
      }), loadTimeout + 5000);
    } catch (err) {
      if (err.name !== 'TimeoutError') throw err;
      // The worksheet's own HTML must have been read; only its images and fonts may lag
      const stillReading = await step(run, 'loading the worksheet',
        () => page.evaluate(() => document.readyState === 'loading'), 5000);
      if (stillReading) throw err;
      console.warn(`PDF export: some images or fonts were still loading after ${loadTimeout} ms`);
    }

    // ── Step 4: Emulate print media for correct CSS rules ──
    await step(run, 'preparing to print', () => page.emulateMediaType('print'));

    // ── Step 5: Strip @page CSS rules + inject base Letter layout CSS ──
    // Puppeteer's format:'Letter' with preferCSSPageSize:false is the sole authority
    // on page size. Remove any @page rules that could conflict.
    await step(run, 'preparing to print', () => page.evaluate((frameCss) => {
      // Remove @page rules from all stylesheets to prevent conflicts
      for (const sheet of document.styleSheets) {
        try {
          const rules = sheet.cssRules || sheet.rules;
          for (let i = rules.length - 1; i >= 0; i--) {
            if (rules[i].type === CSSRule.PAGE_RULE) {
              sheet.deleteRule(i);
            }
          }
        } catch (e) { /* cross-origin stylesheets — ignore */ }
      }

      // Also neutralize any @media print rules that break flex layout
      for (const sheet of document.styleSheets) {
        try {
          const rules = sheet.cssRules || sheet.rules;
          for (let i = rules.length - 1; i >= 0; i--) {
            if (rules[i].type === CSSRule.MEDIA_RULE &&
                rules[i].conditionText && rules[i].conditionText.includes('print')) {
              sheet.deleteRule(i);
            }
          }
        } catch (e) { /* cross-origin — ignore */ }
      }

      // --- Lock the template page to one Letter sheet (no @page — Puppeteer sets the size) ---
      const baseStyle = document.createElement('style');
      baseStyle.id = 'ws-pdf-base';
      baseStyle.textContent = frameCss;
      document.head.appendChild(baseStyle);
    }, buildExportFrameCSS({ includePageRule: false })));

    // ── Step 5b: Wait for the fonts, now that the print styles are in place ──
    // Polled from here: a wait inside the page (document.fonts.ready, or a timer there)
    // can hang for good if a font download never ends. document.fonts.ready resolves too
    // early on some systems, so the template fonts are also checked one by one.
    const requiredFonts = ['Poppins', 'Tinos'];
    if (isSinhala) requiredFonts.push('Noto Sans Sinhala', 'Noto Serif Sinhala');
    await step(run, 'loading fonts', async () => {
      const until = Date.now() + FONT_TIMEOUT_MS;
      for (;;) {
        const ready = await page.evaluate((fonts) => !document.fonts || (document.fonts.status === 'loaded' &&
          fonts.every((f) => document.fonts.check(`16px "${f}"`))), requiredFonts);
        if (ready || Date.now() > until) return;
        await sleep(200);
      }
    }, FONT_TIMEOUT_MS + STEP_TIMEOUT_MS);

    // Stop whatever is still downloading, so nothing changes the layout after it has
    // been measured. Images that did not arrive are hidden rather than printed as a
    // broken-image icon, and reported so the user knows the PDF is missing them.
    const missingImages = await step(run, 'checking images', () => page.evaluate(() => {
      window.stop();
      const missing = [];
      for (const img of document.images) {
        if (!img.getAttribute('src') || img.naturalWidth > 0) continue;
        missing.push(img.currentSrc || img.src);
        img.style.setProperty('visibility', 'hidden', 'important');
      }
      return missing;
    }));
    if (missingImages.length) {
      console.warn(`PDF export: ${missingImages.length} image(s) could not be loaded:`, missingImages.map(shortUrl));
    }

    // Final settle time — let the renderer apply fonts to all glyphs
    await sleep(1000);

    // ── Step 5c: Fit the content between header and footer (header/footer never scale) ──
    await step(run, 'fitting the worksheet to the page', () => page.evaluate(fitWorksheetToPage, {
      pageHeight: PRINT_PAGE_HEIGHT_PX,
      minScale: MIN_CONTENT_SCALE,
      styleId: 'ws-pdf-scale',
    }));

    // ── Step 6: Generate PDF ──
    // format:'Letter' = exactly 612×792pt (216mm × 279mm)
    // preferCSSPageSize:false ensures Puppeteer's format is the sole authority
    const pdfBuffer = await step(run, 'printing the PDF', () => page.pdf({
      format: 'Letter',
      printBackground: true,
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
      preferCSSPageSize: false,
      // The fonts were waited for above. Puppeteer's own wait (document.fonts.ready)
      // has no limit of its own and can hang the export.
      waitForFonts: false,
      // Accessibility tags and an outline make Chrome do much more work while printing,
      // more than a small server may manage. A printed worksheet does not need them.
      tagged: false,
      outline: false,
      timeout: 0, // limited by step()
    }), PRINT_TIMEOUT_MS);

    return { pdf: Buffer.from(pdfBuffer), missingImages };
  } finally {
    // A broken browser may never close the page; that must not hold up or hide the real
    // error (the browser itself is replaced after a failure)
    await Promise.race([page.close().catch(() => {}), sleep(3000)]);
  }
}

/** An image address short enough for a log line (data: URLs can be megabytes long). */
function shortUrl(url) {
  return url.length > 120 ? `${url.slice(0, 117)}...` : url;
}
