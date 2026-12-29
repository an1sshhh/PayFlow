/**
 * Transactions Report Export Service (CSV and PDF)
 *
 * Exports the Payment Transaction Report the way it is shown on screen: the selected Report Config
 * column sets and summaries (one block each), or - when none is selected - the default view's
 * columns. Summary blocks come from reportSummary.service. Column cells come
 * from the same catalog as the grid and the Excel export (reportColumnCatalog.resolveFieldValue), so
 * all three formats show the same text, with personal data masked.
 *
 *   CSV  every matching row, streamed.
 *   PDF  the first PDF_ROW_LIMIT rows (a PDF of hundreds of thousands of rows is not usable);
 *        the document says when it is cut off and points to CSV / Excel for the full list.
 *
 * The Excel export lives in transactionsExport.service.js.
 */

'use strict';

const { once } = require('events');
const moment = require('moment-timezone');

const catalog = require('./reportColumnCatalog');
const reportTemplateService = require('./reportTemplate.service');
const reportSummaryService = require('./reportSummary.service');
const reportSectionsService = require('./reportSections.service');
const sectionsPdf = require('./reportSectionsPdf.service');
const { openTransactionsCursor, countTransactions } = require('./transactionsExport.service');

const TIMEZONE = 'Asia/Kolkata';
const REPORT_TYPE = 'payment-transactions';
const REPORT_TITLE = 'Payment Transaction Report';
const PDF_ROW_LIMIT = 5000;
const MAX_COLUMN_KEYS = 60;

// ── Which columns to export ─────────────────────────────────────────────────

/**
 * The templates to export: the selected column sets and summaries (in the order given), else the
 * Default template (or an ad-hoc one built from `columnKeys`). Report-section templates are
 * on-screen only, so they are ignored. Unknown column keys are rejected.
 * @returns {Promise<Array<{ name: string, columns: Array<{ key, label, field }> }>>}
 */
async function resolveTemplates(body) {
    const codes = Array.isArray(body.templateCodes) ? body.templateCodes.slice(0, 20) : [];
    if (codes.length > 0) {
        const found = (await reportTemplateService.findActiveByCodes(REPORT_TYPE, codes)).filter((t) => t.kind !== 'section');
        if (found.length > 0) return found;
    }

    // No column set chosen: the report's Default template (an explicit `columnKeys` list wins).
    const hasKeys = Array.isArray(body.columnKeys) && body.columnKeys.length > 0;
    if (!hasKeys) {
        const fallback = await reportTemplateService.findDefault(REPORT_TYPE);
        if (fallback) return [{ ...fallback, name: REPORT_TITLE }];
    }

    const keys = (hasKeys ? body.columnKeys : catalog.DEFAULT_COLUMN_KEYS).slice(0, MAX_COLUMN_KEYS);
    const columns = reportTemplateService.normalizeColumns(keys.map((key) => ({ key }))).map((col) => {
        const field = catalog.getField(col.key);
        return { key: col.key, label: field.label, field: catalog.describeField(field) };
    });
    return [{ name: REPORT_TITLE, columns }];
}

/**
 * What a PDF shows for the picked template codes: the report-section templates (Key insights,
 * Transaction trend ...) and the column sets / summaries. Sections are PDF-only: CSV and Excel
 * are tables, so they keep using resolveTemplates. When only sections were picked the PDF has
 * just those (like the report page), instead of falling back to the Default template.
 * @returns {Promise<{ templates: Array, sections: Array<{ code, name, section }> }>}
 */
async function resolvePdfTemplates(body) {
    const codes = Array.isArray(body.templateCodes) ? body.templateCodes.slice(0, 20) : [];
    const found = codes.length > 0 ? await reportTemplateService.findActiveByCodes(REPORT_TYPE, codes) : [];
    const sections = found
        .filter((t) => t.kind === 'section' && t.section)
        .map((t) => ({ code: t.code, name: t.name, section: t.section }));
    const tableTemplates = found.filter((t) => t.kind !== 'section');

    if (tableTemplates.length > 0) return { templates: tableTemplates, sections };
    if (sections.length > 0) return { templates: [], sections };
    return { templates: await resolveTemplates(body), sections: [] };
}

// ── CSV ─────────────────────────────────────────────────────────────────────

/**
 * Spreadsheet apps run a cell that starts with = + - @ as a formula. Order text (messages, failure
 * reasons ...) is not under our control, so such cells are prefixed with a quote. Plain negative
 * numbers are left alone.
 */
function csvSafe(value) {
    const text = String(value ?? '');
    if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && text.length > 1 && !/^-[\d.,]+$/.test(text))) return `'${text}`;
    return text;
}

const csvCell = (value) => `"${csvSafe(value).replace(/"/g, '""')}"`;
const csvLine = (values) => `${values.map(csvCell).join(',')}\r\n`;

async function writeChunk(output, chunk) {
    if (!output.write(chunk)) await once(output, 'drain');
}

