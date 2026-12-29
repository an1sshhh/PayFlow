/**
 * Export Service
 * Handles PDF, CSV, and Excel exports
 */

const fs = require('fs');
const path = require('path');
const { Parser } = require('json2csv');
const { styleHeader, styleRow } = require('../../utils/excelStyle');

class ExportService {
  constructor() {
    // Ensure export directory exists
    this.exportDir = process.env.VERCEL === '1' ? '/tmp/payflow-exports' : path.join(__dirname, '../../../public/exports');
    if (!fs.existsSync(this.exportDir)) {
      fs.mkdirSync(this.exportDir, { recursive: true });
    }
  }

  /**
   * Export to PDF
   * @param {Object} data - Formatted data
   * @param {String} reportType - Report type
   * @param {String} fileName - Output filename
   * @returns {Promise<String>} - File path
   */
  async exportToPDF(data, reportType, fileName) {
    try {
      // For now, we'll use the existing PDF helper for funnel report
      // Later, we can create a generic PDF generator
      if (reportType === 'funnel') {
        const funnelPdfHelper = require('../../utils/funnelReportPdfHelper');
        const filePath = path.join(this.exportDir, fileName);
        await funnelPdfHelper.generatePDF(data, filePath);
        return filePath;
      }

      if (reportType === 'summary') {
        const { generateSummaryPDF } = require('../utils/summaryPdfHelper');
        const filePath = path.join(this.exportDir, fileName);
        await generateSummaryPDF(data, filePath);
        return filePath;
      }

      // Generic PDF generation (to be implemented)
      throw new Error(`PDF export not yet implemented for ${reportType}`);
    } catch (error) {
      console.error('PDF export error:', error);
      throw error;
    }
  }

  // _generateSummaryPDF moved to reports-server/utils/summaryPdfHelper.js

