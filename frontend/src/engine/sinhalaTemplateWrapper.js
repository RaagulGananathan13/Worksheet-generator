/**
 * Sinhala Template Wrapper Engine
 * Wraps user-uploaded worksheet HTML content inside the
 * GeniusBees Sinhala template (header + body + footer).
 *
 * This is the Sinhala counterpart of templateWrapper.js.
 * Uses 'Noto Sans Sinhala' for proper Sinhala Unicode rendering.
 */

import { TEMPLATE_FRAME_CSS, isTemplateOrEditorStyle } from './templateWrapper.js';

const SINHALA_TEMPLATE_CSS = `
  *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
  @page{size:216mm 279mm;margin:0}
  html{height:100%}
  body{
    font-family:'Noto Sans Sinhala','Iskoola Pota','Poppins',Arial,sans-serif;
    background:#fff;
    margin:0;padding:0;
    height:100%;
    -webkit-print-color-adjust:exact;
    print-color-adjust:exact;
  }

  /* ═══ PAGE FRAME (shared with the English template) ═══ */
  ${TEMPLATE_FRAME_CSS}

  /* ═══ HEADER ═══ */
  #ws-template-header, #ws-template-header * { font-family: 'Poppins', Arial, sans-serif !important; }
  #ws-template-header { padding: 7mm 12mm 5mm 12mm !important; border-bottom: none !important; display: flex !important; gap: 15px !important; flex-shrink: 0 !important; }
  #ws-template-header .ws-header-left { width: 120px !important; flex-shrink: 0 !important; display: flex !important; flex-direction: column !important; gap: 12px !important; align-items: flex-start !important; }
  #ws-template-header .ws-header-left img { width: 140px !important; height: auto !important; display: block !important; margin-left: -10px !important; }
  #ws-template-header .ws-grade-table { border-collapse: collapse !important; margin-left: 4px !important; font-family: 'Poppins', Arial, sans-serif !important; }
  #ws-template-header .ws-grade-table td { width: 40px !important; height: 35px !important; text-align: center !important; font-size: 18px !important; font-weight: 400 !important; color: #555 !important; border: none !important; font-family: 'Poppins', Arial, sans-serif !important; }
  #ws-template-header .ws-grade-table tr:first-child td { border-bottom: 1px solid #777 !important; }
  #ws-template-header .ws-grade-table td:not(:last-child) { border-right: 1px solid #777 !important; }
  #ws-template-header .ws-header-mid { flex: 1 !important; padding: 0 15px !important; display: flex !important; flex-direction: column !important; justify-content: center !important; overflow: hidden !important; }
  #ws-template-header .ws-activity-id { font-size: 15px !important; font-weight: 700 !important; color: #111 !important; margin: 0 0 4px 0 !important; line-height: 1.2 !important; }
  #ws-template-header .ws-activity-title { font-size: 14px !important; font-weight: 700 !important; color: #111 !important; margin: 0 0 16px 0 !important; line-height: 1.2 !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; }
  #ws-template-header .ws-form-fields { display: flex !important; flex-direction: column !important; gap: 8px !important; margin: 0 !important; padding: 0 !important; width: 100% !important; }
  #ws-template-header .ws-form-row { display: flex !important; align-items: baseline !important; gap: 2px !important; font-size: 12px !important; color: #333 !important; width: 100% !important; margin: 0 !important; padding: 0 !important; line-height: 1.2 !important; }
  #ws-template-header .ws-f-label { font-weight: 400 !important; white-space: nowrap !important; color: #333 !important; }
  #ws-template-header .ws-form-row .ws-f-label:not(:first-child) { margin-left: 4px !important; }
  #ws-template-header .ws-f-line-dashed { flex: 1 !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; min-width: 20px !important; }
  #ws-template-header .ws-f-line-sm-dashed { width: 60px !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; }
  #ws-template-header .ws-d-line-dashed { width: 22px !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; }
  #ws-template-header .ws-d-line-y-dashed { width: 35px !important; border-bottom: 1px dashed #555 !important; margin-bottom: 4px !important; }
  #ws-template-header .ws-d-sep { font-weight: 400 !important; margin: 0 4px !important; color: #333 !important; }
  #ws-template-header .ws-header-right { width: 125px !important; flex-shrink: 0 !important; display: flex !important; align-items: flex-start !important; justify-content: flex-end !important; }

  /* ═══ FOOTER ═══ */
  #ws-template-footer, #ws-template-footer *, #ws-template-copyright { font-family: 'Noto Serif Sinhala', 'Tinos', 'Times New Roman', Times, serif !important; }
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
  #ws-template-footer .ws-eng-text { font-family: 'Tinos', 'Times New Roman', Times, serif !important; }
  #ws-template-copyright {
    position: absolute !important;
    left: -193px !important;
    width: 400px !important;
    top: 50% !important;
    text-align: center !important;
    transform: translateY(-50%) rotate(90deg) !important;
    font-size: 7pt !important;
    font-weight: 400 !important;
    color: #111 !important;
    pointer-events: none !important;
    white-space: nowrap !important;
  }

  /* Last, so the page frame rules above cannot reset these */
  @media print{
    html,body{height:auto!important}
    body{background:none;margin:0;padding:0}
    #ws-template-page{margin:0!important;width:216mm!important;min-height:279mm!important;display:flex!important;flex-direction:column!important;overflow:hidden!important}
    #ws-template-header{break-inside:avoid!important;page-break-inside:avoid!important;flex-shrink:0!important}
    #ws-template-page>.ws-body{flex:1 1 auto!important;min-height:0!important;overflow:hidden!important}
    #ws-template-footer{break-inside:avoid!important;page-break-inside:avoid!important;flex-shrink:0!important;margin-top:auto!important}
    #ws-template-footer .ws-footer-copyright{display:none!important}
    #ws-template-footer .ws-footer-info{display:flex!important;width:100%!important;justify-content:space-between!important}
    .ws-body-content>*{break-inside:auto}
  }
`;