/** A summary block: header, one line per group, and a note when the groups were capped. */
async function writeSummaryCsv(bodyFilters, template, output) {
    const summary = await reportSummaryService.getSummary(bodyFilters, template, { limit: reportSummaryService.EXPORT_ROW_LIMIT });
    let batch = csvLine(summary.columns.map((c) => c.label));
    for (const [i, row] of summary.rows.entries()) {
        batch += csvLine(summary.columns.map((c) => reportSummaryService.cellText(c, row[c.key])));
        if ((i + 1) % 500 === 0) {
            await writeChunk(output, batch);
            batch = '';
        }
    }
    if (summary.truncated) batch += csvLine([`Only the first ${summary.rowLimit} groups are included. Narrow the filters for the rest.`]);
    if (batch) await writeChunk(output, batch);
    return summary.rows.length;
}

/**
 * Streams the CSV into `output`. With several templates each gets a title line and the blocks are
 * separated by a blank line (a CSV file has no sheets).
 * @returns {Promise<number>} rows written per template
 */
async function writeCsv(bodyFilters, templates, output, sortby = 'createdAt', sortdirection = -1) {
    try {
        await writeChunk(output, '\uFEFF'); // BOM: Excel then reads the file as UTF-8
        let rows = 0;
        for (const [index, template] of templates.entries()) {
            if (templates.length > 1) {
                if (index > 0) await writeChunk(output, '\r\n');
                await writeChunk(output, csvLine([template.name]));
            }
            if (template.kind === 'summary') {
                rows = await writeSummaryCsv(bodyFilters, template, output);
                continue;
            }
            await writeChunk(output, csvLine(template.columns.map((c) => c.label)));

            const cursor = openTransactionsCursor(bodyFilters, sortby, sortdirection);
            try {
                let count = 0;
                let batch = '';
                for (let doc = await cursor.next(); doc; doc = await cursor.next()) {
                    batch += csvLine(template.columns.map((c) => catalog.resolveFieldValue(c.field, doc)));
                    count += 1;
                    if (count % 500 === 0) {
                        await writeChunk(output, batch);
                        batch = '';
                    }
                }
                if (batch) await writeChunk(output, batch);
                rows = count;
            } finally {
                try { await cursor.close(); } catch { /* already closed */ }
            }
        }
        return rows;
    } catch (error) {
        console.error('Error writing transactions CSV:', error);
        throw new Error(`Failed to write transactions CSV: ${error.message}`);
    }
}

// ── PDF ─────────────────────────────────────────────────────────────────────

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Smaller type as the column count grows, so a wide template still fits the page. */
function pdfFontSize(columnCount) {
    if (columnCount <= 8) return 10;
    if (columnCount <= 14) return 8;
    if (columnCount <= 24) return 6.5;
    return 5.5;
}

function dateRangeLabel(createdAt) {
    const fmt = (d) => moment(d).tz(TIMEZONE).format('D MMM YYYY');
    const from = createdAt?.$gte;
    const to = createdAt?.$lte;
    if (from && to) {
        const a = fmt(from);
        const b = fmt(to);
        return a === b ? a : `${a} – ${b}`;
    }
    return 'All dates';
}

