/**
 * Fits the EOD report to one page and opens the print dialog.
 *
 * Loaded by the print window that downloadPdf() writes. It is external because
 * that window inherits the CSP from server/app.js (script-src 'self'), which
 * silently blocks inline scripts.
 */
window.onload = function() {
  setTimeout(function() {
    // Same width-driven fit loop as the scheduled PDF: scale #report-root so the
    // whole report fills one page, widening the design width if it overflows.
    var root = document.getElementById('report-root');
    var pageW = 1324; // usable width  (1400 - ~10mm L/R margins)
    var pageH = 836;  // usable height (900  - ~8mm  T/B margins)
    if (root) {
      root.style.transformOrigin = 'top left';
      root.style.transform = 'none';
      root.style.minHeight = '0px';
      var fits = function(w) { root.style.width = w + 'px'; return root.scrollHeight * (pageW / w) <= pageH; };
      var designW = 820;
      for (var i = 0; i < 120; i++) { if (fits(designW)) break; designW += 30; if (designW >= 4200) break; }
      for (var j = 0; j < 24 && designW > 820; j++) { if (!fits(designW - 5)) break; designW -= 5; }
      var scale = pageW / designW;
      root.style.width = designW + 'px';
      root.style.minHeight = (pageH / scale) + 'px';
      root.style.transform = 'scale(' + scale + ')';
      root.style.height = (root.scrollHeight * scale) + 'px';
    }
    window.print();
  }, 400);
};
