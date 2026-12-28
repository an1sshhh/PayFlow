'use strict';
/**
 * Summary Report PDF Generator
 * Builds a rich, pixel-perfect PDF using SVG charts (no browser rendering).
 * Matches the on-screen layout: KPI, Collections line chart, 4 donuts,
 * Funnel bars, Failure reasons, Terminal table.
 */

const path      = require('path');
const fs        = require('fs');

// ── Palettes ─────────────────────────────────────────────────────────────────
const PALETTE = [
  '#5470c6','#91cc75','#fac858','#ee6666','#73c0de','#3ba272',
  '#fc8452','#9a60b4','#ea7ccc','#ff9f7f','#a5c8ed','#d7bc8d'
];
const FUNNEL_COLORS = ['#6366f1','#0ea5e9','#22c55e'];

// ── Helpers ───────────────────────────────────────────────────────────────────
const fmt    = (n) => (n ?? 0).toLocaleString('en-US');
const fmtAmt = (a) => (a ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (p) => `${(p ?? 0).toFixed(2)}%`;
const esc    = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const rateColor = (r) => r >= 80 ? '#16a34a' : r >= 50 ? '#d97706' : '#dc2626';
const rateBg    = (r) => r >= 80 ? '#dcfce7' : r >= 50 ? '#fef9c3' : '#fee2e2';
const metricCell = (count, amount, color) => `
  <div class="metric-cell">
    <div class="metric-count">${fmt(count || 0)}</div>
    <div class="metric-amount" style="color:${color};">${fmtAmt(amount || 0)}</div>
  </div>`;

// ── SVG Donut builder ─────────────────────────────────────────────────────────
function buildDonut(items, title, colors = PALETTE) {
  const total = items.reduce((s, x) => s + (x.count || 0), 0);
  const cx = 90, cy = 90, R = 72, r = 42;
  let angle = -Math.PI / 2, slices = '';

  if (total > 0) {
    items.forEach((item, i) => {
      if (!item.count) return;
      const sweep = (item.count / total) * 2 * Math.PI;
      const x1 = cx + R * Math.cos(angle),    y1 = cy + R * Math.sin(angle);
      angle += sweep;
      const x2  = cx + R  * Math.cos(angle),  y2  = cy + R  * Math.sin(angle);
      const ix1 = cx + r  * Math.cos(angle - sweep), iy1 = cy + r * Math.sin(angle - sweep);
      const ix2 = cx + r  * Math.cos(angle),  iy2 = cy + r  * Math.sin(angle);
      const lg  = sweep > Math.PI ? 1 : 0;
      const c   = colors[i % colors.length];
      slices += `<path d="M ${ix1} ${iy1} L ${x1} ${y1} A ${R} ${R} 0 ${lg} 1 ${x2} ${y2} L ${ix2} ${iy2} A ${r} ${r} 0 ${lg} 0 ${ix1} ${iy1} Z" fill="${c}" opacity="0.92"/>`;
    });
  } else {
    slices = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="#e5e7eb"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="#fff"/>`;
  }

  const legend = items.map((x, i) => {
    const pct = total > 0 ? ((x.count / total) * 100).toFixed(1) : '0.0';
    return `<tr>
      <td style="padding:2px 3px;width:10px"><div style="width:7px;height:7px;border-radius:2px;background:${colors[i % colors.length]};margin-top:1px;"></div></td>
      <td style="padding:2px 3px;font-size:6.5px;color:#374151;max-width:80px;word-break:break-word;">${esc(x.name)}</td>
      <td style="padding:2px 3px;font-size:6.5px;font-weight:700;color:#111827;text-align:right;">${fmt(x.count)}</td>
      <td style="padding:2px 3px;font-size:6.5px;color:#6b7280;text-align:right;">${pct}%</td>
    </tr>`;
  }).join('');

  return `<div class="chart-card">
    <div class="chart-card-title">${esc(title)}</div>
    <div style="display:flex;align-items:flex-start;gap:6px;">
      <svg width="180" height="180" viewBox="0 0 180 180" style="flex-shrink:0;">
        ${slices}
        <text x="${cx}" y="${cy-5}" text-anchor="middle" fill="#1a2b4a" font-size="14" font-weight="bold" font-family="Arial,sans-serif">${fmt(total)}</text>
        <text x="${cx}" y="${cy+10}" text-anchor="middle" fill="#6b7280" font-size="7" font-family="Arial,sans-serif">total</text>
      </svg>
      <table style="width:100%;border-collapse:collapse;margin-top:4px;">${legend}</table>
    </div>
  </div>`;
}

// ── SVG Line chart (collections over time) ───────────────────────────────────
function buildLineChart(collectionsOverTime, allDates) {
  if (!collectionsOverTime.length || !allDates.length) {
    return `<div class="chart-card" style="display:flex;align-items:center;justify-content:center;height:160px;color:#94a3b8;font-size:8px;">No collections data</div>`;
  }

  const W = 540, H = 120, padL = 60, padR = 10, padT = 10, padB = 30;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  // compute global max
  let maxVal = 0;
  collectionsOverTime.forEach(s => s.series.forEach(p => { if (p.amount > maxVal) maxVal = p.amount; }));
  if (maxVal === 0) maxVal = 1;

  const xScale = (i) => padL + (i / (allDates.length - 1 || 1)) * plotW;
  const yScale = (v) => padT + plotH - (v / maxVal) * plotH;

  const yLabels = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const val = maxVal * f;
    const y   = yScale(val);
    const label = val >= 1000000 ? `${(val/1000000).toFixed(1)}M`
                : val >= 1000    ? `${(val/1000).toFixed(0)}K`
                : val.toFixed(0);
    return `<text x="${padL - 4}" y="${y + 3}" text-anchor="end" font-size="6" fill="#6b7280">${label}</text>
            <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#f1f5f9" stroke-width="0.5"/>`;
  }).join('');

  // x-axis — show ~8 labels max
  const step = Math.max(1, Math.floor(allDates.length / 8));
  const xLabels = allDates.map((d, i) => {
    if (i % step !== 0 && i !== allDates.length - 1) return '';
    return `<text x="${xScale(i)}" y="${H - 4}" text-anchor="middle" font-size="5.5" fill="#6b7280">${d.slice(5)}</text>`;
  }).join('');

  const lines = collectionsOverTime.map((s, si) => {
    const c = PALETTE[si % PALETTE.length];
    const pts = allDates.map((d, i) => {
      const p = s.series.find(x => x.date === d);
      return `${xScale(i)},${yScale(p ? p.amount : 0)}`;
    }).join(' ');
    return `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="1.2" stroke-linejoin="round"/>`;
  }).join('');

  const legendItems = collectionsOverTime.map((s, si) =>
    `<span style="display:inline-flex;align-items:center;gap:3px;margin-right:8px;font-size:7px;color:#374151;">
      <span style="display:inline-block;width:16px;height:2px;background:${PALETTE[si % PALETTE.length]};border-radius:1px;"></span>${esc(s.currency)}
    </span>`
  ).join('');

  return `<div class="chart-card">
    <div class="chart-card-title">Collections Over Time — Captured amount per day, grouped by currency</div>
    <div style="font-size:7px;color:#6b7280;margin-bottom:4px;">${legendItems}</div>
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;">
      ${yLabels}${xLabels}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT+plotH}" stroke="#e2e8f0" stroke-width="0.7"/>
      <line x1="${padL}" y1="${padT+plotH}" x2="${W-padR}" y2="${padT+plotH}" stroke="#e2e8f0" stroke-width="0.7"/>
      ${lines}
    </svg>
  </div>`;
}