function pdfHtml({ blocks, total, truncated, range, sectionsHtml = '' }) {
    const generated = moment().tz(TIMEZONE).format('D MMM YYYY, HH:mm');
    const sections = blocks.map(({ template, rows, note }) => {
        const size = pdfFontSize(template.columns.length);
        const head = template.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('');
        const body = rows.length
            ? rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')
            : `<tr><td colspan="${template.columns.length}" class="empty">No transactions</td></tr>`;
        return `
      <section>
        <h2>${escapeHtml(template.name)}</h2>
        ${note ? `<div class="note">${escapeHtml(note)}</div>` : ''}
        <table style="font-size:${size}px">
          <thead><tr>${head}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </section>`;
    }).join('');

    return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: Arial, Helvetica, sans-serif; color: #25122c; margin: 0; }
  header { border-bottom: 1px solid #dccfe1; padding-bottom: 8px; margin-bottom: 10px; }
  h1 { font-size: 20px; margin: 0; letter-spacing: -0.3px; }
  .meta { font-size: 9px; color: #6b5a72; margin-top: 3px; }
  .note { font-size: 9px; margin: 6px 0; padding: 6px 10px; background: #f3e8f6; border-radius: 6px; }
  h2 { font-size: 12px; margin: 14px 0 6px; }
  section { page-break-before: auto; }
  section + section { page-break-before: always; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th { background: #59176b; color: #fff; text-align: left; padding: 3px 4px; font-weight: 600; word-break: break-word; }
  td { padding: 2px 4px; border-bottom: 1px solid #ede6ef; word-break: break-word; vertical-align: top; }
  tr { page-break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #fbf7fc; }
  td.empty { text-align: center; color: #6b5a72; padding: 12px; }
${sectionsHtml ? sectionsPdf.SECTION_CSS : ''}
</style></head><body>
  <header>
    <h1>${escapeHtml(REPORT_TITLE)}</h1>
    <div class="meta">${escapeHtml(range)} · ${total.toLocaleString('en-IN')} transactions · Generated ${escapeHtml(generated)} IST</div>
  </header>
  ${truncated ? `<div class="note">Showing the first ${PDF_ROW_LIMIT.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')} transactions${sectionsHtml ? ' (report sections cover every transaction)' : ''}. Export CSV or Excel for the full list.</div>` : ''}
  ${sectionsHtml}
  ${sections}
</body></html>`;
}

/**
 * Report-section blocks for the PDF. The numbers cover every matching transaction (they are
 * aggregates, so PDF_ROW_LIMIT does not apply). If they cannot be computed the PDF is still sent,
 * with a note in each section.
 */
async function buildSectionsHtml(bodyFilters, sections) {
    if (!sections.length) return '';
    let data = null;
    try {
        data = await reportSectionsService.getSections(bodyFilters, sections.map((s) => s.section));
    } catch (error) {
        console.error('Error computing report sections for the PDF:', error);
    }
    try {
        return sectionsPdf.renderSectionsHtml(data, sections);
    } catch (error) {
        console.error('Error rendering report sections for the PDF:', error);
        return sectionsPdf.renderSectionsHtml(null, sections);
    }
}

/**
 * Builds the PDF in memory. Landscape; A3 when a template has more than 20 columns.
 * Report sections (from resolvePdfTemplates) come first, then the column sets and summaries.
 * @returns {Promise<{ buffer: Buffer, total: number, truncated: boolean }>}
 */
async function buildPdf(bodyFilters, templates, sortby = 'createdAt', sortdirection = -1, sections = []) {
    try {
        const sectionsHtmlPromise = buildSectionsHtml(bodyFilters, sections);
        const total = await countTransactions(bodyFilters);
        const hasColumnSets = templates.some((t) => t.kind !== 'summary');
        // The cap is on transaction rows; summaries have their own group cap (noted per block).
        const truncated = hasColumnSets && total > PDF_ROW_LIMIT;

        // One query for the capped rows; every column template shows the same rows with its own columns.
        const docs = [];
        if (hasColumnSets) {
            const cursor = openTransactionsCursor(bodyFilters, sortby, sortdirection, PDF_ROW_LIMIT);
            try {
                for (let doc = await cursor.next(); doc; doc = await cursor.next()) docs.push(doc);
            } finally {
                try { await cursor.close(); } catch { /* already closed */ }
            }
        }

        const blocks = await Promise.all(templates.map(async (template) => {
            if (template.kind !== 'summary') {
                return { template, rows: docs.map((doc) => template.columns.map((c) => catalog.resolveFieldValue(c.field, doc))) };
            }
            const summary = await reportSummaryService.getSummary(bodyFilters, template, { limit: PDF_ROW_LIMIT });
            return {
                template: { name: template.name, columns: summary.columns },
                rows: summary.rows.map((row) => summary.columns.map((c) => reportSummaryService.cellText(c, row[c.key]))),
                note: summary.truncated
                    ? `Showing the first ${PDF_ROW_LIMIT.toLocaleString('en-IN')} groups. Export CSV or Excel for the full summary.`
                    : '',
            };
        }));
        const sectionsHtml = await sectionsHtmlPromise;
        const html = pdfHtml({ blocks, total, truncated, range: dateRangeLabel(txCreatedAt(bodyFilters)), sectionsHtml });
        const wide = templates.some((t) => t.columns.length > 20);

        const { default: puppeteer } = await import('puppeteer');
        const browser = await puppeteer.launch({
            headless: true,
            executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome',
            args: ['--no-sandbox', '--disable-setuid-sandbox'],
        });
        try {
            const page = await browser.newPage();
            await page.setContent(html, { waitUntil: 'load' });
            const buffer = Buffer.from(await page.pdf({
                format: wide ? 'A3' : 'A4',
                landscape: true,
                printBackground: true,
                margin: { top: '12mm', bottom: '14mm', left: '10mm', right: '10mm' },
                displayHeaderFooter: true,
                headerTemplate: '<span></span>',
                footerTemplate: '<div style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:8px;color:#6b5a72;text-align:center;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
            }));
            return { buffer, total, truncated };
        } finally {
            await browser.close();
        }
    } catch (error) {
        console.error('Error building transactions PDF:', error);
        throw new Error(`Failed to build the transactions PDF: ${error.message}`);
    }
}

// The report's date filter, as the export service reads it (snapped to IST days).
function txCreatedAt(bodyFilters) {
    const range = bodyFilters?.createdAt;
    if (!range) return null;
    return {
        $gte: range.$gte ? moment(range.$gte).tz(TIMEZONE).startOf('day').toDate() : undefined,
        $lte: range.$lte ? moment(range.$lte).tz(TIMEZONE).endOf('day').toDate() : undefined,
    };
}

module.exports = { resolveTemplates, resolvePdfTemplates, writeCsv, buildPdf, csvSafe, PDF_ROW_LIMIT };
