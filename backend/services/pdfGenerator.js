import puppeteer from 'puppeteer';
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

let browserInstance = null;

/**
 * Get or launch a shared Puppeteer browser instance.
 * Reusing the browser avoids cold-start latency on each PDF generation.
 */
async function getBrowser() {
  if (browserInstance && browserInstance.connected) {
    return browserInstance;
  }
  browserInstance = await puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
    ],
  });
  return browserInstance;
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
 * Convert an HTML string to a PDF buffer.
 *   1. Set viewport to Letter width (216mm ≈ 816px at 96dpi)
 *   2. Inject the Letter page-frame CSS shared with browser printing
 *   3. Fit the worksheet content between the header and footer with the same
 *      fitWorksheetToPage() the editor preview uses (header and footer never scale)
 *   4. Generate the PDF
 *
 * @param {string} html - Full HTML document string
 * @returns {Promise<Buffer>} PDF as a Buffer
 */
export async function generatePDFFromHTML(html) {
  const browser = await getBrowser();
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

    // ── Step 3: Load content and wait for all resources ──
    await page.setContent(processedHtml, {
      waitUntil: ['networkidle0', 'domcontentloaded'],
      timeout: 30000,
    });

    // ── Step 3b: Robust font loading — wait until specific fonts are actually available ──
    // document.fonts.ready resolves too early on some systems. Instead, we actively
    // check that the required font families have loaded before proceeding.
    const requiredFonts = ['Poppins', 'Tinos'];
    if (isSinhala) requiredFonts.push('Noto Sans Sinhala', 'Noto Serif Sinhala');

    try {
      await page.evaluate(async (fonts) => {
        // Wait for the FontFaceSet to be ready first
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }

        // Then actively check each font family with a timeout
        const checkFont = (family) => {
          return new Promise((resolve) => {
            const maxAttempts = 20; // 20 × 500ms = 10 seconds max per font
            let attempts = 0;
            const check = () => {
              if (document.fonts && document.fonts.check(`16px "${family}"`)) {
                resolve(true);
              } else if (attempts++ < maxAttempts) {
                setTimeout(check, 500);
              } else {
                console.warn(`Font "${family}" did not load within timeout`);
                resolve(false);
              }
            };
            check();
          });
        };

        await Promise.all(fonts.map(f => checkFont(f)));
      }, requiredFonts);
    } catch (e) {
      console.warn('Font loading check failed, continuing with available fonts:', e.message);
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
    });

    return Buffer.from(pdfBuffer);
  } finally {
    await page.close();
  }
}

/**
 * Gracefully close the shared browser instance.
 */
export async function closeBrowser() {
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
  }
}
