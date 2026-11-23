/**
 * Template Wrapper Engine
 * Wraps user-uploaded worksheet HTML content inside the
 * GeniusBees template (header + body + footer).
 */

import { fitWorksheetToPage, EDITOR_PAGE_HEIGHT_PX, MIN_CONTENT_SCALE } from './pageFit.js';

/**
 * The page frame shared by the English and Sinhala templates: page, body area,
 * watermarks and content box, plus the reset of the header/footer roots. It also keeps
 * pasted worksheet CSS away from everything the template owns. Each template styles
 * its header and footer after it; those rules use the same selectors and must come
 * later to win.
 *
 * - html/body: box properties are locked with !important, so pasted rules such as
 *   `body { max-width: 800px; margin: auto }` or `body { zoom: .8 }` cannot resize or
 *   move the page (and the header with it).
 * - #ws-template-*: an ID outranks every selector in pasted CSS that has no ID.
 *   `all: revert` on the page, body area and content box discards pasted rules for
 *   generic selectors (div, img, *) and colliding class names, while inherited text
 *   styles still come from <body> as in the pasted document. `all: initial` on the
 *   header, footer and copyright roots also cuts that inheritance, and `all: revert`
 *   below them undoes pasted rules there too.
 * - These are normal declarations, so the editor's inline styles still win.
 *   Pasted rules marked !important can still get through.
 */
export const TEMPLATE_FRAME_CSS = `
  html,body{display:block!important;position:static!important;float:none!important;width:auto!important;min-width:0!important;max-width:none!important;margin:0!important;padding:0!important;border:0!important;zoom:1!important;transform:none!important}
  #ws-template-page{all:revert;display:flex;flex-direction:column;position:relative;width:100%;min-height:100%;margin:0;padding:0;background:#fff;box-sizing:border-box;zoom:1}

  /* ═══ BODY ═══ */
  #ws-template-page>.ws-body{all:revert;display:block;flex:1;position:relative;padding:10mm 12mm 10mm 12mm;box-sizing:border-box}
  #ws-template-page>.ws-body>.ws-wm-wrap{all:revert;display:block;position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:0}
  #ws-template-page>.ws-body>.ws-wm-wrap>.ws-wm{
    all:revert;
    position:absolute;width:180px;opacity:0.06;filter:grayscale(100%);
    pointer-events:none;user-select:none;transform:rotate(-15deg);
  }
  #ws-template-page>.ws-body>.ws-wm-wrap>.ws-wm1{top:20%;right:12%}
  #ws-template-page>.ws-body>.ws-wm-wrap>.ws-wm2{top:55%;left:8%}
  #ws-template-page>.ws-body>.ws-wm-wrap>.ws-wm3{bottom:10%;right:15%}
  #ws-template-page>.ws-body>.ws-body-content{all:revert;display:block;position:relative;z-index:1;box-sizing:border-box}
  /* Strip shadows/margins from user's original container */
  .ws-body-content>*{
    box-shadow:none!important;
    margin-top:0!important;
    border-radius:0!important;
  }
  .ws-body-content>div:first-child,
  .ws-body-content>section:first-child,
  .ws-body-content>main:first-child{
    margin:0!important;
    padding-top:0!important;
    box-shadow:none!important;
    border:none!important;
  }

  /* ═══ HEADER / FOOTER ROOTS ═══ */
  #ws-template-header,#ws-template-footer,#ws-template-copyright{all:initial;display:block;direction:ltr;box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  #ws-template-header *,#ws-template-footer *{all:revert;margin:0;padding:0;box-sizing:border-box}
  #ws-template-page::before,#ws-template-page::after,
  #ws-template-page>.ws-body::before,#ws-template-page>.ws-body::after,
  #ws-template-page>.ws-body>.ws-wm-wrap::before,#ws-template-page>.ws-body>.ws-wm-wrap::after,
  #ws-template-page>.ws-body>.ws-body-content::before,#ws-template-page>.ws-body>.ws-body-content::after,
  #ws-template-header::before,#ws-template-header::after,#ws-template-header *::before,#ws-template-header *::after,
  #ws-template-footer::before,#ws-template-footer::after,#ws-template-footer *::before,#ws-template-footer *::after,
  #ws-template-copyright::before,#ws-template-copyright::after{content:none}
`;

