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
import { closeBrowser, dropBrowser, getBrowser, runningBrowser, setupProblem } from './pdfBrowser.js';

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
 * out now (a large S3 image can take over 20s on a slow connection). With the font check
 * the worst case stays near 40s, well under Cloudflare's 100s limit.
 */
const RESOURCE_TIMEOUT_MS = 30000;
const FONT_TIMEOUT_MS = 5000;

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
 *   hint?: string, node: string, ms: number, checkedAt: string}>}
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
      engineStatus = {
        ok: false,
        error: err.message,
        hint: err.hint || setupProblem() || 'See the server log for the full error.',
      };
    }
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
 * Convert an HTML string to a PDF.
 *   1. Set viewport to Letter width (216mm ≈ 816px at 96dpi)
 *   2. Load the worksheet, giving images and fonts a fixed time to arrive
 *   3. Inject the Letter page-frame CSS shared with browser printing
 *   4. Fit the worksheet content between the header and footer with the same
 *      fitWorksheetToPage() the editor preview uses (header and footer never scale)
 *   5. Generate the PDF
 *
 * If the browser crashes during the export (out of memory, say), it is retried once in
 * a fresh browser. If no browser can start at all, it throws a PdfEngineError whose
 * `hint` says how to fix the server.
 *
 * @param {string} html - Full HTML document string
 * @param {{resourceTimeout?: number}} [options] resourceTimeout: ms images and fonts
 *   get to load (default 30s)
 * @returns {Promise<{pdf: Buffer, missingImages: string[]}>} the PDF, and the addresses
 *   of images that could not be loaded in time and are left out of it
 */
export async function generatePDFFromHTML(html, options = {}) {
  for (let attempt = 1; ; attempt++) {
    const browser = await getBrowser();
    try {
      return await renderPDF(browser, html, options);
    } catch (err) {
      if (browser.connected || attempt > 1) throw err;
      console.warn('PDF browser crashed, retrying in a new one:', err.message);
      await dropBrowser(browser);
    }
  }
}

async function renderPDF(browser, html, { resourceTimeout = RESOURCE_TIMEOUT_MS } = {}) {
  const page = await browser.newPage();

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
    await page.setViewport({
      width: 816,   // 216mm at 96dpi
      height: 1054, // 279mm at 96dpi
      deviceScaleFactor: 1,
    });

    // ── Step 3: Load the worksheet, giving its images and fonts a fixed time ──
    // Chrome's own networkidle0 waits until downloads have really finished (Puppeteer's
    // waitForNetworkIdle() does not: it counts a large image as done once its headers
    // arrive). Running out of time is not an error: the PDF is made from what has loaded.
    try {
      await page.setContent(processedHtml, {
        waitUntil: ['domcontentloaded', 'networkidle0'],
        timeout: resourceTimeout,
      });
    } catch (err) {
      if (err.name !== 'TimeoutError') throw err;
      // The worksheet's own HTML must have been read; only its images and fonts may lag
      if (await page.evaluate(() => document.readyState === 'loading')) throw err;
      console.warn(`PDF export: some images or fonts were still loading after ${resourceTimeout} ms`);
    }

    // document.fonts.ready resolves too early on some systems, so also check that the
    // template fonts are really available (bounded, like everything else here).
    const requiredFonts = ['Poppins', 'Tinos'];
    if (isSinhala) requiredFonts.push('Noto Sans Sinhala', 'Noto Serif Sinhala');
    await page.evaluate(async (fonts, timeoutMs) => {
      if (!document.fonts) return;
      const deadline = Date.now() + timeoutMs;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      await Promise.race([document.fonts.ready, sleep(timeoutMs)]);
      while (Date.now() < deadline && !fonts.every((f) => document.fonts.check(`16px "${f}"`))) {
        await sleep(200);
      }
    }, requiredFonts, FONT_TIMEOUT_MS);

    // Stop whatever is still downloading, so nothing changes the layout after it has
    // been measured. Images that did not arrive are hidden rather than printed as a
    // broken-image icon, and reported so the user knows the PDF is missing them.
    const missingImages = await page.evaluate(() => {
      window.stop();
      const missing = [];
      for (const img of document.images) {
        if (!img.getAttribute('src') || img.naturalWidth > 0) continue;
        missing.push(img.currentSrc || img.src);
        img.style.setProperty('visibility', 'hidden', 'important');
      }
      return missing;
    });
    if (missingImages.length) {
      console.warn(`PDF export: ${missingImages.length} image(s) could not be loaded:`, missingImages.map(shortUrl));
    }

    // Final settle time — let the renderer apply fonts to all glyphs
    await new Promise((r) => setTimeout(r, 1000));

    // ── Step 4: Emulate print media for correct CSS rules ──
    await page.emulateMediaType('print');

    // ── Step 5: Strip @page CSS rules + inject base Letter layout CSS ──
    // Puppeteer's format:'Letter' with preferCSSPageSize:false is the sole authority
    // on page size. Remove any @page rules that could conflict.
    await page.evaluate((frameCss) => {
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
    }, buildExportFrameCSS({ includePageRule: false }));

    // ── Step 5b: Fit the content between header and footer (header/footer never scale) ──
    await page.evaluate(fitWorksheetToPage, {
      pageHeight: PRINT_PAGE_HEIGHT_PX,
      minScale: MIN_CONTENT_SCALE,
      styleId: 'ws-pdf-scale',
    });

    // ── Step 6: Generate PDF ──
    // format:'Letter' = exactly 612×792pt (216mm × 279mm)
    // preferCSSPageSize:false ensures Puppeteer's format is the sole authority
    const pdfBuffer = await page.pdf({
      format: 'Letter',
      printBackground: true,
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
      preferCSSPageSize: false,
      // Puppeteer's 30s default is tight for a small, busy server
      timeout: 60000,
    });

    return { pdf: Buffer.from(pdfBuffer), missingImages };
  } finally {
    // A crashed browser cannot close the page; that must not hide the real error
    await page.close().catch(() => {});
  }
}

/** An image address short enough for a log line (data: URLs can be megabytes long). */
function shortUrl(url) {
  return url.length > 120 ? `${url.slice(0, 117)}...` : url;
}