// ── Horizontal bar funnel ─────────────────────────────────────────────────────
function buildFunnel(funnel, overallRate) {
  if (!funnel.length) return '';
  const maxCount = funnel[0].count || 1;

  const rows = funnel.map((stage, i) => {
    const widthPct = Math.max(5, Math.round((stage.count / maxCount) * 100));
    const c = FUNNEL_COLORS[i % FUNNEL_COLORS.length];
    const conv = i > 0 && funnel[i-1].count
      ? `<div style="font-size:6.5px;color:#6b7280;padding:1px 0 1px 90px;">↓ ${((stage.count/funnel[i-1].count)*100).toFixed(2)}% conversion</div>`
      : '';
    return `${conv}
    <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
      <div style="width:80px;font-size:7px;font-weight:600;color:#475569;text-align:right;">${esc(stage.stage)}</div>
      <div style="flex:1;background:#f1f5f9;border-radius:3px;height:22px;position:relative;">
        <div style="width:${widthPct}%;height:100%;background:${c};border-radius:3px;display:flex;align-items:center;justify-content:center;">
          <span style="font-size:7px;font-weight:700;color:#fff;">${fmt(stage.count)}</span>
        </div>
      </div>
      <div style="width:70px;font-size:7px;color:#64748b;font-weight:500;">${fmt(stage.count)} txns</div>
    </div>`;
  }).join('');

  const rc = rateColor(overallRate), rb = rateBg(overallRate);
  return `<div class="chart-card">
    <div class="chart-card-title">Payment Funnel — Transaction flow from initiated to captured</div>
    ${rows}
    <div style="display:flex;align-items:center;gap:10px;margin-top:8px;padding:8px 10px;background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;">
      <span style="font-size:8px;font-weight:600;color:#475569;">Overall Conversion Rate</span>
      <span style="font-size:16px;font-weight:800;background:${rb};color:${rc};padding:2px 12px;border-radius:6px;">${fmtPct(overallRate)}</span>
    </div>
  </div>`;
}