  /** @deprecated placeholder — kept so old callers don't crash */
  async _generateSummaryPDF_REMOVED(data, filePath) {
    const { default: puppeteer } = await import('puppeteer');

    const fmt = (n) => (n ?? 0).toLocaleString('en-US');
    const fmtAmt = (a) => (a ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtPct = (p) => `${(p ?? 0).toFixed(2)}%`;

    const rateColor = (r) => r >= 80 ? '#16a34a' : r >= 50 ? '#d97706' : '#dc2626';
    const rateBg    = (r) => r >= 80 ? '#dcfce7' : r >= 50 ? '#fef9c3' : '#fee2e2';

    // ── KPI section ──────────────────────────────────────────────────────────
    const kpiRows = (data.kpi || []).map(k => `
      <tr>
        <td><span class="badge-currency">${k.currency}</span></td>
        <td>${fmt(k.totalTxns)}</td>
        <td>${fmt(k.capturedTxns)}</td>
        <td><span style="background:${rateBg(k.successRate)};color:${rateColor(k.successRate)};padding:2px 8px;border-radius:10px;font-weight:600;">${fmtPct(k.successRate)}</span></td>
        <td>${fmtAmt(k.totalAmount)}</td>
        <td>${fmtAmt(k.capturedAmount)}</td>
      </tr>`).join('');

    // ── Status summary ───────────────────────────────────────────────────────
    const statusBlocks = (data.statusSummary || []).map(g => `
      <div class="status-block">
        <div class="status-block-header">
          <span class="badge-currency">${g.currency}</span>
          <span style="background:${rateBg(g.successRate)};color:${rateColor(g.successRate)};padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;">Success: ${fmtPct(g.successRate)}</span>
        </div>
        <table class="inner-table">
          <thead><tr>
            <th>Status</th><th>Count</th><th>Amount</th>
          </tr></thead>
          <tbody>
            <tr class="row-total"><td>Total</td><td>${fmt(g.total)}</td><td>${fmtAmt(g.totalAmount)}</td></tr>
            <tr><td>Captured</td><td>${fmt(g.captured)}</td><td>${fmtAmt(g.capturedAmount)}</td></tr>
            <tr><td>Failed</td><td>${fmt(g.failed)}</td><td>${fmtAmt(g.failedAmount)}</td></tr>
            <tr><td>Pending</td><td>${fmt(g.pending)}</td><td>${fmtAmt(g.pendingAmount)}</td></tr>
            <tr><td>Dropped</td><td>${fmt(g.dropped)}</td><td>${fmtAmt(g.droppedAmount)}</td></tr>
            <tr><td>Cancelled</td><td>${fmt(g.cancelled)}</td><td>${fmtAmt(g.cancelledAmount)}</td></tr>
            <tr><td>Refund</td><td>${fmt(g.refund)}</td><td>${fmtAmt(g.refundAmount)}</td></tr>
          </tbody>
        </table>
      </div>`).join('');

    // ── Terminal summary ─────────────────────────────────────────────────────
    const terminalRows = (data.terminalSummary || []).slice(0, 20).map(t => `
      <tr>
        <td class="mono">${t.terminal}</td>
        <td>${fmt(t.total)}</td>
        <td>${fmt(t.captured)}</td>
        <td><span style="background:${rateBg(t.successRate)};color:${rateColor(t.successRate)};padding:2px 6px;border-radius:10px;font-size:11px;font-weight:600;">${fmtPct(t.successRate)}</span></td>
        <td>${fmtAmt(t.totalAmount)}</td>
        <td>${fmtAmt(t.capturedAmount)}</td>
      </tr>`).join('');

    // ── Failure reasons ──────────────────────────────────────────────────────
    const totalFailures = (data.failureReasons || []).reduce((s, f) => s + f.count, 0);
    const failureRows = (data.failureReasons || []).map(f => {
      const pct = totalFailures > 0 ? Math.round((f.count / totalFailures) * 100) : 0;
      return `<tr>
        <td>${f.reason}</td>
        <td>${fmt(f.count)}</td>
        <td>
          <div style="background:#f1f5f9;border-radius:4px;height:8px;width:200px;display:inline-block;vertical-align:middle;">
            <div style="background:#ef4444;height:100%;width:${pct}%;border-radius:4px;"></div>
          </div>
          <span style="margin-left:6px;font-size:11px;color:#64748b;">${pct}%</span>
        </td>
      </tr>`;
    }).join('');

    // ── Card BIN ─────────────────────────────────────────────────────────────
    const cardRows = (data.cardBinSummary || []).slice(0, 15).map(c => `
      <tr>
        <td>${c.bin}</td>
        <td>${c.cardType}</td>
        <td>${fmt(c.count)}</td>
        <td>${fmtAmt(c.amount)}</td>
      </tr>`).join('');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, sans-serif; font-size: 12px; color: #1e293b; padding: 24px; background: #fff; }
  h1  { font-size: 20px; color: #1e293b; margin-bottom: 4px; }
  .subtitle { font-size: 12px; color: #64748b; margin-bottom: 24px; }
  .section { margin-bottom: 24px; }
  .section-title { font-size: 14px; font-weight: 700; color: #1e293b; margin-bottom: 10px; padding-bottom: 4px; border-bottom: 2px solid #6366f1; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  th { background: #f1f5f9; padding: 7px 10px; text-align: left; font-weight: 600; color: #475569; font-size: 11px; }
  td { padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #334155; font-size: 11px; }
  tr:last-child td { border-bottom: none; }
  .badge-currency { display: inline-block; padding: 2px 8px; background: #ede9fe; color: #6d28d9; border-radius: 4px; font-size: 11px; font-weight: 700; }
  .status-block { margin-bottom: 14px; border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; }
  .status-block-header { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
  .inner-table { width: 100%; }
  .row-total td { font-weight: 700; background: #f8fafc; }
  .mono { font-family: monospace; font-size: 10px; color: #6366f1; max-width: 200px; word-break: break-all; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <h1>Summary Report</h1>
  <p class="subtitle">Period: ${data.title?.replace('Summary Report', '').trim() || data.dateRange || 'N/A'}</p>

  <!-- KPI -->
  <div class="section">
    <div class="section-title">Key Performance Indicators</div>
    <table>
      <thead><tr>
        <th>Currency</th><th>Total Txns</th><th>Captured</th><th>Success Rate</th><th>Total Amount</th><th>Captured Amount</th>
      </tr></thead>
      <tbody>${kpiRows || '<tr><td colspan="6" style="text-align:center;color:#94a3b8;">No data</td></tr>'}</tbody>
    </table>
  </div>

  <!-- Status Summary -->
  <div class="section">
    <div class="section-title">Status Summary</div>
    ${statusBlocks || '<p style="color:#94a3b8;font-size:12px;">No data</p>'}
  </div>

  ${terminalRows ? `
  <!-- Terminal Summary -->
  <div class="section">
    <div class="section-title">Terminal-Wise Transactions</div>
    <table>
      <thead><tr>
        <th>Terminal</th><th>Total</th><th>Captured</th><th>Success %</th><th>Total Amount</th><th>Captured Amount</th>
      </tr></thead>
      <tbody>${terminalRows}</tbody>
    </table>
  </div>` : ''}

  ${failureRows ? `
  <!-- Failure Reasons -->
  <div class="section">
    <div class="section-title">Failure Reasons (Top 10)</div>
    <table>
      <thead><tr><th>Reason</th><th>Count</th><th>Share</th></tr></thead>
      <tbody>${failureRows}</tbody>
    </table>
  </div>` : ''}

  ${cardRows ? `
  <!-- Card BIN Summary -->
  <div class="section">
    <div class="section-title">Card BIN &amp; Type Summary</div>
    <table>
      <thead><tr><th>BIN</th><th>Card Type</th><th>Count</th><th>Amount</th></tr></thead>
      <tbody>${cardRows}</tbody>
    </table>
  </div>` : ''}
</body>
</html>`;

    const browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'networkidle0' });
      await page.pdf({ path: filePath, format: 'A4', printBackground: true, margin: { top: '16mm', bottom: '16mm', left: '14mm', right: '14mm' } });
    } finally {
      await browser.close();
    }
  }

  /**
   * Export to CSV
   * @param {Object} data - Formatted data with headers and rows
   * @param {String} fileName - Output filename
   * @returns {Promise<String>} - File path
   */
  async exportToCSV(data, fileName) {
    try {
      const parser = new Parser({ fields: data.headers });
      const csv = parser.parse(data.rows);

      const filePath = path.join(this.exportDir, fileName);
      fs.writeFileSync(filePath, csv);

      return filePath;
    } catch (error) {
      console.error('CSV export error:', error);
      throw error;
    }
  }

  /**
   * Export to Excel
   * @param {Object} data - Formatted data with headers and rows
   * @param {String} fileName - Output filename
   * @returns {Promise<String>} - File path
   */
  async exportToExcel(data, fileName) {
    try {
      const ExcelJS = require('exceljs');
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Report');

      // Add headers
      worksheet.columns = data.headers.map(h => ({
        header: h,
        key: h,
        width: 20
      }));
      styleHeader(worksheet);

      // Add rows
      data.rows.forEach(row => {
        const rowObject = {};
        data.headers.forEach((header, index) => {
          rowObject[header] = row[index];
        });
        styleRow(worksheet.addRow(rowObject));
      });

      const filePath = path.join(this.exportDir, fileName);
      await workbook.xlsx.writeFile(filePath);

      return filePath;
    } catch (error) {
      console.error('Excel export error:', error);
      throw error;
    }
  }
}

module.exports = new ExportService();
