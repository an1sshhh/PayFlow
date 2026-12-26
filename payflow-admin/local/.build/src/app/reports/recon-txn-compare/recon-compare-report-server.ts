/**
 * Entry point bundled for the server (esbuild, see the build:recon-pdf script in package.json). Re-exports
 * the aggregator and the PDF renderer so reconCompareReportPdf.js carries both in one file.
 */
export * from './recon-aggregate';
export { PAGE_FORMAT, renderReconComparePdf } from './recon-compare-report-pdf';
export type { ReportMeta } from './recon-compare-report-pdf';