// ── CSS ───────────────────────────────────────────────────────────────────────
const CSS = `
@page { size:A4 portrait; margin:10mm 12mm; }
*  { box-sizing:border-box; margin:0; padding:0; -webkit-print-color-adjust:exact!important; print-color-adjust:exact!important; }
body { font-family:Arial,sans-serif; font-size:9px; color:#111827; background:#fff; }

.report-header { display:flex; justify-content:space-between; align-items:center; gap:12px; padding-bottom:8px; border-bottom:2px solid #1a2b4a; margin-bottom:10px; }
.report-meta { min-width:220px; text-align:right; }
.r-title  { font-size:13px; font-weight:700; color:#1a2b4a; text-align:right; }
.r-merchant { font-size:8.5px; font-weight:700; color:#334155; margin-top:2px; text-align:right; max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.r-sub    { font-size:7.5px; color:#6b7280; margin-top:2px; text-align:right; }
.brand    { font-size:20px; font-weight:800; color:#1a2b4a; letter-spacing:-0.5px; }
.brand span { color:#fbbf24; }

.section  { margin-bottom:10px; }
.sec-title { font-size:7.5px; font-weight:700; color:#6b7280; letter-spacing:0.5px; text-transform:uppercase; padding-bottom:3px; border-bottom:1px solid #e5e7eb; margin-bottom:6px; }

/* KPI cards */
.kpi-row  { display:flex; gap:6px; margin-bottom:8px; }
.kpi-card { flex:1; border:1px solid #e5e7eb; border-radius:5px; padding:6px 8px; position:relative; }
.kpi-card::before { content:''; position:absolute; top:0; left:0; right:0; height:2px; border-radius:5px 5px 0 0; }
.kpi-card.navy::before  { background:#1a2b4a; }
.kpi-card.green::before { background:#16a34a; }
.kpi-card.red::before   { background:#dc2626; }
.kpi-label { font-size:6.5px; font-weight:700; color:#6b7280; text-transform:uppercase; letter-spacing:0.5px; }
.kpi-value { font-size:14px; font-weight:800; line-height:1.1; }
.kpi-value.navy  { color:#1a2b4a; }
.kpi-value.green { color:#16a34a; }
.kpi-value.red   { color:#dc2626; }

/* Tables */
table.dt  { width:100%; border-collapse:collapse; table-layout:fixed; }
table.dt th { background:#1a2b4a; color:#fff; font-size:6px; font-weight:700; padding:4px 4px; text-align:left; line-height:1.15; white-space:nowrap; }
table.dt th.r { text-align:right; }
table.dt td { padding:4px 4px; font-size:7px; border-bottom:1px solid #f3f4f6; vertical-align:middle; overflow:hidden; }
table.dt td.r { text-align:right; white-space:nowrap; }
table.dt tr:nth-child(even) td { background:#f9fafb; }
.mono-cell { font-family:monospace; font-size:6px; color:#6366f1; word-break:break-all; }
.col-currency { width:11%; }
.col-small { width:9.5%; }
.col-metric { width:10.5%; }
.col-rate { width:11%; }
.col-amount { width:15%; }
.metric-cell { display:block; line-height:1.05; text-align:right; white-space:nowrap; }
.metric-count { font-size:7px; font-weight:700; color:#111827; }
.metric-amount { font-size:5.2px; font-weight:600; margin-top:1px; }

/* Status grid */
.status-grid { display:grid; grid-template-columns:repeat(8,1fr); gap:3px; margin-bottom:6px; }
.st-tile { border-radius:4px; padding:4px 3px; text-align:center; border:1px solid transparent; }
.st-label { font-size:5.5px; font-weight:700; text-transform:uppercase; margin-bottom:1px; }
.st-count { font-size:10px; font-weight:800; }
.st-amt   { font-size:5.5px; color:#64748b; }
.st-total      { background:#f1f5f9; border-color:#cbd5e1; }
.st-captured   { background:#f0fdf4; border-color:#86efac; }
.st-failed     { background:#fff1f2; border-color:#fca5a5; }
.st-pending    { background:#fffbeb; border-color:#fcd34d; }
.st-dropped    { background:#f5f3ff; border-color:#c4b5fd; }
.st-cancelled  { background:#fff7ed; border-color:#fdba74; }
.st-refund     { background:#eff6ff; border-color:#93c5fd; }
.st-created    { background:#f8fafc; border-color:#e2e8f0; }

/* Chart cards */
.chart-card { border:1px solid #e5e7eb; border-radius:5px; padding:8px; margin-bottom:8px; }
.chart-card-title { font-size:7px; font-weight:700; color:#6b7280; text-transform:uppercase; letter-spacing:0.4px; padding-bottom:4px; border-bottom:1px solid #f1f5f9; margin-bottom:6px; }
.two-col { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px; }

/* Failure bars */
.fail-row { display:grid; grid-template-columns:1fr 40px 120px; align-items:center; gap:6px; padding:2px 0; }
.fail-label { font-size:7px; color:#334155; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.fail-count { font-size:7px; color:#64748b; font-weight:600; text-align:right; }
.fail-bar-wrap { background:#f1f5f9; border-radius:3px; height:6px; }
.fail-bar { height:100%; background:#ef4444; border-radius:3px; min-width:2px; }

.rate-pill { display:inline-block; padding:1px 6px; border-radius:8px; font-size:6.5px; font-weight:600; }
.badge-cur { display:inline-block; padding:1px 6px; background:#ede9fe; color:#6d28d9; border-radius:3px; font-size:6.5px; font-weight:700; }
`;

