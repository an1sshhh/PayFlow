/**
 * Opens the browser print dialog once the report page has finished loading.
 *
 * Served from server/public (mounted at the web root by express.static), and
 * referenced as <script src="/print-on-load.js"></script> by the report views.
 *
 * This is external rather than an inline <script> so that the
 * Content-Security-Policy in server/app.js can keep script-src as 'self' only.
 * Inlining it again would silently stop the print dialog from opening.
 */
window.addEventListener('load', function () {
    window.print();
});