const SINHALA_TEMPLATE_HEADER = `
  <div class="ws-header" id="ws-template-header">
    <div class="ws-header-left">
      <img src="logo.jpg" alt="GeniusBees">
      <table class="ws-grade-table">
        <tr><td>A+</td><td>B+</td><td>C</td></tr>
        <tr><td>A</td><td>B</td><td>D</td></tr>
      </table>
    </div>
    <div class="ws-header-mid">
      <div class="ws-activity-id">අභ්&zwj;යාස පත්&zwj;රිකා අංකය : 140100100001</div>
      <div class="ws-activity-title">ඉලක්කම් දෙකේ සංඛ්&zwj;යා එකතු කිරීම</div>
      <div class="ws-form-fields">
        <div class="ws-form-row">
          <span class="ws-f-label">අංකය</span>
          <div class="ws-f-line-dashed"></div>
        </div>
        <div class="ws-form-row">
          <span class="ws-f-label">නම </span>
          <div class="ws-f-line-dashed"></div>
        </div>
        <div class="ws-form-row">
          <span class="ws-f-label">දිනය</span>
          <div class="ws-d-line-dashed"></div><span class="ws-d-sep">/</span><div class="ws-d-line-dashed"></div><span class="ws-d-sep">/</span><div class="ws-d-line-y-dashed"></div>
          <span class="ws-f-label">ආරම්භක වේලාව</span>
          <div class="ws-f-line-dashed"></div>
          <span class="ws-f-label">අවසන් වේලාව</span>
          <div class="ws-f-line-dashed"></div>
        </div>
      </div>
    </div>
    <div class="ws-header-right"></div>
  </div>`;