// ── Main export function ───────────────────────────────────────────────────────
async function generateSummaryPDF(data, filePath) {
  const { default: puppeteer } = await import('puppeteer');
  const kpi            = data.kpi            || [];
  const statusSummary  = data.statusSummary  || [];
  const cotSeries      = data.collectionsOverTime || [];
  const allDates       = data.allDates       || [];
  const dist           = data.distributions  || {};
  const funnel         = data.funnel         || [];
  const failureReasons = data.failureReasons || [];
  const terminalSummary= data.terminalSummary|| [];
  const dateRange      = data.dateRange      || '';
  const merchantName   = data.merchantName || data.meta?.merchant_name || 'All Merchants';

  // ── KPI global summary ────────────────────────────────────────────────────
  const totalTxns    = kpi.reduce((s, k) => s + (k.totalTxns || 0), 0);
  const capturedTxns = kpi.reduce((s, k) => s + (k.capturedTxns || 0), 0);
  const overallRate  = totalTxns > 0 ? Math.round((capturedTxns / totalTxns) * 10000) / 100 : 0;

  const kpiCards = `
  <div class="kpi-row">
    <div class="kpi-card navy">
      <div class="kpi-label">Total Transactions</div>
      <div class="kpi-value navy">${fmt(totalTxns)}</div>
    </div>
    <div class="kpi-card green">
      <div class="kpi-label">Captured Transactions</div>
      <div class="kpi-value green">${fmt(capturedTxns)}</div>
    </div>
    <div class="kpi-card" style="border-top:2px solid ${rateColor(overallRate)};">
      <div class="kpi-label">Success Rate</div>
      <div class="kpi-value" style="color:${rateColor(overallRate)};">${fmtPct(overallRate)}</div>
    </div>
  </div>`;

  const kpiTableRows = kpi.map(k => `
    <tr>
      <td><span class="badge-cur">${esc(k.currency)}</span></td>
      <td class="r">${fmt(k.totalTxns)}</td>
      <td class="r">${fmt(k.capturedTxns)}</td>
      <td class="r">${metricCell(k.failedTxns, k.failedAmount, '#b91c1c')}</td>
      <td class="r">${metricCell(k.droppedTxns, k.droppedAmount, '#6d28d9')}</td>
      <td class="r">${metricCell(k.refundTxns, k.refundAmount, '#1d4ed8')}</td>
      <td class="r"><span class="rate-pill" style="background:${rateBg(k.successRate)};color:${rateColor(k.successRate)};">${fmtPct(k.successRate)}</span></td>
      <td class="r">${fmtAmt(k.totalAmount)}</td>
      <td class="r">${fmtAmt(k.capturedAmount)}</td>
    </tr>`).join('');

  // ── Status summary ────────────────────────────────────────────────────────
  const statusBlocks = statusSummary.map(g => `
    <div style="margin-bottom:8px;">
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
        <span class="badge-cur">${esc(g.currency)}</span>
        <span class="rate-pill" style="background:${rateBg(g.successRate)};color:${rateColor(g.successRate)};">Success: ${fmtPct(g.successRate)}</span>
      </div>
      <div class="status-grid">
        <div class="st-tile st-total"><div class="st-label" style="color:#475569;">Total</div><div class="st-count">${fmt(g.total)}</div><div class="st-amt">${fmtAmt(g.totalAmount)}</div></div>
        <div class="st-tile st-captured"><div class="st-label" style="color:#16a34a;">Captured</div><div class="st-count" style="color:#15803d;">${fmt(g.captured)}</div><div class="st-amt">${fmtAmt(g.capturedAmount)}</div></div>
        <div class="st-tile st-failed"><div class="st-label" style="color:#dc2626;">Failed</div><div class="st-count" style="color:#b91c1c;">${fmt(g.failed)}</div><div class="st-amt">${fmtAmt(g.failedAmount)}</div></div>
        <div class="st-tile st-pending"><div class="st-label" style="color:#d97706;">Pending</div><div class="st-count" style="color:#b45309;">${fmt(g.pending)}</div><div class="st-amt">${fmtAmt(g.pendingAmount)}</div></div>
        <div class="st-tile st-dropped"><div class="st-label" style="color:#7c3aed;">Dropped</div><div class="st-count" style="color:#6d28d9;">${fmt(g.dropped)}</div><div class="st-amt">${fmtAmt(g.droppedAmount)}</div></div>
        <div class="st-tile st-cancelled"><div class="st-label" style="color:#ea580c;">Cancelled</div><div class="st-count" style="color:#c2410c;">${fmt(g.cancelled)}</div><div class="st-amt">${fmtAmt(g.cancelledAmount)}</div></div>
        <div class="st-tile st-refund"><div class="st-label" style="color:#2563eb;">Refund</div><div class="st-count" style="color:#1d4ed8;">${fmt(g.refund)}</div><div class="st-amt">${fmtAmt(g.refundAmount)}</div></div>
        <div class="st-tile st-created"><div class="st-label" style="color:#64748b;">Created</div><div class="st-count" style="color:#475569;">${fmt(g.created)}</div><div class="st-amt">${fmtAmt(g.createdAmount)}</div></div>
      </div>
    </div>`).join('');

  // ── Distribution donuts ───────────────────────────────────────────────────
  const statusDonut  = buildDonut(dist.statusDist      || [], 'By Status');
  const acquirerDonut= buildDonut(dist.acquirerDist    || [], 'By Acquirer');
  const currencyDonut= buildDonut(dist.currencyDist    || [], 'By Currency');
  const payTypeDonut = buildDonut(dist.paymentTypeDist || [], 'By Payment Type');

  // ── Failure reasons ───────────────────────────────────────────────────────
  const totalFails = failureReasons.reduce((s, f) => s + f.count, 0);
  const failBars   = failureReasons.map(f => {
    const pct = totalFails > 0 ? Math.round((f.count / totalFails) * 100) : 0;
    return `<div class="fail-row">
      <div class="fail-label">${esc(f.reason)}</div>
      <div class="fail-count">${fmt(f.count)}</div>
      <div class="fail-bar-wrap"><div class="fail-bar" style="width:${pct}%;"></div></div>
    </div>`;
  }).join('');

  // ── Terminal table ────────────────────────────────────────────────────────
  const termRows = terminalSummary.map(t => `
    <tr>
      <td class="mono-cell">${esc(t.terminal)}</td>
      <td>${esc(t.terminalName || '-')}</td>
      <td class="r">${fmt(t.total)}</td>
      <td class="r">${fmt(t.captured)}</td>
      <td class="r"><span class="rate-pill" style="background:${rateBg(t.successRate)};color:${rateColor(t.successRate)};">${fmtPct(t.successRate)}</span></td>
      <td class="r">${fmtAmt(t.totalAmount)}</td>
      <td class="r">${fmtAmt(t.capturedAmount)}</td>
    </tr>`).join('');

  // ── Load logo ─────────────────────────────────────────────────────────────
  // Try multiple path options to handle different deployment scenarios
  const possibleLogoPaths = [
    path.join(__dirname, '../../../src/assets/images/payflowlogo.svg'),
    path.join(process.cwd(), 'src/assets/images/payflowlogo.svg'),
    path.join(process.cwd(), '../src/assets/images/payflowlogo.svg'),
    path.join(process.cwd(), '../../src/assets/images/payflowlogo.svg'),
  ];

  let logoB64 = null;
  for (const logoPath of possibleLogoPaths) {
    if (fs.existsSync(logoPath)) {
      logoB64 = 'data:image/svg+xml;base64,' + fs.readFileSync(logoPath).toString('base64');
      break;
    }
  }

  const logoBrandHtml = logoB64
    ? `<div class="brand"><img src="${logoB64}" alt="PayFlow" style="height:40px;"/></div>`
    : `<div class="brand" style="font-size:20px;font-weight:800;color:#1a2b4a;letter-spacing:-0.5px;">Ve<span style="color:#fbbf24;">Pay</span></div>`;

  // ── Assemble HTML ─────────────────────────────────────────────────────────
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/>
<title>Summary Report</title>
<style>${CSS}</style>
</head><body>

<div class="report-header">
  ${logoBrandHtml}
  <div class="report-meta">
    <div class="r-title">Summary Report</div>
    <div class="r-merchant">${esc(merchantName)}</div>
    <div class="r-sub">${esc(dateRange)}</div>
  </div>
</div>

<!-- KPI -->
<div class="section">
  <div class="sec-title">Key Performance Indicators</div>
  ${kpiCards}
  <table class="dt">
    <thead><tr>
      <th class="col-currency">Currency</th><th class="r col-small">Total Txns</th><th class="r col-small">Captured</th>
      <th class="r col-metric">Failed</th><th class="r col-metric">Dropped</th><th class="r col-metric">Refund</th>
      <th class="r col-rate">Success Rate</th><th class="r col-amount">Total Amount</th><th class="r col-amount">Captured Amount</th>
    </tr></thead>
    <tbody>${kpiTableRows || '<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:10px">No data</td></tr>'}</tbody>
  </table>
</div>

<!-- Status Summary removed from PDF -->

<!-- Collections Over Time -->
<div class="section">
  <div class="sec-title">Collections Over Time</div>
  ${buildLineChart(cotSeries, allDates)}
</div>

<!-- Transaction Distributions -->
<div class="section">
  <div class="sec-title">Transaction Distributions</div>
  <div class="two-col">
    ${statusDonut}
    ${acquirerDonut}
  </div>
  <div class="two-col">
    ${currencyDonut}
    ${payTypeDonut}
  </div>
</div>

<!-- Payment Funnel -->
<div class="section">
  <div class="sec-title">Payment Funnel</div>
  ${buildFunnel(funnel, overallRate)}
</div>

${failBars ? `
<!-- Failure Reasons -->
<div class="section">
  <div class="sec-title">Payment Failure Reasons — total failed: ${fmt(totalFails)}</div>
  <div class="chart-card">${failBars}</div>
</div>` : ''}

${termRows ? `
<!-- Terminal-Wise Transactions -->
<div class="section">
  <div class="sec-title">Terminal-Wise Transactions</div>
  <table class="dt">
    <thead><tr>
      <th>API Key</th><th>Terminal Name</th>
      <th class="r">Total</th><th class="r">Captured</th><th class="r">Success %</th>
      <th class="r">Total Amount</th><th class="r">Captured Amount</th>
    </tr></thead>
    <tbody>${termRows}</tbody>
  </table>
</div>` : ''}

</body></html>`;

  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });
    await page.pdf({
      path: filePath,
      format: 'A4',
      printBackground: true,
      margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' }
    });
  } finally {
    await browser.close();
  }
}

module.exports = { generateSummaryPDF };