const TEMPLATE_CSS = `
  *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
  @page{size:216mm 279mm;margin:0}
  html{height:100%}
  body{
    font-family:'Poppins',Arial,sans-serif;
    background:#fff;
    margin:0;padding:0;
    height:100%;
    -webkit-print-color-adjust:exact;
    print-color-adjust:exact;
  }

  /* ═══ PAGE FRAME (shared with the Sinhala template) ═══ */
  ${TEMPLATE_FRAME_CSS}

  /* ═══ HEADER ═══ */
  #ws-template-header, #ws-template-header * { font-family: 'Poppins', Arial, sans-serif !important; }
  #ws-template-header { padding: 7mm 12mm 5mm 12mm; border-bottom: none; display: flex; gap: 15px; flex-shrink: 0; }
  #ws-template-header .ws-header-left { width: 120px; flex-shrink: 0; display: flex; flex-direction: column; gap: 12px; align-items: flex-start; }
  #ws-template-header .ws-header-left img { width: 140px; height: auto; display: block; margin-left: -10px; }
  #ws-template-header .ws-grade-table { border-collapse: collapse; margin-left: 4px; }
  #ws-template-header .ws-grade-table td { width: 40px; height: 35px; text-align: center; font-size: 18px; font-weight: 300; color: #555; border: none; }
  #ws-template-header .ws-grade-table tr:first-child td { border-bottom: 1px solid #777; }
  #ws-template-header .ws-grade-table td:not(:last-child) { border-right: 1px solid #777; }
  #ws-template-header .ws-header-mid { flex: 1 !important; padding: 0 15px !important; display: flex !important; flex-direction: column !important; justify-content: center !important; overflow: hidden !important; }
  #ws-template-header .ws-activity-id { font-size: 15px !important; font-weight: 700 !important; color: #111 !important; margin: 0 0 4px 0 !important; line-height: 1.2 !important; }
  #ws-template-header .ws-activity-title { font-size: 14px !important; font-weight: 700 !important; color: #111 !important; margin: 0 0 16px 0 !important; line-height: 1.2 !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #ws-template-header .ws-form-fields { display: flex !important; flex-direction: column !important; gap: 8px !important; margin: 0 !important; padding: 0 !important; width: 100% !important; }
  #ws-template-header .ws-form-row { display: flex !important; align-items: baseline !important; gap: 2px !important; font-size: 12px !important; color: #333 !important; width: 100% !important; margin: 0 !important; padding: 0 !important; line-height: 1.2 !important; }
  #ws-template-header .ws-f-label { font-weight: 400 !important; white-space: nowrap !important; color: #333 !important; }
  #ws-template-header .ws-f-line-dashed { flex: 1 !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; min-width: 20px !important; }
  #ws-template-header .ws-f-line-sm-dashed { width: 60px !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; }
  #ws-template-header .ws-d-line-dashed { width: 22px !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; }
  #ws-template-header .ws-d-line-y-dashed { width: 35px !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; }
  #ws-template-header .ws-d-sep { font-weight: 400 !important; margin: 0 4px !important; color: #333 !important; }
  #ws-template-header .ws-header-right { width: 125px; flex-shrink: 0; display: flex; align-items: flex-start; justify-content: flex-end; }

  /* ═══ FOOTER ═══ */
  #ws-template-footer, #ws-template-footer *, #ws-template-copyright { font-family: 'Tinos', 'Times New Roman', Times, serif !important; }
  #ws-template-footer {
    width: 100% !important;
    text-align: center !important;
    padding: 0 12mm 15px 12mm !important;
    color: #111 !important;
    flex-shrink: 0 !important;
    margin-top: auto !important;
    box-sizing: border-box !important;
  }
  #ws-template-footer .ws-footer-copyright {
    display: none !important;
  }
  #ws-template-footer .ws-footer-info {
    font-size: 9pt !important;
    display: flex !important;
    justify-content: space-between !important;
    width: 100% !important;
    align-items: center !important;
    font-weight: 400 !important;
  }
  #ws-template-footer .ws-footer-info span {
    white-space: nowrap !important;
  }
  #ws-template-copyright {
    position: absolute;
    left: -193px;
    width: 400px;
    top: 50%;
    text-align: center;
    transform: translateY(-50%) rotate(90deg);
    font-size: 7pt;
    font-weight: 400;
    color: #111;
    pointer-events: none;
    white-space: nowrap;
  }

  /* Last, so the page frame rules above cannot reset these */
  @media print{
    html,body{height:auto!important}
    body{background:none;margin:0;padding:0}
    /* CRITICAL: Keep flex layout in print — removing flex breaks footer pinning */
    #ws-template-page{margin:0;width:216mm;min-height:279mm;display:flex!important;flex-direction:column!important;overflow:hidden}
    #ws-template-header{break-inside:avoid;page-break-inside:avoid;flex-shrink:0!important}
    .ws-body{flex:1 1 auto!important;min-height:0!important;overflow:hidden!important}
    #ws-template-footer{break-inside:avoid;page-break-inside:avoid;flex-shrink:0!important;margin-top:auto!important}
    /* Keep footer-copyright hidden — matches preview (vertical sidebar handles copyright) */
    #ws-template-footer .ws-footer-copyright{display:none!important}
    /* Keep space-between — matches preview layout */
    #ws-template-footer .ws-footer-info{display:flex!important;width:100%!important;justify-content:space-between!important}
    .ws-body-content>*{break-inside:auto}
  }
`;

