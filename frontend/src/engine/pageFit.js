/**
 * Page fitting shared by every place a worksheet is rendered.
 *
 * A worksheet is exactly one Letter page: the GeniusBees header at the top, the
 * footer at the bottom and the pasted worksheet content in between. The header and
 * footer belong to the template and always render at their standard size. When the
 * pasted content is taller than the space between them, only the content is zoomed
 * out: it is laid out in a proportionally wider box and then scaled down to the real
 * width, so text re-wraps the same way the editor has always zoomed long worksheets.
 *
 * Earlier versions zoomed the whole page, so a long worksheet shrank the header
 * together with the content.
 *
 * Blank space at the top and bottom of the pasted content (margins and padding of its
 * first and last items) is trimmed, so every worksheet starts the same distance below
 * the header and its last item ends just above the footer. That space no longer counts
 * when deciding how far to zoom out.
 *
 * Used by:
 *   - the editor and read-only preview iframe (templateWrapper.buildScaleToFitScript)
 *   - PDF export through Puppeteer          (backend/services/pdfGenerator.js)
 *   - browser printing                      (components/ExportModal/ExportModal.jsx)
 * One implementation is what keeps the preview identical to the PDF.
 */

/** One page in the editor iframe: 279mm at 96dpi, rounded as the editor always has. */
export const EDITOR_PAGE_HEIGHT_PX = 1054;

/** One page in print and PDF output: exactly 279mm at 96dpi. */
export const PRINT_PAGE_HEIGHT_PX = (279 * 96) / 25.4;

/**
 * Content is never zoomed out further than this. Content that still does not fit is
 * cut off at the footer in PDF and print, and makes the page taller in the editor.
 */
export const MIN_CONTENT_SCALE = 0.5;

/**
 * Zoom the worksheet content out just enough to fit between the header and footer, and
 * move it up so its first item starts right under the header.
 *
 * The result is a <style id={styleId}> in <head>. Nothing inside <body> is modified,
 * so the editor's MutationObserver is not re-triggered and nothing leaks into saved
 * HTML. Safe to call repeatedly: every call starts again from the unscaled layout.
 *
 * This function is serialized with Function.prototype.toString() into the editor
 * iframe and into Puppeteer, so it must stay self-contained: no imports, no
 * references to anything outside its own body, and ES5 syntax only.
 *
 * @param {object}   [options]
 * @param {number}   [options.pageHeight=1054]  Height of one page, in CSS px.
 * @param {number}   [options.minPageHeight]    Editor only: keep the page at least this
 *                                              tall regardless of the iframe height.
 * @param {number}   [options.minScale=0.5]     Smallest zoom applied to the content.
 * @param {string}   [options.styleId]          id of the <style> element that holds the result.
 * @param {Document} [targetDocument]           Document to fit (defaults to the current one).
 * @returns {{scale: number, height: number, naturalHeight: number, availableHeight: number}}
 */