const SINHALA_TEMPLATE_FOOTER = `
  <div class="ws-vertical-copyright" id="ws-template-copyright">ප්&zwj;රකාශන හිමිකම© 2026 GeniusBees Inc. සියලුම හිමිකම් ඇවිරිණි.</div>
  <div class="ws-footer" id="ws-template-footer">
    <div class="ws-footer-info">
      <span class="ws-eng-text">www.geniusbees.com</span>
      <span class="ws-eng-text">info@geniusbees.com</span>
      <span>මෙම අභ්&zwj;යාස පත්&zwj;රිකාව geniusbees.com හි ලියාපදිංචි සිසුන් සඳහා පමණි.</span>
    </div>
  </div>`;

/**
 * Extract just the <body> inner content from full HTML.
 */
function extractBodyContent(html) {
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) return bodyMatch[1].trim();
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
  const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let match;
  while ((match = styleRegex.exec(html)) !== null) {
    styles.push(match[0]);
  }
  const linkRegex = /<link[^>]*rel=["']stylesheet["'][^>]*\/?>/gi;
  while ((match = linkRegex.exec(html)) !== null) {
    styles.push(match[0]);
  }
  return styles.join('\n');
}

/**
 * Wrap user HTML content inside the GeniusBees Sinhala template.
 * Preserves original CSS while adding Sinhala template structure.
 */
export function wrapInSinhalaTemplate(userHTML) {
  const bodyContent = extractBodyContent(userHTML);
  const originalStyles = extractHeadStyles(userHTML);

  return `<!DOCTYPE html>
<html lang="si">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>GeniusBees වැඩ පත්‍රිකාව</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Sinhala:wght@300;400;500;600;700&family=Noto+Serif+Sinhala:wght@300;400;500;600;700&family=Poppins:wght@400;500;600;700&family=Tinos:ital,wght@0,400;0,700;1,400;1,700&display=swap" rel="stylesheet">
<style id="ws-template-css">${SINHALA_TEMPLATE_CSS}</style>
${originalStyles}
</head>
<body>
<div class="ws-page" id="ws-template-page">
${SINHALA_TEMPLATE_HEADER}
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
${SINHALA_TEMPLATE_FOOTER}
</div>
</body>
</html>`;
}

/**
 * Unwrap user HTML content from the GeniusBees Sinhala template.
 * Reverse of wrapInSinhalaTemplate() — extracts user body content
 * and user styles for source code sync.
 */
export function unwrapFromSinhalaTemplate(wrappedHTML) {
  if (!wrappedHTML) return '';

  const parser = new DOMParser();
  const doc = parser.parseFromString(wrappedHTML, 'text/html');

  // 1. Extract user body content from .ws-body-content
  const bodyContentEl = doc.querySelector('.ws-body-content');
  if (!bodyContentEl) {
    return doc.body ? doc.body.innerHTML.trim() : wrappedHTML;
  }
  const userBodyHTML = bodyContentEl.innerHTML.trim();

  // 2. Extract user styles (exclude template CSS and editor injections)
  const userStyles = [];
  doc.querySelectorAll('style').forEach((styleEl) => {
    if (isTemplateOrEditorStyle(styleEl)) return;
    userStyles.push(`<style>${styleEl.textContent || ''}</style>`);
  });

  // 3. Extract user stylesheet links (exclude Sinhala template fonts)
  const userLinks = [];
  doc.querySelectorAll('link[rel="stylesheet"]').forEach((linkEl) => {
    const href = linkEl.getAttribute('href') || '';
    if (href.includes('fonts.googleapis.com') && href.includes('Noto+Sans+Sinhala')) {
      return;
    }
    userLinks.push(linkEl.outerHTML);
  });

  // 4. Reconstruct
  const headContent = [...userLinks, ...userStyles].join('\n');

  if (headContent.trim()) {
    return `<!DOCTYPE html>
<html lang="si">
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

  return userBodyHTML;
}

export { SINHALA_TEMPLATE_CSS, SINHALA_TEMPLATE_HEADER, SINHALA_TEMPLATE_FOOTER };
