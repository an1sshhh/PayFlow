/**
 * Fits the ENBD EOD report to one page and opens the print dialog.
 *
 * Loaded by the print window that downloadPdf() writes. It is external because
 * that window inherits the CSP from server/app.js (script-src 'self'), which
 * silently blocks inline scripts.
 */
  function fitAndPrint() {
    var root = document.getElementById('report-root');
    var pageW = 1324;
    var pageH = 836;
    if (root) {
      root.style.transformOrigin = 'top left';
      root.style.transform = 'none';

      // WIDTH-DRIVEN FIT — the report ALWAYS spans the full page width.
      //
      // The scale is always pageW / designW, so after scaling the rendered width
      // is exactly pageW: there is never a blank strip on the right. Height is
      // fitted by WIDENING the design width (which reflows the content shorter and
      // lowers the scale) instead of by shrinking the scale — shrinking the scale
      // would also shrink the width and leave the right side of the page empty.
      //
      // Starting narrow (1000px) gives the largest possible text; the loop only
      // widens if the scaled height would overflow the page.
      // 820 start => scale 1324/820 = 1.61x, i.e. every element renders ~61%
      // larger than its CSS px size. Lower this number for even bigger text.
      var designW = 820;
      for (var i = 0; i < 80; i++) {
        root.style.width = designW + 'px';
        if (root.scrollHeight * (pageW / designW) <= pageH) break;
        designW += 30;
        if (designW >= 2800) break;
      }

      var scale = pageW / designW;
      root.style.width = designW + 'px';
      root.style.transform = 'scale(' + scale + ')';
      root.style.height = (root.scrollHeight * scale) + 'px';
    }
    setTimeout(function() { window.print(); }, 300);
  }
  window.onload = function() {
    requestAnimationFrame(function() {
      requestAnimationFrame(function() { setTimeout(fitAndPrint, 150); });
    });
  };