export function fitWorksheetToPage(options, targetDocument) {
  var doc = targetDocument || document;
  var win = doc.defaultView || window;
  var opts = options || {};
  var styleId = opts.styleId || 'ws-scale-css';
  var probeId = styleId + '-probe';
  var pageHeight = opts.pageHeight > 0 ? opts.pageHeight : 1054;
  var minScale = opts.minScale > 0 && opts.minScale <= 1 ? opts.minScale : 0.5;
  var minPageHeight = opts.minPageHeight > 0 ? opts.minPageHeight : 0;
  // Content that sticks out above its box (a label on the first answer box, say) is
  // moved down into view by up to this much: the 10mm the page used to leave free above
  // the content. Anything further up was always cut off.
  var maxOverhang = (10 * 96) / 25.4;

  // !important, and the ID inside :is() ranks these above the template's own ID-anchored
  // rules, so neither the template nor pasted CSS can override them. .ws-page also
  // matches documents wrapped before the page had an ID.
  var PAGE = 'html>body>:is(#ws-template-page,.ws-page)';
  var BODY = PAGE + '>.ws-body';
  var CONTENT = BODY + '>.ws-body-content';

  function px(value) {
    var n = parseFloat(value);
    return isFinite(n) ? n : 0;
  }
  function removeStyle(id) {
    var el = doc.getElementById(id);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  function setStyle(id, cssText) {
    var el = doc.getElementById(id);
    if (!el) {
      el = doc.createElement('style');
      el.id = id;
      (doc.head || doc.documentElement).appendChild(el);
    }
    el.textContent = cssText;
  }
  function childWithClass(parent, className) {
    if (!parent) return null;
    for (var i = 0; i < parent.children.length; i++) {
      if (parent.children[i].classList.contains(className)) return parent.children[i];
    }
    return null;
  }

  removeStyle(styleId);
  removeStyle(probeId);

  var page = childWithClass(doc.body, 'ws-page');
  var body = childWithClass(page, 'ws-body');
  var content = childWithClass(body, 'ws-body-content');
  var result = { scale: 1, height: 0, naturalHeight: 0, availableHeight: 0 };
  var finalCss = minPageHeight && page ? PAGE + '{min-height:' + minPageHeight + 'px!important}' : '';

  if (content) {
    // Measure with the page locked to exactly one sheet, so the body gets precisely
    // what the header and footer leave. flow-root makes margins and floats count.
    var probeCss =
      PAGE + '{height:' + pageHeight + 'px!important;min-height:0!important;max-height:none!important}' +
      BODY + '{flex:1 1 0%!important;min-height:0!important}' +
      CONTENT + '{display:flow-root!important;transform:none!important}';
    setStyle(probeId, probeCss);

    var bodyStyle = win.getComputedStyle(body);
    var contentStyle = win.getComputedStyle(content);
    var marginTop = px(contentStyle.marginTop);
    var marginBottom = px(contentStyle.marginBottom);
    var borderY = px(contentStyle.borderTopWidth) + px(contentStyle.borderBottomWidth);
    var available = body.getBoundingClientRect().height -
      px(bodyStyle.paddingTop) - px(bodyStyle.paddingBottom) -
      px(bodyStyle.borderTopWidth) - px(bodyStyle.borderBottomWidth) -
      marginTop - marginBottom;
    var naturalWidth = content.getBoundingClientRect().width;
    var rtl = bodyStyle.direction === 'rtl';
    var range = doc.createRange ? doc.createRange() : null;

    // Top and bottom of everything the content shows (element boxes and text), relative
    // to the top of the content box, or null when it shows nothing. Margins and padding
    // around the first and last items fall outside it.
    //   top:    where items sit before being moved with position:relative (the editor
    //           drags that way), so dragging an item never shifts the rest of the sheet
    //   bottom: where items really are, so an item dragged down keeps its room
    // Hidden and fixed-position elements are skipped.
    var shownArea = function (originTop) {
      var top = Infinity;
      var bottom = -Infinity;
      var add = function (rect, shift) {
        if (rect.width <= 0 && rect.height <= 0) return;
        if (rect.top - shift < top) top = rect.top - shift;
        if (rect.bottom > bottom) bottom = rect.bottom;
      };
      var walk = function (parent, shift) {
        for (var node = parent.firstChild; node; node = node.nextSibling) {
          if (node.nodeType === 3) {
            if (range && /\S/.test(node.nodeValue)) {
              range.selectNodeContents(node);
              add(range.getBoundingClientRect(), shift);
            }
          } else if (node.nodeType === 1) {
            var style = win.getComputedStyle(node);
            if (style.display === 'none' || style.position === 'fixed') continue;
            // For position:relative, the computed top is the offset actually applied.
            var moved = shift + (style.position === 'relative' ? px(style.top) : 0);
            add(node.getBoundingClientRect(), moved);
            walk(node, moved);
          }
        }
      };
      walk(content, 0);
      return top <= bottom ? { top: top - originTop, bottom: bottom - originTop } : null;
    };

    // Height the content needs when laid out `width` px wide (0 = its natural width),
    // including whatever overflows its box, such as relatively positioned children, but
    // not the blank space above its first item or below its last one. `lead` is the
    // blank space above (negative when something sticks out above the box).
    var measure = function (width) {
      setStyle(probeId, probeCss + (width
        ? CONTENT + '{width:' + width + 'px!important;min-width:0!important;max-width:none!important}'
        : ''));
      var rect = content.getBoundingClientRect();
      var end = Math.max(rect.height, content.scrollHeight + borderY);
      var lead = 0;
      var shown = shownArea(rect.top);
      if (shown) {
        lead = Math.max(shown.top, -maxOverhang);
        // Never more than the overflow extent: parts cut off by an inner overflow:hidden
        // are measured but not shown.
        end = Math.min(end, shown.bottom);
      }
      return { box: rect.height, lead: lead, extent: Math.max(0, end - lead) };
    };
    var fitsAt = function (scale) {
      return measure(naturalWidth / scale).extent * scale <= available + 0.5;
    };

    var natural = measure(0).extent;
    var scale = 1;
    var reflow = true;
    if (natural > available + 0.5 && available > 0 && naturalWidth > 0) {
      // Zooming out lets text re-wrap, so the height does not shrink exactly in
      // proportion. Start from the proportional guess, then binary-search the
      // largest zoom that still fits.
      var guess = Math.min(1, Math.max(minScale, available / natural));
      var low, high, best = 0;
      if (fitsAt(guess)) {
        best = guess; low = guess; high = 1;
      } else {
        low = minScale; high = guess;
      }
      for (var step = 0; step < 12 && high - low > 0.001; step++) {
        var mid = (low + high) / 2;
        if (fitsAt(mid)) {
          best = mid; low = mid;
        } else {
          high = mid;
        }
      }
      if (best) {
        scale = best;
      } else if (available / natural >= minScale) {
        // Nothing fits when re-wrapped: content such as full-width images grows with
        // the box. Shrink the layout as it is instead, which always fits.
        scale = available / natural;
        reflow = false;
      } else {
        // Too long even at the smallest zoom: it overflows, as it always has.
        scale = minScale;
      }
    }

    var reflowed = scale < 1 && reflow;
    var width = naturalWidth / scale;
    var used = measure(reflowed ? width : 0);
    // A negative top margin lifts the blank space above the first item out of view
    // (the body clips it), so the first item starts right under the header.
    // A transform does not change layout, so the bottom margin sets the box's
    // footprint to the scaled height of what it shows; the footer then stays where it
    // belongs. Within the half-pixel fit tolerance, the footprint is clamped so the
    // page stays exactly one sheet tall. Re-wrapped content fills the full width;
    // content shrunk as-is is centred.
    var lift = used.lead * scale;
    var footprint = used.extent * scale;
    if (footprint > available && footprint <= available + 0.5) footprint = available;
    if (scale < 1 || Math.abs(lift) > 0.5 || Math.abs(lift + footprint - used.box) > 0.5) {
      finalCss += CONTENT + '{display:flow-root!important;' +
        (reflowed ? 'width:' + width + 'px!important;min-width:0!important;max-width:none!important;' : '') +
        'margin-top:' + (marginTop - lift) + 'px!important;' +
        'margin-bottom:' + (marginBottom + lift + footprint - used.box) + 'px!important;' +
        (scale < 1
          ? 'transform:scale(' + scale + ')!important;' +
            'transform-origin:' + (!reflow ? '50% 0' : rtl ? '100% 0' : '0 0') + '!important'
          : '') +
        '}';
    }

    removeStyle(probeId);
    result.scale = scale;
    result.naturalHeight = natural;
    result.availableHeight = available;
  }

  if (finalCss) setStyle(styleId, finalCss);
  result.height = page ? page.getBoundingClientRect().height : 0;
  return result;
}

/**
 * CSS that locks the template page to exactly one Letter sheet for PDF export and
 * printing: header on top, body filling the middle (clipping anything that runs past
 * the footer), footer pinned to the bottom.
 *
 * Selectors are anchored to the template structure (.ws-page > …) so they never touch
 * pasted content that uses class names such as "page", "header", "body" or "footer".
 * The ID inside :is() ranks them above the template's own ID-anchored !important rules.
 * html and body stay at the paper width: wider, and Chrome shrinks the whole PDF page.
 *
 * @param {{includePageRule?: boolean}} [options] includePageRule adds an @page rule
 *   (browser printing). Puppeteer sets the paper size itself, so the PDF export omits it.
 */
export function buildExportFrameCSS(options) {
  const includePageRule = Boolean(options && options.includePageRule);
  const page = 'html > body > :is(#ws-template-page, .ws-page)';
  return `
${includePageRule ? '@page { size: 216mm 279mm; margin: 0; }' : ''}
*, *::before, *::after { box-sizing: border-box; }
html:is(#ws-template-page, html), body:is(#ws-template-page, body) {
  width: auto !important; height: 279mm !important;
  margin: 0 !important; padding: 0 !important;
  overflow: hidden !important;
}
body:is(#ws-template-page, body) {
  background: white !important;
  -webkit-print-color-adjust: exact !important;
  print-color-adjust: exact !important;
}
/* Flex column layout pins the footer to the bottom of the sheet */
${page} {
  width: 216mm !important;
  height: 279mm !important;
  min-height: 0 !important;
  max-height: 279mm !important;
  margin: 0 !important;
  padding: 0 !important;
  box-shadow: none !important;
  border: none !important;
  display: flex !important;
  flex-direction: column !important;
  overflow: hidden !important;
  position: relative !important;
}
${page} > .ws-header {
  flex-shrink: 0 !important;
}
${page} > .ws-body {
  flex: 1 1 auto !important;
  min-height: 0 !important;
  overflow: hidden !important;
}
${page} > .ws-footer {
  flex-shrink: 0 !important;
  width: 100% !important;
  text-align: center !important;
  padding: 0 12mm 15px 12mm !important;
  margin-top: auto !important;
  color: #111 !important;
  box-sizing: border-box !important;
}
/* Hidden, as in the preview: the vertical sidebar carries the copyright */
${page} > .ws-footer .ws-footer-copyright {
  display: none !important;
}
${page} > .ws-footer .ws-footer-info {
  font-size: 9pt !important;
  display: flex !important;
  justify-content: space-between !important;
  width: 100% !important;
  align-items: center !important;
  font-weight: 400 !important;
}
${page} > .ws-footer .ws-footer-info span {
  white-space: nowrap !important;
}
${page} > .ws-vertical-copyright {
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
`;
}
