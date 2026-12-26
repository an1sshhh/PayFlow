'use strict';
/**
 * ENBD Recon Transaction Compare PDF (server side).
 *
 * Builds the "reconciliation statement" PDF with the shared renderer. reconCompareReportPdf.js is generated
 * from src/app/reports/recon-txn-compare/ (aggregator + renderer) — regenerate it after changing those files:
 *   npm run build:recon-pdf
 *
 * Rows are folded into a summary one at a time, so only the summary and the worst EXCEPTION_LIMIT exceptions
 * are held in memory, however many rows the report covers.
 */
const fs = require('fs');
const path = require('path');
const moment = require('moment-timezone');
const { jsPDF } = require('jspdf');
const { PAGE_FORMAT, createReconAggregator, renderReconComparePdf } = require('./reconCompareReportPdf');

const TZ = 'Asia/Kolkata';
const LOGO_PATH = path.join(__dirname, '../assets/payflow-logo.png');
const TITLE = 'ENBD Recon Transaction Compare Report';

// The PDF is the one summary page, so no exception or matched records are collected for listing.
// (Pass `detail: true` in renderBuffer's meta and drop this to bring the full report back.)
const SUMMARY_ONLY = { limit: 0, othersLimit: 0 };

// Building a report is CPU- and memory-heavy; cap how many run at once in this process.
const MAX_CONCURRENT = 2;
let running = 0;

function loadLogo() {
  try {
    return `data:image/png;base64,${fs.readFileSync(LOGO_PATH).toString('base64')}`;
  } catch {
    return null; // renderer falls back to the "payflow" wordmark
  }
}

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** Filters as label/value pairs for the "Filters applied" box. */
function describeFilters(f = {}) {
  const out = [];
  const range = f.from_date || f.to_date ? `${f.from_date || '*'} to ${f.to_date || '*'}` : 'All dates';
  out.push({ label: 'Date range', value: range });
  const keys = String(f.terminal_keys || '').split('|').filter(Boolean);
  out.push({ label: 'Terminals', value: keys.length ? `${keys.length} selected` : 'All' });
  if (f.status) out.push({ label: 'PayFlow status', value: String(f.status) });
  if (f.transaction_id) out.push({ label: 'Transaction id', value: String(f.transaction_id) });
  if (f.merchant_order_token) out.push({ label: 'Merchant ref', value: String(f.merchant_order_token) });
  return out;
}

async function renderBuffer(model, { fromDate, toDate, filters }) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: PAGE_FORMAT, compress: true });
  await renderReconComparePdf(doc, model, {
    title: TITLE,
    fromDate: fromDate || '*',
    toDate: toDate || '*',
    generatedAt: moment().tz(TZ).format('DD MMM YYYY, HH:mm'),
    logo: loadLogo(),
    filters: describeFilters(filters || { from_date: fromDate, to_date: toDate })
  });
  return { buffer: Buffer.from(doc.output('arraybuffer')), pages: doc.getNumberOfPages() };
}

/** From rows already in memory (the scheduled / emailed report). */
async function generateReconCompareReportPdfBuffer(rows, { fromDate, toDate, filters } = {}) {
  const agg = createReconAggregator(SUMMARY_ONLY);
  for (const row of rows) agg.add(row);
  const { buffer } = await renderBuffer(agg.finish(), { fromDate, toDate, filters });
  return buffer;
}

/**
 * From a row stream (the Download PDF route): `forEachRow(onRow)` must call onRow for every row.
 * Resolves { buffer, stats }. Throws BUSY when too many reports are already being built.
 */
async function generateReconCompareReportPdfFromStream(forEachRow, { fromDate, toDate, filters } = {}) {
  if (running >= MAX_CONCURRENT) throw codedError('BUSY', 'Too many reports are being generated right now. Try again in a moment.');
  running++;
  try {
    const agg = createReconAggregator(SUMMARY_ONLY);
    const t0 = Date.now();
    await forEachRow(row => agg.add(row));
    const model = agg.finish();
    const t1 = Date.now();
    const { buffer, pages } = await renderBuffer(model, { fromDate, toDate, filters });
    return {
      buffer,
      stats: {
        rows: model.total,
        exceptions: model.mismatched,
        listed: model.exceptions.length,
        others: model.matched + model.notCompared,
        othersListed: model.others.length,
        pages,
        fetchMs: t1 - t0,
        renderMs: Date.now() - t1
      }
    };
  } finally {
    running--;
  }
}

module.exports = { generateReconCompareReportPdfBuffer, generateReconCompareReportPdfFromStream };