const TEMPLATE_HEADER = `
  <div class="ws-header" id="ws-template-header">
    <div class="ws-header-left">
      <img src="logo.jpg" alt="GeniusBees">
      <table class="ws-grade-table">
        <tr><td>A+</td><td>B+</td><td>C</td></tr>
        <tr><td>A</td><td>B</td><td>D</td></tr>
      </table>
    </div>
    <div class="ws-header-mid">
      <div class="ws-activity-id">Worksheet ID : 140100100001</div>
      <div class="ws-activity-title">Addition with two digit numbers</div>
      <div class="ws-form-fields">
        <div class="ws-form-row">
          <span class="ws-f-label">ID</span>
          <div class="ws-f-line-dashed"></div>
        </div>
        <div class="ws-form-row">
          <span class="ws-f-label">Name</span>
          <div class="ws-f-line-dashed"></div>
        </div>
        <div class="ws-form-row">
          <span class="ws-f-label">Date</span>
          <div class="ws-d-line-dashed"></div><span class="ws-d-sep">/</span><div class="ws-d-line-dashed"></div><span class="ws-d-sep">/</span><div class="ws-d-line-y-dashed"></div>
          <span class="ws-f-label" style="margin-left:4px">Start time</span>
          <div class="ws-f-line-dashed"></div>
          <span class="ws-f-label" style="margin-left:4px">Finish time</span>
          <div class="ws-f-line-dashed"></div>
        </div>
      </div>
    </div>
    <div class="ws-header-right"></div>
  </div>`;

const TEMPLATE_FOOTER = `
  <div class="ws-vertical-copyright" id="ws-template-copyright">Copyright&copy; 2026 GeniusBees Inc. All rights reserved.</div>
  <div class="ws-footer" id="ws-template-footer">
    <div class="ws-footer-info">
      <span>www.geniusbees.com</span>
      <span>info@geniusbees.com</span>
      <span>This worksheet is for the use of registered geniusbees.com students only.</span>
    </div>
  </div>`;

/**
 * Extract just the <body> inner content from full HTML.
 * If the HTML doesn't have <body>, return as-is.
 */
function extractBodyContent(html) {
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) return bodyMatch[1].trim();
  // If no body tag, check if it's a fragment
  if (!html.includes('<html') && !html.includes('<!DOCTYPE')) {
    return html.trim();
  }
  return html.trim();
}

/**
 * Extract <style> and <link> tags from <head> to preserve original CSS.
 */
function extractHeadStyles(html) {
  const styles = [];
  // Extract <style> blocks
  const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let match;
  while ((match = styleRegex.exec(html)) !== null) {
    styles.push(match[0]);
  }
  // Extract <link rel="stylesheet"> tags
  const linkRegex = /<link[^>]*rel=["']stylesheet["'][^>]*\/?>/gi;
  while ((match = linkRegex.exec(html)) !== null) {
    styles.push(match[0]);
  }
  return styles.join('\n');
}

/**
 * Wrap user HTML content inside the GeniusBees template.
 * Preserves original CSS while adding template structure.
 */
export function wrapInTemplate(userHTML) {
  const bodyContent = extractBodyContent(userHTML);
  const originalStyles = extractHeadStyles(userHTML);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>GeniusBees Worksheet</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&family=Tinos:ital,wght@0,400;0,700;1,400;1,700&display=swap" rel="stylesheet">
<style id="ws-template-css">${TEMPLATE_CSS}</style>
${originalStyles}
</head>
<body>
<div class="ws-page" id="ws-template-page">
${TEMPLATE_HEADER}
  <div class="ws-body">
    <div class="ws-wm-wrap">
      <img src="watermark.svg" class="ws-wm ws-wm1" alt="Watermark">
      <img src="watermark.svg" class="ws-wm ws-wm2" alt="Watermark">
      <img src="watermark.svg" class="ws-wm ws-wm3" alt="Watermark">
    </div>
    <div class="ws-body-content">
      ${bodyContent}
    </div>
  </div>
${TEMPLATE_FOOTER}
</div>
</body>
</html>`;
}

/**
 * True for <style> elements added by the template, the editor or an exporter rather
 * than written by the user, so unwrapping does not copy them into the user's source.
 * Shared with the Sinhala template.
 */
export function isTemplateOrEditorStyle(styleEl) {
  const id = styleEl.id || '';
  if (/^ws-(template-css|editor-styles|readonly-styles|scale-|pdf-|print-)/.test(id)) {
    return true;
  }
  // Template CSS of documents wrapped before the template <style> had an id
  const content = styleEl.textContent || '';
  return content.includes('.ws-page') && content.includes('.ws-header') &&
    content.includes('.ws-footer') && content.includes('@page');
}

/**
 * Unwrap user HTML content from the GeniusBees template.
 * This is the reverse of wrapInTemplate() — given the full template-wrapped
 * document (from draftHTML), it extracts just the user's body content
 * and any user-authored styles, returning a standalone HTML string.
 *
 * This ensures editor changes (inline styles from font-size, color, etc.)
 * are reflected back in the user's source code.
 */
export function unwrapFromTemplate(wrappedHTML) {
  if (!wrappedHTML) return '';

  // Use a DOM parser to reliably extract content
  const parser = new DOMParser();
  const doc = parser.parseFromString(wrappedHTML, 'text/html');

  // 1. Extract the user's body content from .ws-body-content
  const bodyContentEl = doc.querySelector('.ws-body-content');
  if (!bodyContentEl) {
    // Fallback: if no template structure found, return body innerHTML
    return doc.body ? doc.body.innerHTML.trim() : wrappedHTML;
  }
  const userBodyHTML = bodyContentEl.innerHTML.trim();

  // 2. Extract user styles (exclude template CSS and editor injections)
  const userStyles = [];
  doc.querySelectorAll('style').forEach((styleEl) => {
    if (isTemplateOrEditorStyle(styleEl)) return;
    // This is a user style — keep it
    userStyles.push(`<style>${styleEl.textContent || ''}</style>`);
  });

  // 3. Extract user stylesheet links (exclude Google Fonts Poppins from template)
  const userLinks = [];
  doc.querySelectorAll('link[rel="stylesheet"]').forEach((linkEl) => {
    const href = linkEl.getAttribute('href') || '';
    // Skip the template's Poppins font link
    if (href.includes('fonts.googleapis.com') && href.includes('Poppins') && !href.includes('Inter')) {
      return;
    }
    userLinks.push(linkEl.outerHTML);
  });

  // 4. Reconstruct a standalone HTML document
  const headContent = [...userLinks, ...userStyles].join('\n');

  if (headContent.trim()) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${headContent}
</head>
<body>
${userBodyHTML}
</body>
</html>`;
  }

  // If no styles/links, return just the body content (simpler source)
  return userBodyHTML;
}

