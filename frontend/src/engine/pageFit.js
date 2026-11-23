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
 * Zoom the worksheet content out just enough to fit between the header and footer.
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

  // Anchored at <body> and !important: neither template nor pasted CSS can override these.
  var PAGE = 'html>body>.ws-page';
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
    var marginBottom = px(contentStyle.marginBottom);
    var borderY = px(contentStyle.borderTopWidth) + px(contentStyle.borderBottomWidth);
    var available = body.getBoundingClientRect().height -
      px(bodyStyle.paddingTop) - px(bodyStyle.paddingBottom) -
      px(bodyStyle.borderTopWidth) - px(bodyStyle.borderBottomWidth) -
      px(contentStyle.marginTop) - marginBottom;
    var naturalWidth = content.getBoundingClientRect().width;
    var rtl = bodyStyle.direction === 'rtl';

    // Height the content needs when laid out `width` px wide (0 = its natural width),
    // including whatever overflows its box, such as relatively positioned children.
    var measure = function (width) {
      setStyle(probeId, probeCss + (width
        ? CONTENT + '{width:' + width + 'px!important;min-width:0!important;max-width:none!important}'
        : ''));
      var box = content.getBoundingClientRect().height;
      return { box: box, extent: Math.max(box, content.scrollHeight + borderY) };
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

    if (scale < 1) {
      var width = reflow ? naturalWidth / scale : naturalWidth;
      var used = measure(reflow ? width : 0);
      // A transform does not change layout, so a negative bottom margin shrinks the
      // box's footprint to its scaled height; the footer then stays where it belongs.
      // Within the half-pixel fit tolerance, the footprint is clamped so the page
      // stays exactly one sheet tall. Re-wrapped content fills the full width;
      // content shrunk as-is is centred.
      var footprint = used.extent * scale;
      if (footprint > available && footprint <= available + 0.5) footprint = available;
      finalCss += CONTENT + '{display:flow-root!important;' +
        (reflow ? 'width:' + width + 'px!important;min-width:0!important;max-width:none!important;' : '') +
        'margin-bottom:' + (marginBottom + footprint - used.box) + 'px!important;' +
        'transform:scale(' + scale + ')!important;' +
        'transform-origin:' + (!reflow ? '50% 0' : rtl ? '100% 0' : '0 0') + '!important}';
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