/**
 * Get clean HTML from the editor iframe for export.
 * Uses draftHTML if available, falls back to originalHTML.
 */
export function getExportHTML(store) {
  const html = store.draftHTML || store.originalHTML;
  return html;
}

/**
 * Build the <script> the editor and read-only preview inject into their iframe.
 * It fits the worksheet content between the header and footer with the same
 * fitWorksheetToPage() the PDF export and printing use, so the preview matches the
 * output. The header and footer always keep their standard size.
 *
 * Posts { type:'PAGE_SCALED', height, naturalHeight, scaleFactor } to the parent so
 * the Canvas component can size the iframe to the page.
 */
export function buildScaleToFitScript() {
  const options = JSON.stringify({
    pageHeight: EDITOR_PAGE_HEIGHT_PX,
    minPageHeight: EDITOR_PAGE_HEIGHT_PX,
    minScale: MIN_CONTENT_SCALE,
    styleId: 'ws-scale-css',
  });
  return `
<script id="ws-scale-to-fit">
(function(){
  var fitWorksheetToPage = ${fitWorksheetToPage.toString()};
  var options = ${options};
  var timer = null;

  function fit(){
    timer = null;
    var result;
    try {
      result = fitWorksheetToPage(options, document);
    } catch (err) {
      if (window.console) console.error('Worksheet fit-to-page failed:', err);
      return;
    }
    window.parent.postMessage({
      type: 'PAGE_SCALED',
      height: Math.ceil(result.height),
      naturalHeight: result.naturalHeight,
      scaleFactor: result.scale
    }, '*');
  }
  function schedule(delay){
    if (timer) clearTimeout(timer);
    timer = setTimeout(fit, delay);
  }

  // First fit once web fonts are ready: text size depends on them.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function(){ schedule(150); });
  } else {
    schedule(400);
  }
  // Refit when images or late fonts arrive: an image without fixed dimensions
  // changes the content height when it loads.
  window.addEventListener('load', function(){ schedule(50); });
  document.addEventListener('load', function(e){
    if (e.target && e.target.tagName === 'IMG') schedule(100);
  }, true);
  if (document.fonts && document.fonts.addEventListener) {
    document.fonts.addEventListener('loadingdone', function(){ schedule(100); });
  }
  // Refit after editor changes (typing, dragging, property panel, delete, duplicate).
  // fitWorksheetToPage only writes to <head>, so it never re-triggers this observer.
  new MutationObserver(function(){ schedule(300); })
    .observe(document.body, { childList:true, subtree:true, characterData:true, attributes:true });
})();
` + `</${'script'}>`;
}

export { TEMPLATE_CSS, TEMPLATE_HEADER, TEMPLATE_FOOTER };
