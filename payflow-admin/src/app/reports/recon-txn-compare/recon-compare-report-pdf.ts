import type { jsPDF } from 'jspdf';

import type { CompareCell, ExceptionItem, ListedRecord, ReconReportModel, TerminalStat } from './recon-aggregate';
import { isPointsType, payflowCompareAmount } from './recon-aggregate';

type RGB = [number, number, number];
type Align = 'left' | 'right' | 'center';

export interface ReportMeta {
  title: string;
  fromDate: string;
  toDate: string;
  generatedAt: string;
  logo: string | null;
  /** Filters that were applied, shown on the last page. */
  filters?: { label: string; value: string }[];
  /** Also draw the pages after the summary (position, breakdowns, registers, definitions). Off by default: the PDF is the one summary page. */
  detail?: boolean;
}

/**
 * The report is titled with `meta.title` and has a terminal & status summary page, two further summary pages, a terminal scorecard, the exception register,
 * the matched / not-compared listing and a page of definitions. Every page is A4 landscape, so the PDF is one consistent size; the doc passed to
 * renderReconComparePdf must be created landscape (its first page is the summary).
 */
export const PAGE_FORMAT = 'a4';

// A4 landscape page (mm) and margin.
const LW = 297;
const LH = 210;
const M = 12;
const LCW = LW - 2 * M;
const L_BOTTOM = LH - 16;

const NAVY: RGB = [15, 27, 45];
const INK: RGB = [30, 41, 59];
const MUTED: RGB = [100, 116, 139];
const FAINT: RGB = [148, 163, 184];
const LINE: RGB = [226, 232, 240];
const SOFT: RGB = [248, 250, 252];
const GREEN: RGB = [22, 140, 90];
const RED: RGB = [138, 90, 18];
const BLUE: RGB = [29, 95, 191];
const VIOLET: RGB = [31, 138, 112];
const AMBER: RGB = [196, 105, 8];
const WHITE: RGB = [255, 255, 255];
const TINT_RED: RGB = [253, 226, 226];
const BG_RED: RGB = [255, 247, 247];
const BG_GREEN: RGB = [236, 248, 242];
const TINT_BLUE: RGB = [225, 236, 252];
const TINT_VIOLET: RGB = [236, 232, 251];
const PAYFLOW_TAG = BLUE;
const RECON_TAG = VIOLET;

// ── formatting ───────────────────────────────────────────────
const num = (n: number) => n.toLocaleString('en-US');
const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plain = (v: number | null | undefined) => (v == null ? '-' : Number(v).toFixed(2));
const dash = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : String(v));
const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : 0);
const rateColor = (r: number): RGB => (r >= 95 ? GREEN : r >= 80 ? AMBER : RED);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve));
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB;

/**
 * The single source for every headline percentage: shares of the *compared* records (matched + needs
 * attention), to one decimal, the second being 100 minus the first so the pair always adds up to 100.0%.
 */
function shares(a: { matched: number; mismatched: number }): { compared: number; matched: string; attention: string } {
  const compared = a.matched + a.mismatched;
  if (compared === 0) return { compared, matched: '-', attention: '-' };
  const matched = Math.round((a.matched / compared) * 1000) / 10;
  return { compared, matched: `${matched.toFixed(1)}%`, attention: `${(100 - matched).toFixed(1)}%` };
}

// ── drawing helpers ──────────────────────────────────────────
function label(doc: jsPDF, s: string, x: number, y: number, size: number, color: RGB, opts: {
  bold?: boolean; align?: Align; charSpace?: number;
} = {}): void {
  doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
  doc.setFontSize(size);
  doc.setTextColor(...color);
  if (opts.charSpace) doc.setCharSpace(opts.charSpace);
  doc.text(s, x, y, { align: opts.align || 'left' });
  if (opts.charSpace) doc.setCharSpace(0);
}

/** Wrapped paragraph; returns the y below the last line. */
function paragraph(doc: jsPDF, s: string, x: number, y: number, w: number, size: number, color: RGB, opts: { bold?: boolean; lead?: number } = {}): number {
  doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
  doc.setFontSize(size);
  doc.setTextColor(...color);
  const lines: string[] = doc.splitTextToSize(s, w);
  const lead = opts.lead ?? size * 0.45;
  lines.forEach((ln, i) => doc.text(ln, x, y + i * lead));
  return y + lines.length * lead;
}

/** Trims `s` with an ellipsis so it fits `maxW` at the current font settings. */
function fit(doc: jsPDF, s: string, maxW: number): string {
  if (doc.getTextWidth(s) <= maxW) return s;
  let out = s;
  while (out.length > 1 && doc.getTextWidth(`${out}...`) > maxW) out = out.slice(0, -1);
  return `${out.trimEnd()}...`;
}

function fitText(doc: jsPDF, s: string, maxW: number, size: number, bold = false): string {
  doc.setFont('helvetica', bold ? 'bold' : 'normal');
  doc.setFontSize(size);
  return fit(doc, s, maxW);
}

function card(doc: jsPDF, x: number, y: number, w: number, h: number): void {
  doc.setFillColor(...WHITE);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.roundedRect(x, y, w, h, 1.8, 1.8, 'FD');
}

function cardTitle(doc: jsPDF, x: number, y: number, w: number, title: string, hint = ''): void {
  label(doc, title.toUpperCase(), x + 6, y + 8, 7.5, MUTED, { bold: true, charSpace: 0.3 });
  if (hint) label(doc, hint, x + w - 6, y + 8, 7.5, FAINT, { align: 'right' });
}

function legend(doc: jsPDF, x: number, y: number, items: { name: string; color: RGB; line?: boolean }[], size = 7.5): void {
  let lx = x;
  for (const it of items) {
    doc.setFillColor(...it.color);
    doc.setDrawColor(...it.color);
    if (it.line) { doc.setLineWidth(0.5); doc.line(lx, y - 1, lx + 4, y - 1); doc.circle(lx + 2, y - 1, 0.7, 'F'); }
    else doc.rect(lx, y - 2.4, 2.8, 2.8, 'F');
    label(doc, it.name, lx + (it.line ? 5.5 : 4.5), y, size, MUTED);
    doc.setFontSize(size);
    lx += (it.line ? 5.5 : 4.5) + doc.getTextWidth(it.name) + 6;
  }
}

/** Ring slice as a polygon: jsPDF has no arc primitive. */
function ringSlice(doc: jsPDF, cx: number, cy: number, rOut: number, rIn: number, a0: number, a1: number, color: RGB): void {
  const steps = Math.max(2, Math.ceil(((a1 - a0) / (2 * Math.PI)) * 180));
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + rOut * Math.cos(a), cy + rOut * Math.sin(a)]);
  }
  for (let i = steps; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + rIn * Math.cos(a), cy + rIn * Math.sin(a)]);
  }
  const deltas = pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]);
  doc.setFillColor(...color);
  doc.setDrawColor(...color);
  doc.setLineWidth(0.1);   // hides hairline seams between neighbouring slices
  doc.lines(deltas, pts[0][0], pts[0][1], [1, 1], 'FD', true);
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** The brand SVG rasterised once so jsPDF can embed it; null when it cannot be loaded (always null in Node). */
export async function loadLogoPng(url = '/assets/images/payflowlogo.svg'): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1152;
    canvas.height = 624;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

// ── page header ──────────────────────────────────────────────
function pageHeader(doc: jsPDF, meta: ReportMeta, title: string, sub: string, withLogo = true): number {
  for (let i = 0; i < 60; i++) {                         // thin blue -> violet strip across the top
    const t = i / 59;
    const c = mix(BLUE, VIOLET, t);
    doc.setFillColor(...c);
    doc.rect((LW / 60) * i, 0, LW / 60 + 0.2, 2.4, 'F');
  }
  if (withLogo) {
    if (meta.logo) doc.addImage(meta.logo, 'PNG', M, 8, 22, 12);
    else label(doc, 'PayFlow', M, 17, 17, BLUE, { bold: true });
  }
  const tx = withLogo ? M + 28 : M;
  label(doc, title, tx, sub ? 14.5 : 17.5, 17, NAVY, { bold: true });
  if (sub) label(doc, sub, tx, 20.5, 8.5, MUTED);
  return 27;
}


// ── page 1: terminal & status summary ────────────────────────
const TEAL: RGB = [13, 148, 136];
const PINK: RGB = [190, 24, 93];

const STATUS_COLORS: Record<string, RGB> = {
  CAPTURED: GREEN, PENDING: AMBER, INIT: BLUE, FAIL: RED, REFUNDED: VIOLET, PARTIAL_REFUNDED: TEAL,
  CHARGEBACK: PINK, 'NO ORDER': MUTED, OTHER: FAINT,
};
const EXTRA_COLORS: RGB[] = [[8, 145, 178], [161, 98, 7], [71, 85, 105]];
const statusColor = (name: string, i: number): RGB => STATUS_COLORS[name] ?? EXTRA_COLORS[i % EXTRA_COLORS.length];
const statusLabel = (name: string) => name.replace(/_/g, ' ');

/** Draws `s` (right-aligned unless `align` says otherwise), shrinking the font (down to `min`) until it fits `maxW`. */
function labelFit(doc: jsPDF, s: string, x: number, y: number, maxW: number, size: number, min: number, color: RGB, bold = false, align: Align = 'right'): void {
  let sz = size;
  doc.setFont('helvetica', bold ? 'bold' : 'normal');
  doc.setFontSize(sz);
  while (sz > min && doc.getTextWidth(s) > maxW) { sz -= 0.25; doc.setFontSize(sz); }
  label(doc, s, x, y, sz, color, { bold, align });
}

/** The amount in full, or in compact form (1.22B) when the full text will not fit `maxW` at the smallest size used. */
function moneyFit(doc: jsPDF, v: number, maxW: number, size: number): string {
  const full = money(v);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(Math.max(4.5, size * 0.6));
  if (doc.getTextWidth(full) <= maxW) return full;
  const abs = Math.abs(v);
  const [div, suffix] = abs >= 1e9 ? [1e9, 'B'] : abs >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  return `${(v / div).toFixed(2)}${suffix}`;
}

function drawSummary(doc: jsPDF, a: ReconReportModel, meta: ReportMeta): void {
  const ss = a.statusSummary;
  const colors = ss.statuses.map((st, i) => statusColor(st, i));

  // Header band
  const hy = 8;
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, hy, LCW, 24, 1.8, 1.8, 'F');
  doc.setFillColor(...WHITE);
  doc.roundedRect(M + 4, hy + 4, 30, 16, 1.5, 1.5, 'F');
  if (meta.logo) doc.addImage(meta.logo, 'PNG', M + 6, hy + 5.5, 26, 13);
  else label(doc, 'PayFlow', M + 19, hy + 15, 14, BLUE, { bold: true, align: 'center' });
  const rx = M + LCW - 5;
  label(doc, meta.title, rx, hy + 9.5, 15, WHITE, { bold: true, align: 'right' });
  label(doc, `PayFlow vs Project Wise (Recon)  -  ${periodText(meta)}`, rx, hy + 15, 8, [203, 213, 225], { align: 'right' });
  label(doc, `Currency AED   |   Generated ${meta.generatedAt}`, rx, hy + 20, 7, FAINT, { align: 'right' });
  for (let i = 0; i < 60; i++) {                          // blue -> green rule under the band
    doc.setFillColor(...mix(BLUE, GREEN, i / 59));
    doc.rect(M + (LCW / 60) * i, hy + 24, LCW / 60 + 0.2, 0.9, 'F');
  }

  // No transactions in the period: one clear message instead of empty tables.
  if (a.total === 0) {
    const ey = 38;
    const eh = 46;
    card(doc, M, ey, LCW, eh);
    doc.setFillColor(...BLUE);
    doc.rect(M, ey + 6, 1.4, eh - 12, 'F');
    label(doc, 'No transactions in this period', M + LCW / 2, ey + 20, 14, NAVY, { bold: true, align: 'center' });
    label(doc, `No PayFlow transactions were found for ${periodText(meta)}.`, M + LCW / 2, ey + 29, 9, MUTED, { align: 'center' });
    label(doc, 'Change the filters or the date range and download again.', M + LCW / 2, ey + 35, 8, FAINT, { align: 'center' });
    return;
  }

  // The page opens on the findings, then one table: every terminal (alphabetical) with its performance
  // figures, and under it, per PayFlow status, the PayFlow and Recon data side by side with the difference.
  const top = 38;
  const bottom = L_BOTTOM + 2;
  const titleH = 9;
  const tw = LCW;
  const nameX = M + 4;
  // Row heights: `compact` is the smallest that still lets the table share one page, `page` applies once it has to
  // continue, `max` stops a short table stretching.
  const { compact: compactRow, page: pageRow, max: maxRow, total: totalH, head: headH } = { compact: 7.5, page: 9, max: 10.5, total: 10, head: 12 };

  // Performance: how each terminal did. Capture and fail rates are shares of all its transactions, the match
  // rate is the matched records of all records, and the net difference is PayFlow minus Recon.
  const capturedAt = ss.statuses.indexOf('CAPTURED');
  const termStat = new Map(a.terminals.map((t) => [t.name, t]));
  type Perf = { name: string; total: number; captured: number; capturedAmount: number; failed: number; matched: number; attention: number; net: number };
  const ratio = (n: number, d: number): number | null => (d > 0 ? (n / d) * 100 : null);
  const pctText = (r: number | null) => (r === null ? '-' : `${r.toFixed(1)}%`);
  // Net difference: PayFlow minus Recon amount, as in the comparison table.
  // Failed transactions come from the comparison, whose statuses are never folded into OTHER.
  const failedOf = new Map(a.statusCompare.groups.map((g) => [g.name, g.rows.find((r) => r.status === 'FAIL')?.payflow.count ?? 0]));
  // Captured amount on the table's basis (the PayFlow amount the CSV's amount check uses), so Key findings and the table agree.
  const capturedAmountOf = new Map(a.statusCompare.groups.map((g) => [g.name, g.rows.find((r) => r.status === 'CAPTURED')?.payflow.amount ?? 0]));
  const attemptedAmount = a.statusCompare.totals.payflow.amount;
  const netOf = new Map(a.statusCompare.groups.map((g) => [g.name, g.payflow.amount - g.recon.amount]));
  const perfRows: Perf[] = ss.terminals.map((t) => {
    const m = termStat.get(t.name);
    return {
      name: t.name, total: t.count,
      captured: capturedAt >= 0 ? t.cells[capturedAt].count : 0, capturedAmount: capturedAmountOf.get(t.name) ?? 0,
      failed: failedOf.get(t.name) ?? 0,
      matched: m?.matched ?? 0, attention: m?.mismatched ?? 0, net: netOf.get(t.name) ?? 0,
    };
  }).sort((x, y) => (ratio(y.captured, y.total) ?? -1) - (ratio(x.captured, x.total) ?? -1) || y.total - x.total || x.name.localeCompare(y.name, undefined, { numeric: true }));
  const perfTotals: Perf = {
    name: 'Overall', total: ss.totals.count,
    captured: capturedAt >= 0 ? ss.totals.cells[capturedAt].count : 0, capturedAmount: [...capturedAmountOf.values()].reduce((n, c) => n + c, 0),
    failed: [...failedOf.values()].reduce((n, c) => n + c, 0),
    matched: a.matched, attention: a.mismatched, net: a.statusCompare.totals.payflow.amount - a.statusCompare.totals.recon.amount,
  };
  // Findings: a few plain sentences drawn from the figures above.
  const findings = (() => {
    const out: string[] = [];
    if (perfTotals.total === 0) return ['No transactions in this period.'];
    const label = (st: string) => statusLabel(st);
    const cr = ratio(perfTotals.captured, perfTotals.total);
    out.push(`${num(perfTotals.captured)} of ${num(perfTotals.total)} transactions were captured at PayFlow (${pctText(cr)}), worth AED ${money(perfTotals.capturedAmount)} of AED ${money(attemptedAmount)} attempted (${pctText(ratio(perfTotals.capturedAmount, attemptedAmount))} by value).`);
    if (perfTotals.failed > 0) {
      const reconFailed = a.statusCompare.groups.reduce((n, g) => n + (g.rows.find((r) => r.status === 'FAIL')?.recon.count ?? 0), 0);
      out.push(`${num(perfTotals.failed)} transactions failed at PayFlow (${pctText(ratio(perfTotals.failed, perfTotals.total))}); the Project Wise file has ${num(reconFailed)} as FAIL.`);
    }
    const checked = a.matched + a.mismatched + a.notCompared;
    out.push(checked > 0
      ? `Match rate is ${pctText(ratio(a.matched, checked))}: ${num(a.matched)} of ${num(checked)} records matched, ${num(a.mismatched)} need attention${a.notCompared > 0 ? `, ${num(a.notCompared)} could not be compared` : ''}.`
      : 'Nothing could be compared between PayFlow and Project Wise.');
    // Total amount on each side.
    const tv = a.statusCompare.totals.payflow.amount;
    const tr = a.statusCompare.totals.recon.amount;
    const gap = Math.round((tv - tr) * 100) / 100;
    out.push(gap === 0
      ? `Amount: PayFlow and Project Wise both total AED ${money(tv)}.`
      : `Amount: PayFlow AED ${money(tv)} against Project Wise AED ${money(tr)}, ${gap > 0 ? 'PayFlow' : 'Project Wise'} is higher by AED ${money(Math.abs(gap))}.`);
    // Status disagreements: the most common pair (PayFlow status, Project Wise status) that differ.
    if (a.byField.status > 0) {
      const { labels, cells } = a.statusMatrix;
      let top: { v: string; r: string; n: number } | null = null;
      labels.forEach((v, i) => labels.forEach((r, j) => {
        if (i !== j && v !== 'MISSING' && r !== 'MISSING' && (!top || cells[i][j] > top.n)) top = { v, r, n: cells[i][j] };
      }));
      const t = top as { v: string; r: string; n: number } | null;
      out.push(`${num(a.byField.status)} records have a different status at PayFlow and Project Wise${t && t.n > 0 ? `, most often ${label(t.v)} at PayFlow and ${label(t.r)} at Project Wise (${num(t.n)})` : ''}.`);
    }
    // Match rate by payment type (orders only).
    const byType = new Map<string, { m: number; all: number }>();
    a.statusPaymentCompare.forEach((sp) => sp.payments.forEach((p) => {
      if (p.type === 'NO ORDER') return;
      const all = p.result.matched + p.result.attention + p.result.notCompared;
      const t = byType.get(p.type) ?? { m: 0, all: 0 };
      t.m += p.result.matched; t.all += all;
      byType.set(p.type, t);
    }));
    const types = [...byType.entries()].filter(([, t]) => t.all > 0).sort((x, y) => y[1].all - x[1].all).slice(0, 4);
    if (types.length > 1) out.push(`Match rate by payment type: ${types.map(([k, t]) => `${k} ${pctText(ratio(t.m, t.all))} of ${num(t.all)}`).join(', ')}.`);
    // Compare terminals with real volume (at least 5% of all transactions); a handful of transactions says little.
    const volume = perfRows.filter((p) => p.total >= perfTotals.total * 0.05);
    const ranked = volume.length > 1 ? volume : perfRows.filter((p) => p.total > 0);
    if (ranked.length > 1) {
      const best = ranked[0];
      const worst = ranked[ranked.length - 1];
      const rateOf = (p: Perf) => `${pctText(ratio(p.captured, p.total))} of ${num(p.total)}`;
      out.push(`Capture rate is highest at ${best.name} (${rateOf(best)}) and lowest at ${worst.name} (${rateOf(worst)}).`);
    }
    const widest = [...perfRows].sort((x, y) => Math.abs(y.net) - Math.abs(x.net))[0];
    if (widest && Math.round(widest.net * 100) !== 0) {
      out.push(`Largest amount difference is at ${widest.name}: ${widest.net > 0 ? 'PayFlow' : 'Project Wise'} is higher by AED ${money(Math.abs(widest.net))}.`);
    }
    if (a.mismatched > 0) {
      // Why records need attention: which of the three checks differ (a record can fail more than one).
      const why = ([['amount differs', a.byField.amount], ['status differs', a.byField.status], ['points differ', a.byField.points]] as [string, number][])
        .filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} on ${num(n)}`);
      out.push(`Why ${num(a.mismatched)} need attention: ${why.join(', ')} (a record can fail more than one check).`);
    }
    return out;
  })();
  const findingsH = titleH + 5 + findings.length * 5.4;

  // Comparison: a terminal row followed by its statuses. PayFlow and Recon sit side by side for transactions,
  // amount and points, each with the difference; the match result is on the terminal row. Each side is
  // counted under its own status: PayFlow for the records that have an order with an amount, Recon for those that have
  // a recon amount, so the difference shows what one side lacks. The status rows add up to the terminal row and the terminal
  // rows to the Grand Total.
  const points = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const signedPoints = (d: number) => (Math.round(d * 100) === 0 ? '0' : `${d > 0 ? '+' : '-'}${points(Math.abs(d))}`);
  const signedMoney = (d: number, w: number) => (Math.round(d * 100) === 0 ? '0.00' : `${d > 0 ? '+' : '-'}${moneyFit(doc, Math.abs(d), w - 2, 8.5)}`);
  const signedCount = (d: number) => (d === 0 ? '0' : `${d > 0 ? '+' : '-'}${num(Math.abs(d))}`);
  const zeroGreen = (d: number, scale = 1): RGB => (Math.round(d * scale) === 0 ? GREEN : RED);

  const sc = a.statusCompare;
  // `perf` is the terminal's (or the total's) performance; a status row has `own`: its transactions and their share of the terminal's.
  type Cmp = { payflow: CompareCell; recon: CompareCell; result: { matched: number; attention: number; notCompared: number }; perf?: Perf; own?: { status: string; count: number; share: number | null } };
  type Item = { kind: 'head'; name: string; status?: string } & Cmp | { kind: 'row'; status: string; payType?: boolean; deep?: boolean } & Cmp;
  const flat: Item[] = [];
  /** The same statuses added up over every terminal, drawn as a table of their own. */
  const overall: Item[] = [];
  const perfOf = new Map(perfRows.map((p) => [p.name, p]));
  [...sc.groups].sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true, sensitivity: 'base' })).forEach((g) => {
    flat.push({ kind: 'head', name: g.name, payflow: g.payflow, recon: g.recon, result: g.result, perf: perfOf.get(g.name) });
    const all = perfOf.get(g.name)?.total ?? 0;
    g.rows.forEach((r) => {
      const count = r.result.matched + r.result.attention + r.result.notCompared;   // all the records with this PayFlow status, including "NO ORDER"
      flat.push({ kind: 'row', status: r.status, payflow: r.payflow, recon: r.recon, result: r.result, own: { status: r.status, count, share: ratio(count, all) } });
      r.payments.forEach((p) => flat.push({ kind: 'row', status: p.type, payType: true, deep: true, payflow: p.payflow, recon: p.recon, result: p.result }));
    });
  });
  // Each status (all terminals added up) as a heading, then its payment types.
  {
    const cell = (): CompareCell => ({ count: 0, amount: 0, points: 0 });
    const round = (c: CompareCell): CompareCell => ({ count: c.count, amount: Math.round(c.amount * 100) / 100, points: Math.round(c.points * 100) / 100 });
    a.statusPaymentCompare.forEach(({ status, payments }) => {
      const payflow = cell();
      const recon = cell();
      const result = { matched: 0, attention: 0, notCompared: 0 };
      payments.forEach((p) => {
        for (const k of ['count', 'amount', 'points'] as const) { payflow[k] += p.payflow[k]; recon[k] += p.recon[k]; }
        result.matched += p.result.matched; result.attention += p.result.attention; result.notCompared += p.result.notCompared;
      });
      overall.push({ kind: 'head', name: statusLabel(status), status, payflow: round(payflow), recon: round(recon), result });
      payments.forEach((p) => overall.push({ kind: 'row', status: p.type, payType: true, payflow: p.payflow, recon: p.recon, result: p.result }));
    });
  }
  const colorOfStatus = (name: string): RGB => {
    const at = ss.statuses.indexOf(name);
    if (at >= 0) return colors[at];
    return STATUS_COLORS[name] ?? EXTRA_COLORS[[...name].reduce((h, ch) => h + ch.charCodeAt(0), 0) % EXTRA_COLORS.length];
  };
  // A status whose records have no match result (not compared) shows a dash instead of zeros.
  type Result = { matched: number; attention: number; notCompared: number };
  const resultText = (r: Result, text: string) => (r.matched + r.attention + r.notCompared === 0 ? '-' : text);
  const rateOf = (r: Result) => (r.matched + r.attention + r.notCompared > 0 ? pct(r.matched, r.matched + r.attention + r.notCompared) : null);

  const cmpCols: { group: string; head: string; w: number; gap?: number; text: (c: Cmp, w: number) => string; color: (c: Cmp) => RGB }[] = [
    { group: 'PAYFLOW', head: 'TXNS', w: 10, text: (c) => num(c.payflow.count), color: () => BLUE },
    { group: 'PAYFLOW', head: 'AMOUNT', w: 25, text: (c, w) => moneyFit(doc, c.payflow.amount, w, 8), color: () => BLUE },
    { group: 'PAYFLOW', head: 'POINTS', w: 17, text: (c) => points(c.payflow.points), color: () => BLUE },
    { group: 'RECON', head: 'TXNS', w: 10, gap: 3, text: (c) => num(c.recon.count), color: () => VIOLET },
    { group: 'RECON', head: 'AMOUNT', w: 25, text: (c, w) => moneyFit(doc, c.recon.amount, w, 8), color: () => VIOLET },
    { group: 'RECON', head: 'POINTS', w: 17, text: (c) => points(c.recon.points), color: () => VIOLET },
    { group: 'DIFFERENCE', head: 'TXNS', w: 11, gap: 3, text: (c) => signedCount(c.payflow.count - c.recon.count), color: (c) => zeroGreen(c.payflow.count - c.recon.count) },
    { group: 'DIFFERENCE', head: 'AMOUNT', w: 25, text: (c, w) => signedMoney(c.payflow.amount - c.recon.amount, w), color: (c) => zeroGreen(c.payflow.amount - c.recon.amount, 100) },
    { group: 'DIFFERENCE', head: 'POINTS', w: 17, text: (c) => signedPoints(c.payflow.points - c.recon.points), color: (c) => zeroGreen(c.payflow.points - c.recon.points, 100) },
    { group: 'MATCH RESULT', head: 'MATCHED', w: 12, gap: 3, text: (c) => resultText(c.result, num(c.result.matched)), color: (c) => (c.result.matched > 0 ? GREEN : FAINT) },
    { group: 'MATCH RESULT', head: 'ATTENTION', w: 17, text: (c) => resultText(c.result, num(c.result.attention)), color: (c) => (c.result.attention > 0 ? RED : FAINT) },
    { group: 'MATCH RESULT', head: 'UNCOMPARED', w: 19, text: (c) => resultText(c.result, num(c.result.notCompared)), color: (c) => (c.result.notCompared > 0 ? AMBER : FAINT) },
    { group: 'MATCH RESULT', head: 'RATE', w: 10, text: (c) => { const r = rateOf(c.result); return r === null ? '-' : `${r.toFixed(1)}%`; }, color: (c) => { const r = rateOf(c.result); return r === null ? FAINT : rateColor(r); } },
  ];
  const cmpWidth = cmpCols.reduce((x, c) => x + c.w + (c.gap ?? 0), 0);
  const cmpLeft = M + tw - 3 - cmpWidth;
  /** Right edge of column i. */
  const cmpR = (i: number) => M + tw - 3 - cmpCols.slice(i + 1).reduce((x, c) => x + c.w + (c.gap ?? 0), 0) - 1;
  const cmpTotals: Cmp = { payflow: sc.totals.payflow, recon: sc.totals.recon, result: sc.totals.result, perf: perfTotals };
  // Lighter shade of a table colour so it reads on the navy Grand Total band.
  const brighten = (c: RGB): RGB => mix(c, WHITE, 0.55);

  const GROUP_TONE: Record<string, { fill: RGB; ink: RGB }> = {
    PAYFLOW: { fill: TINT_BLUE, ink: BLUE },
    RECON: { fill: TINT_VIOLET, ink: VIOLET },
    DIFFERENCE: { fill: mix(AMBER, WHITE, 0.82), ink: INK },
    'MATCH RESULT': { fill: mix(GREEN, WHITE, 0.85), ink: INK },
  };

  const terminalNote = `PayFlow: by order status  |  Recon: by recon file status  |  square = payment type  |  DIFFERENCE = PayFlow - Recon  |  PayFlow amount: Old Amount for Points payments, else Amount  |  Points: points payments only`;

  const tableHead = (y: number, h: number, title: string, continued: boolean, note: string, colHead: string): number => {
    card(doc, M, y, tw, h);
    doc.setFillColor(...NAVY);
    doc.roundedRect(M, y, tw, titleH, 1.8, 1.8, 'F');
    doc.rect(M, y + titleH - 2, tw, 2, 'F');
    label(doc, `${title}${continued ? ' (CONTINUED)' : ''}`, M + 4, y + 6, 8, WHITE, { bold: true, charSpace: 0.3 });
    if (!continued) label(doc, note, M + tw - 4, y + 6, 6.5, FAINT, { align: 'right' });
    const hy = y + titleH;
    label(doc, colHead, nameX + 4, hy + 9.4, 6.5, MUTED, { bold: true, charSpace: 0.2 });
    // Column groups (PayFlow, Recon, Difference, Match result), each on its own coloured band, as in the web table.
    [...new Set(cmpCols.map((c) => c.group))].forEach((g) => {
      const at = cmpCols.map((c, i) => (c.group === g ? i : -1)).filter((i) => i >= 0);
      const x0 = cmpR(at[0]) + 1 - cmpCols[at[0]].w;
      const x1 = cmpR(at[at.length - 1]) + 1;
      const tone = GROUP_TONE[g] ?? { fill: TINT_BLUE, ink: NAVY };
      doc.setFillColor(...tone.fill);
      doc.roundedRect(x0 + 0.5, hy + 0.8, x1 - x0 - 1, 5.2, 0.8, 0.8, 'F');
      label(doc, g === 'RECON' ? 'PROJECT WISE (RECON)' : g, (x0 + x1) / 2, hy + 4.4, 6.5, tone.ink, { bold: true, align: 'center', charSpace: 0.3 });
    });
    cmpCols.forEach((c, i) => label(doc, c.head, cmpR(i), hy + 9.4, 6, MUTED, { bold: true, align: 'right' }));
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(M + 3, hy + headH, M + tw - 3, hy + headH);
    return hy + headH;
  };

  const drawRow = (items: Item[], i: number, y: number, rh: number): void => {
    const it = items[i];
    const gy = y + rh / 2 + 1.2;
    if (it.kind === 'head') {
      doc.setFillColor(...TINT_BLUE);
      doc.rect(M + 1, y, tw - 2, rh, 'F');
      const dot = it.status !== undefined;   // a status heading carries its colour dot
      if (dot) {
        doc.setFillColor(...colorOfStatus(it.status as string));
        doc.circle(nameX + 5, gy - 1, 1.2, 'F');
      }
      labelFit(doc, it.name, nameX + (dot ? 8.5 : 2), gy, cmpLeft - nameX - (dot ? 12 : 6), 9, 6, NAVY, true, 'left');
    } else {
      if (it.payType) {   // payment type rows: a grey square instead of a status dot
        doc.setFillColor(...MUTED);
        doc.rect(nameX + (it.deep ? 12 : 6), gy - 2.1, 2, 2, 'F');
      } else {
        doc.setFillColor(...colorOfStatus(it.status));
        doc.circle(nameX + 7, gy - 1, 1.1, 'F');
      }
      // Recon records whose Txn ID has no PayFlow order sit under a payment type of their own.
      const recOnly = it.payType && it.status === 'NO ORDER';
      labelFit(doc, recOnly ? 'No PayFlow order (Recon only)' : statusLabel(it.status), nameX + (it.deep ? 15.5 : 9.5), gy, cmpLeft - nameX - (it.deep ? 18 : 12), it.deep ? 7 : 7.5, 5.5, recOnly ? MUTED : INK, !recOnly, 'left');
    }
    cmpCols.forEach((c, k) => {
      const text = c.text(it, c.w - 1.5);
      if (text) labelFit(doc, text, cmpR(k), gy, c.w - 1.2, it.kind === 'head' ? 8 : 7.5, 6, c.color(it), it.kind === 'head');
    });
  };

  const drawTotal = (y: number, name: string, sub: string): void => {
    doc.setFillColor(...NAVY);
    doc.roundedRect(M, y, tw, totalH, 1.8, 1.8, 'F');
    doc.rect(M, y, tw, 3, 'F');
    const by = y + totalH / 2 + 1.4;
    label(doc, name, nameX, by - 1.2, 9.5, WHITE, { bold: true });
    label(doc, sub, nameX, by + 2.2, 6, FAINT, { bold: true });
    cmpCols.forEach((c, k) => {
      const text = c.text(cmpTotals, c.w - 1.5);
      const base = c.color(cmpTotals);
      if (text) labelFit(doc, text, cmpR(k), by, c.w - 1.2, 8.5, 6, base === FAINT || base === NAVY ? WHITE : brighten(base), true);
    });
  };

  const drawTable = (items: Item[], title: string, note: string, colHead: string, totalName: string, totalSub: string, startY: number): number => {
    let y = startY;
    let idx = 0;
    let first = true;
    const n = items.length;
    for (;;) {
      const atPageTop = y <= M + 3;
      const rowsTop = y + titleH + headH;
      const room = bottom - rowsTop - 1;
      const remaining = n - idx;
      const fitsAll = remaining <= Math.floor((room - totalH) / compactRow);

      if (first && !fitsAll && !atPageTop && Math.floor(room / pageRow) < 4) {   // too little room to start the table here: fresh page
        doc.addPage(PAGE_FORMAT, 'landscape');
        y = M + 2;
        continue;
      }
      if (fitsAll) {
        const rh = Math.min(maxRow, (room - totalH) / Math.max(1, remaining));
        const h = titleH + headH + remaining * rh + totalH + 2;
        tableHead(y, h, title, !first, note, colHead);
        if (n === 0) label(doc, 'No transactions in this period.', M + tw / 2, rowsTop + 8, 9, FAINT, { align: 'center' });
        for (let k = 0; k < remaining; k++) drawRow(items, idx + k, rowsTop + k * rh, rh);
        const ty = rowsTop + remaining * rh + 1;
        drawTotal(ty, totalName, totalSub);
        return ty + totalH;
      }
      // Leave a few rows for the total's page rather than a total on its own.
      const noTotal = Math.floor(room / pageRow);
      let take = remaining > noTotal ? noTotal : Math.max(0, remaining - 3);
      if (take === 0) take = Math.min(remaining, noTotal);
      // Do not leave a terminal heading alone at the bottom of a page, and keep a terminal's rows together
      // (a block always fits a page) by starting the next page at its heading.
      if (take > 1 && items[idx + take - 1].kind !== 'row') take--;
      if (idx + take < n && items[idx + take].kind === 'row') {
        let j = idx + take - 1;
        while (j > idx && items[j].kind === 'row') j--;
        if (j > idx) take = j - idx;
      }
      tableHead(y, titleH + headH + take * pageRow + 3, title, !first, note, colHead);
      for (let k = 0; k < take; k++) drawRow(items, idx + k, rowsTop + k * pageRow, pageRow);
      idx += take;
      first = false;
      doc.addPage(PAGE_FORMAT, 'landscape');
      y = M + 2;
    }
  };

  // Findings card, then the table.
  card(doc, M, top, tw, findingsH);
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, top, tw, titleH, 1.8, 1.8, 'F');
  doc.rect(M, top + titleH - 2, tw, 2, 'F');
  label(doc, 'KEY FINDINGS', M + 4, top + 6, 8, WHITE, { bold: true, charSpace: 0.3 });
  findings.forEach((line, k) => {
    const ly = top + titleH + 6 + k * 5.4;
    doc.setFillColor(...BLUE);
    doc.rect(M + 5, ly - 3, 1.1, 4.2, 'F');
    labelFit(doc, line, M + 9, ly, tw - 16, 8.5, 6, INK, false, 'left');
  });
  const overallEnd = overall.length > 0 ? drawTable(overall, 'OVERALL BY STATUS + PAYMENT TYPE  -  ALL TERMINALS', 'Each status (dot) split by payment type (square)  |  Points: points payments only', 'STATUS / PAYMENT TYPE', 'Total', 'all terminals', top + findingsH + 4) : top + findingsH - 4;
  drawTable(flat, 'TERMINAL BREAKDOWN', terminalNote, 'TERMINAL', 'Grand Total', `${num(ss.terminals.length)} terminal${ss.terminals.length === 1 ? '' : 's'}`, overallEnd + 4);
}

// ── page 2: position ─────────────────────────────────────────
function periodText(meta: ReportMeta): string {
  return meta.fromDate === meta.toDate || !meta.toDate ? meta.fromDate : `${meta.fromDate}  to  ${meta.toDate}`;
}

function headline(m: ReportMeta, a: ReconReportModel): { big: string; small: string } {
  const sh = shares(a);
  if (a.total === 0) return { big: 'No transactions in this period', small: 'Change the filters or the date range and download again.' };
  if (sh.compared === 0) return { big: 'Nothing could be compared', small: `${num(a.total)} transactions have no PayFlow order and recon record pair to check.` };
  if (a.mismatched === 0) return { big: 'Every compared transaction agrees', small: `${num(a.matched)} matched. ${a.notCompared > 0 ? `${num(a.notCompared)} could not be compared.` : 'Nothing needs attention.'}` };
  return {
    big: `${sh.matched} of compared transactions agree`,
    small: `${num(a.mismatched)} (${sh.attention}) need attention - most urgent first on the pages that follow.`,
  };
}

function insights(a: ReconReportModel): string[] {
  const out: string[] = [];
  const worst = a.terminals.find((t) => t.mismatched > 0);
  if (worst) {
    const sh = shares(worst);
    out.push(`${worst.name} has the most exceptions: ${num(worst.mismatched)} of ${num(worst.records)} records (${sh.attention} of those compared).`);
  }
  const top = a.exceptions[0];
  if (top && top.variance > 0) {
    out.push(`Largest single difference: ${money(top.variance)} on ${top.terminal} (transaction ${dash(top.row.payflow_txn_id !== '-' ? top.row.payflow_txn_id : top.row.recon_txn_id)}).`);
  }
  if (a.kinds[0]) {
    out.push(`Most common issue: ${a.kinds[0].label} differs on ${num(a.kinds[0].n)} record${a.kinds[0].n === 1 ? '' : 's'}.`);
  }
  if (a.timeline) {
    const peak = a.timeline.buckets.reduce((p, b) => (b.mismatched > p.mismatched ? b : p), a.timeline.buckets[0]);
    if (peak.mismatched > 0) {
      out.push(`Exceptions peaked ${a.timeline.hourly ? `at ${peak.label}:00` : `around ${peak.label}`} with ${num(peak.mismatched)}.`);
    }
  }
  const { value } = a;
  if (value.comparable > 0 && (value.payflowHigher.n > 0 || value.reconHigher.n > 0)) {
    const net = value.payflow - value.recon;
    out.push(`Net value gap is ${money(Math.abs(net))} (${net === 0 ? 'balanced' : net > 0 ? 'PayFlow higher' : 'Recon higher'}) across ${num(value.comparable)} amount-checked records.`);
  }
  return out;
}

function drawPosition(doc: jsPDF, a: ReconReportModel, meta: ReportMeta, pages: PageMap): void {
  const y0 = pageHeader(doc, meta, meta.title, '');
  label(doc, 'PERIOD', LW - M, 11.5, 6.5, FAINT, { bold: true, align: 'right', charSpace: 0.3 });
  label(doc, periodText(meta), LW - M, 16.5, 10, NAVY, { bold: true, align: 'right' });
  label(doc, `Generated ${meta.generatedAt}`, LW - M, 21, 7.5, MUTED, { align: 'right' });
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.line(M, y0, LW - M, y0);

  const gap = 6;
  const topY = y0 + 5;
  const rowH = 70;
  const heroW = 168;
  const sideW = LCW - heroW - gap;
  const sideX = M + heroW + gap;

  // Hero: ring + headline + the four counts
  card(doc, M, topY, heroW, rowH);
  const sh = shares(a);
  const cx = M + 34;
  const cy = topY + 31;
  const rOut = 25;
  const rIn = 17;
  const start = -Math.PI / 2;
  ringSlice(doc, cx, cy, rOut, rIn, start, start + 2 * Math.PI, LINE);
  const slices: [number, RGB][] = [[a.matched, GREEN], [a.mismatched, RED], [a.notCompared, FAINT]];
  let angle = start;
  for (const [n, color] of slices) {
    if (n <= 0 || a.total === 0) continue;
    const sweep = (n / a.total) * 2 * Math.PI;
    ringSlice(doc, cx, cy, rOut, rIn, angle, angle + sweep, color);
    angle += sweep;
  }
  label(doc, sh.matched, cx, cy + 2, 19, sh.compared > 0 ? rateColor(pct(a.matched, sh.compared)) : FAINT, { bold: true, align: 'center' });
  label(doc, 'MATCH RATE', cx, cy + 8, 6.5, MUTED, { bold: true, align: 'center', charSpace: 0.3 });

  const rx = M + 68;
  const rw = heroW - 68 - 6;
  const head = headline(meta, a);
  const afterBig = paragraph(doc, head.big, rx, topY + 13, rw, 14, NAVY, { bold: true, lead: 6.2 });
  paragraph(doc, head.small, rx, afterBig + 2.5, rw, 8.5, MUTED, { lead: 4.2 });

  const kpis: { name: string; n: number; sub: string; color: RGB }[] = [
    { name: 'Total transactions', n: a.total, sub: '', color: BLUE },
    { name: 'Matched', n: a.matched, sub: sh.compared > 0 ? sh.matched : '', color: GREEN },
    { name: 'Needs attention', n: a.mismatched, sub: sh.compared > 0 ? sh.attention : '', color: a.mismatched > 0 ? RED : GREEN },
    { name: 'Not compared', n: a.notCompared, sub: 'no pair to check', color: FAINT },
  ];
  kpis.forEach((k, i) => {
    const ky = topY + 33 + i * 6.8;
    doc.setFillColor(...k.color);
    doc.circle(rx + 1.6, ky - 1.2, 1.6, 'F');
    label(doc, k.name, rx + 6, ky, 9, INK, { bold: true });
    label(doc, num(k.n), rx + rw - 30, ky, 11, k.color === FAINT ? MUTED : k.color, { bold: true, align: 'right' });
    if (k.sub) label(doc, k.sub, rx + rw, ky, 7.5, MUTED, { align: 'right' });
  });

  // Proportion rail
  const ry = topY + rowH - 8;
  doc.setFillColor(...LINE);
  doc.roundedRect(M + 6, ry, heroW - 12, 3.2, 1.2, 1.2, 'F');
  let rxp = M + 6;
  for (const [n, color] of slices) {
    if (n <= 0 || a.total === 0) continue;
    const w = (n / a.total) * (heroW - 12);
    doc.setFillColor(...color);
    doc.rect(rxp, ry, w, 3.2, 'F');
    rxp += w;
  }

  // Value position
  const v = a.value;
  card(doc, sideX, topY, sideW, rowH);
  cardTitle(doc, sideX, topY, sideW, 'Value position', v.comparable > 0 ? `${num(v.comparable)} records` : '');
  const net = v.payflow - v.recon;
  const figures: { title: string; value: string; color: RGB }[] = [
    { title: 'PayFlow total', value: money(v.payflow), color: BLUE },
    { title: 'Recon total', value: money(v.recon), color: VIOLET },
    { title: 'Net variance (PayFlow - Recon)', value: `${net > 0 ? '+' : net < 0 ? '-' : ''}${money(Math.abs(net))}`, color: net === 0 ? GREEN : RED },
  ];
  figures.forEach((f, i) => {
    const fy = topY + 17 + i * 7.5;
    label(doc, f.title, sideX + 6, fy, 8, MUTED, { bold: true });
    label(doc, f.value, sideX + sideW - 6, fy, 11, f.color, { bold: true, align: 'right' });
  });
  // Diverging bar: which side is higher, and by how much
  const bx = sideX + 6;
  const bw = sideW - 12;
  const mid = bx + bw / 2;
  const by = topY + 42;
  doc.setFillColor(...SOFT);
  doc.rect(bx, by, bw, 4, 'F');
  const maxSide = Math.max(v.payflowHigher.sum, v.reconHigher.sum);
  if (maxSide > 0) {
    const lw = (v.payflowHigher.sum / maxSide) * (bw / 2);
    const rw2 = (v.reconHigher.sum / maxSide) * (bw / 2);
    doc.setFillColor(...BLUE);
    doc.rect(mid - lw, by, lw, 4, 'F');
    doc.setFillColor(...VIOLET);
    doc.rect(mid, by, rw2, 4, 'F');
  }
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.3);
  doc.line(mid, by - 1.5, mid, by + 5.5);
  if (v.comparable === 0) {
    label(doc, 'No record had an amount on both sides.', mid, by + 12, 8, FAINT, { align: 'center' });
  } else if (maxSide === 0) {
    label(doc, 'Every amount agrees to the cent.', mid, by + 12, 8, GREEN, { bold: true, align: 'center' });
  } else {
    label(doc, `PayFlow higher: ${money(v.payflowHigher.sum)}  (${num(v.payflowHigher.n)} records)`, bx, by + 11, 7.5, BLUE, { bold: true });
    label(doc, `Recon higher: ${money(v.reconHigher.sum)}  (${num(v.reconHigher.n)} records)`, bx + bw, by + 16.5, 7.5, VIOLET, { bold: true, align: 'right' });
  }

  // Read this first
  const y2 = topY + rowH + gap;
  const notes = insights(a);
  const ih = 12 + Math.max(1, notes.length) * 8.8;
  card(doc, M, y2, heroW, ih);
  cardTitle(doc, M, y2, heroW, 'Read this first');
  if (notes.length === 0) label(doc, 'Nothing stands out: no exceptions in this period.', M + 6, y2 + 16, 8.5, MUTED);
  notes.forEach((n, i) => {
    const ny = y2 + 16 + i * 8.8;
    doc.setFillColor(...BLUE);
    doc.rect(M + 6, ny - 2.6, 1.2, 6.2, 'F');
    paragraph(doc, n, M + 10, ny, heroW - 20, 8.5, INK, { lead: 4 });
  });
  const unlistedNotes: string[] = [];
  if (a.unlisted > 0) unlistedNotes.push(`${num(a.unlisted)} lower-priority exceptions`);
  if (a.othersUnlisted > 0) unlistedNotes.push(`${num(a.othersUnlisted)} older matched / not-compared records`);
  if (unlistedNotes.length > 0) {
    paragraph(doc, `${unlistedNotes.join(' and ')} are counted above but not listed. Use the CSV export for the full list.`,
      M, Math.min(y2 + ih + 6, L_BOTTOM - 8), heroW, 7.5, AMBER, { bold: true, lead: 3.6 });
  }

  // In this report
  const rows: [string, string, string][] = [
    ['Terminal & status summary', 'Count and amount by terminal and PayFlow status', 'p. 1'],
    ['Where it breaks', 'Exception types, trend, status matrix', `p. ${pages.where}`],
    ['Terminal scorecard', 'Volume, match rate, value at stake', `p. ${pages.scorecard}`],
  ];
  if (pages.register) rows.push(['Exception register', `${num(a.exceptions.length)}${a.unlisted > 0 ? ` of ${num(a.mismatched)}` : ''} exceptions, largest difference first`, `p. ${pages.register}`]);
  if (pages.others) rows.push(['Matched & not-compared records', `${num(a.others.length)}${a.othersUnlisted > 0 ? ` of ${num(a.matched + a.notCompared)}` : ''} records, newest first`, `p. ${pages.others}`]);
  rows.push(['How to read this report', 'Definitions, ranking, filters applied', `p. ${pages.method}`]);
  const ch = 12 + rows.length * 10;
  card(doc, sideX, y2, sideW, ch);
  cardTitle(doc, sideX, y2, sideW, 'In this report');
  rows.forEach(([name, desc, pg], i) => {
    const ty = y2 + 16 + i * 10;
    label(doc, name, sideX + 6, ty, 8.5, NAVY, { bold: true });
    label(doc, pg, sideX + sideW - 6, ty, 8.5, BLUE, { bold: true, align: 'right' });
    label(doc, fitText(doc, desc, sideW - 12, 7), sideX + 6, ty + 4, 7, MUTED);
  });
}

interface PageMap { where: number; scorecard: number; register: number; others: number; method: number; }

// ── page 3: where it breaks ──────────────────────────────────
function drawKinds(doc: jsPDF, a: ReconReportModel, x: number, y: number, w: number, h: number): void {
  card(doc, x, y, w, h);
  cardTitle(doc, x, y, w, 'What differs', a.mismatched > 0 ? `${num(a.mismatched)} records need attention` : '');
  if (a.mismatched === 0) {
    label(doc, 'Nothing differs between PayFlow and the recon file.', x + 6, y + 22, 9, GREEN, { bold: true });
    return;
  }
  const rows = a.kinds.slice(0, 5);
  const max = Math.max(...rows.map((k) => k.n), 1);
  const nameW = 38;
  const barX = x + 6 + nameW;
  const barW = w - 12 - nameW - 36;
  rows.forEach((k, i) => {
    const ry = y + 17 + i * 6.8;
    label(doc, fitText(doc, k.label, nameW - 2, 8.5, true), x + 6, ry + 1.2, 8.5, INK, { bold: true });
    doc.setFillColor(...SOFT);
    doc.rect(barX, ry - 2, barW, 3.8, 'F');
    doc.setFillColor(...RED);
    doc.rect(barX, ry - 2, Math.max(0.8, (k.n / max) * barW), 3.8, 'F');
    label(doc, num(k.n), x + w - 6, ry + 1.2, 8.5, INK, { bold: true, align: 'right' });
    label(doc, `${((k.n / a.mismatched) * 100).toFixed(1)}%`, x + w - 6 - 17, ry + 1.2, 7.5, MUTED, { align: 'right' });
  });
  // How many records are affected per field (a record can differ in several)
  const sy = y + h - 15;
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.2);
  doc.line(x + 6, sy - 4, x + w - 6, sy - 4);
  const fields: [string, number][] = [['Amount differs', a.byField.amount], ['Points differ', a.byField.points], ['Status differs', a.byField.status]];
  const cw = (w - 12) / 3;
  fields.forEach(([name, n], i) => {
    const fx = x + 6 + i * cw;
    doc.setFillColor(...(n > 0 ? TINT_RED : BG_GREEN));
    doc.roundedRect(fx, sy, cw - 3, 8, 1.5, 1.5, 'F');
    label(doc, name, fx + 3, sy + 5.3, 8, INK, { bold: true });
    label(doc, num(n), fx + cw - 6, sy + 5.3, 8.5, n > 0 ? RED : GREEN, { bold: true, align: 'right' });
  });
}

function drawTrend(doc: jsPDF, a: ReconReportModel, x: number, y: number, w: number, h: number): void {
  const t = a.timeline;
  card(doc, x, y, w, h);
  cardTitle(doc, x, y, w, t ? t.title : 'Activity over time', 'bars: transactions   line: exception rate');
  if (!t) {
    label(doc, 'No date information available for these records.', x + 6, y + h / 2, 9, FAINT);
    return;
  }
  const { buckets } = t;
  const left = x + 16;
  const right = x + w - 16;
  const gridW = right - left;
  const top = y + 16;
  const bottom = y + h - 20;
  const chartH = bottom - top;
  const peak = Math.max(...buckets.map((b) => b.matched + b.mismatched + b.none), 1);
  const topVal = niceMax(peak);
  const maxRate = Math.max(...buckets.map((b) => (b.matched + b.mismatched > 0 ? (b.mismatched / (b.matched + b.mismatched)) * 100 : 0)), 0);
  const rateTop = ([1, 2, 5, 10, 20, 50, 100].find((v) => v >= maxRate * 1.15) ?? 100);   // rate axis fits the data, so the line is readable

  for (const f of [0, 0.5, 1]) {
    const gy = bottom - f * chartH;
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.15);
    doc.line(left, gy, right, gy);
    label(doc, num(Math.round(topVal * f)), left - 1.8, gy + 1, 6.5, FAINT, { align: 'right' });
    label(doc, `${+(f * rateTop).toFixed(1)}%`, right + 1.8, gy + 1, 6.5, AMBER, { align: 'left' });
  }
  const slot = gridW / buckets.length;
  const bw = Math.max(0.4, slot * 0.7);
  buckets.forEach((b, i) => {
    const bx = left + i * slot + (slot - bw) / 2;
    let by = bottom;
    for (const [n, color] of [[b.matched, GREEN], [b.mismatched, RED], [b.none, FAINT]] as [number, RGB][]) {
      if (n <= 0) continue;
      const bh = (n / topVal) * chartH;
      doc.setFillColor(...color);
      doc.rect(bx, by - bh, bw, bh, 'F');
      by -= bh;
    }
  });
  // Exception-rate line (share of compared records that differ), broken where nothing was compared
  doc.setDrawColor(...AMBER);
  doc.setFillColor(...AMBER);
  doc.setLineWidth(0.45);
  let prev: [number, number] | null = null;
  buckets.forEach((b, i) => {
    const compared = b.matched + b.mismatched;
    if (compared === 0) { prev = null; return; }
    const px = left + i * slot + slot / 2;
    const py = bottom - ((b.mismatched / compared) * 100 / rateTop) * chartH;
    if (prev) doc.line(prev[0], prev[1], px, py);
    prev = [px, py];
  });
  if (buckets.length <= 60) {
    buckets.forEach((b, i) => {
      const compared = b.matched + b.mismatched;
      if (compared > 0) doc.circle(left + i * slot + slot / 2, bottom - ((b.mismatched / compared) * 100 / rateTop) * chartH, 0.6, 'F');
    });
  }
  const step = Math.max(1, Math.ceil(buckets.length / 12));
  buckets.forEach((b, i) => {
    if (i % step === 0) label(doc, b.label, left + i * slot + slot / 2, bottom + 4.5, 6.5, MUTED, { align: 'center' });
  });
  legend(doc, x + 6, y + h - 5, [
    { name: 'Matched', color: GREEN },
    { name: 'Needs attention', color: RED },
    { name: 'Not compared', color: FAINT },
    { name: 'Exception rate', color: AMBER, line: true },
  ]);
}

function drawMatrix(doc: jsPDF, a: ReconReportModel, x: number, y: number, w: number, h: number): void {
  card(doc, x, y, w, h);
  cardTitle(doc, x, y, w, 'Status pairs', 'PayFlow status (down) against Recon status (across)');
  const { labels, cells } = a.statusMatrix;
  if (labels.length === 0) {
    label(doc, 'No status data.', x + 6, y + 24, 9, FAINT);
    return;
  }
  const n = labels.length;
  const labelW = 28;
  const gx = x + 6 + labelW;
  const cwid = (w - 12 - labelW) / n;
  const top = y + 24;
  const rowH = Math.min(12, (h - 24 - 12) / n);
  const max = Math.max(...cells.flat(), 1);

  labels.forEach((l, j) => {
    label(doc, fitText(doc, l, cwid - 1, 6, true), gx + j * cwid + cwid / 2, top - 2.5, 6, MUTED, { bold: true, align: 'center' });
  });
  labels.forEach((l, i) => {
    const ry = top + i * rowH;
    label(doc, fitText(doc, l, labelW - 2, 6.5, true), x + 6 + labelW - 2, ry + rowH / 2 + 1, 6.5, MUTED, { bold: true, align: 'right' });
    labels.forEach((_, j) => {
      const c = cells[i][j];
      const diag = i === j;
      const t = c > 0 ? 0.18 + 0.82 * Math.sqrt(c / max) : 0;
      doc.setFillColor(...(c > 0 ? mix(WHITE, diag ? GREEN : RED, t) : SOFT));
      doc.rect(gx + j * cwid + 0.4, ry + 0.4, cwid - 0.8, rowH - 0.8, 'F');
      if (c > 0) label(doc, num(c), gx + j * cwid + cwid / 2, ry + rowH / 2 + 1, 7, t > 0.55 ? WHITE : INK, { bold: true, align: 'center' });
    });
  });
  legend(doc, x + 6, y + h - 4.5, [
    { name: 'Same status on both sides', color: GREEN },
    { name: 'Different status', color: RED },
  ]);
}

function drawWhere(doc: jsPDF, a: ReconReportModel, meta: ReportMeta): void {
  const y0 = pageHeader(doc, meta, 'Where it breaks', `Exceptions by type, over time and by status - ${periodText(meta)}`, false);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.line(M, y0, LW - M, y0);
  const gap = 5;
  const y = y0 + 5;
  const totalH = L_BOTTOM - y;
  const leftW = 140;
  const rightW = LCW - leftW - gap;
  const kindsH = 60;
  drawKinds(doc, a, M, y, leftW, kindsH);
  drawTrend(doc, a, M, y + kindsH + gap, leftW, totalH - kindsH - gap);
  drawMatrix(doc, a, M + leftW + gap, y, rightW, totalH);
}

// ── terminal scorecard (paged) ───────────────────────────────
const SC_ROW_H = 7.4;
const SC_X = { records: M + 135, exceptions: M + 168, notCompared: M + 203, variance: M + 238 };

function scorecardStrip(doc: jsPDF, y: number): number {
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, y, LCW, 7, 1.2, 1.2, 'F');
  const h = (s: string, x: number, align: Align = 'left') => label(doc, s, x, y + 4.6, 6, WHITE, { bold: true, align, charSpace: 0.15 });
  h('TERMINAL', M + 3);
  h('RECORDS', SC_X.records, 'right');
  h('EXCEPTIONS', SC_X.exceptions, 'right');
  h('NOT COMPARED', SC_X.notCompared, 'right');
  h('VALUE DIFFERENCE', SC_X.variance, 'right');
  h('MATCH RATE', LW - M - 3, 'right');
  return y + 7 + 1;
}

function scorecardRow(doc: jsPDF, t: TerminalStat, y: number, zebra: boolean): void {
  if (zebra) { doc.setFillColor(...SOFT); doc.rect(M, y - 1, LCW, SC_ROW_H, 'F'); }
  const sh = shares(t);
  const compared = t.matched + t.mismatched;
  label(doc, fitText(doc, t.name, 100, 8.5, true), M + 3, y + 3.6, 8.5, INK, { bold: true });
  // stacked split bar under the name
  const bw = 90;
  let bx = M + 3;
  for (const [n, color] of [[t.matched, GREEN], [t.mismatched, RED], [t.notCompared, FAINT]] as [number, RGB][]) {
    const sw = t.records > 0 ? (n / t.records) * bw : 0;
    if (sw <= 0) continue;
    doc.setFillColor(...color);
    doc.rect(bx, y + 4.5, sw, 1.4, 'F');
    bx += sw;
  }
  label(doc, num(t.records), SC_X.records, y + 3.6, 8.5, INK, { align: 'right' });
  label(doc, num(t.mismatched), SC_X.exceptions, y + 3.6, 8.5, t.mismatched > 0 ? RED : MUTED, { bold: t.mismatched > 0, align: 'right' });
  label(doc, num(t.notCompared), SC_X.notCompared, y + 3.6, 8.5, MUTED, { align: 'right' });
  label(doc, t.variance > 0 ? money(t.variance) : '-', SC_X.variance, y + 3.6, 8.5, t.variance > 0 ? INK : MUTED, { align: 'right' });
  label(doc, sh.matched, LW - M - 3, y + 3.6, 9, compared > 0 ? rateColor(pct(t.matched, compared)) : FAINT, { bold: true, align: 'right' });
}

const SC_LEGEND: { name: string; color: RGB }[] = [
  { name: 'Matched', color: GREEN }, { name: 'Needs attention', color: RED }, { name: 'Not compared', color: FAINT },
];

async function drawScorecard(doc: jsPDF, a: ReconReportModel, meta: ReportMeta): Promise<void> {
  doc.addPage(PAGE_FORMAT, 'landscape');
  let y = pageHeader(doc, meta, 'Terminal scorecard', `${num(a.terminals.length)} terminal${a.terminals.length === 1 ? '' : 's'}, most exceptions first - ${periodText(meta)}`, false);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.line(M, y, LW - M, y);
  y = scorecardStrip(doc, y + 5);
  legend(doc, M, L_BOTTOM + 2, SC_LEGEND, 7);

  let i = 0;
  let zebra = false;
  for (const t of a.terminals) {
    if (y + SC_ROW_H > L_BOTTOM - 6) {
      doc.addPage(PAGE_FORMAT, 'landscape');
      label(doc, 'Terminal scorecard (continued)', M, M + 3.5, 8, MUTED, { bold: true });
      y = scorecardStrip(doc, M + 7);
      legend(doc, M, L_BOTTOM + 2, SC_LEGEND, 7);
      zebra = false;
    }
    scorecardRow(doc, t, y, zebra);
    zebra = !zebra;
    y += SC_ROW_H;
    if (++i % 300 === 0) await tick();
  }

  // Totals
  if (y + SC_ROW_H + 2 > L_BOTTOM - 6) { doc.addPage(PAGE_FORMAT, 'landscape'); y = M + 4; }
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(0.4);
  doc.line(M, y + 0.5, LW - M, y + 0.5);
  const sh = shares(a);
  const totalVariance = a.terminals.reduce((s, t) => s + t.variance, 0);
  label(doc, 'All terminals', M + 3, y + 5.6, 8.5, NAVY, { bold: true });
  label(doc, num(a.total), SC_X.records, y + 5.6, 8.5, NAVY, { bold: true, align: 'right' });
  label(doc, num(a.mismatched), SC_X.exceptions, y + 5.6, 8.5, a.mismatched > 0 ? RED : NAVY, { bold: true, align: 'right' });
  label(doc, num(a.notCompared), SC_X.notCompared, y + 5.6, 8.5, NAVY, { bold: true, align: 'right' });
  label(doc, totalVariance > 0 ? money(totalVariance) : '-', SC_X.variance, y + 5.6, 8.5, NAVY, { bold: true, align: 'right' });
  label(doc, sh.matched, LW - M - 3, y + 5.6, 9, NAVY, { bold: true, align: 'right' });
}

// ── exception register (landscape) ───────────────────────────
// Ranked list of exceptions as "twin rows": the PayFlow row over the recon-file row, every field.
const COLS = [
  { key: 'txn', label: 'TXN ID' },
  { key: 'mrt', label: 'MRT REF ID' },
  { key: 'tid', label: 'TERMINAL ID' },
  { key: 'tname', label: 'TERMINAL NAME' },
  { key: 'acq', label: 'ACQ ID' },
  { key: 'pay', label: 'PAYMENT TYPE' },
  { key: 'old', label: 'OLD AMOUNT', num: true },
  { key: 'amt', label: 'AMOUNT', num: true },
  { key: 'diff', label: 'DIFFERENCE', num: true },
  { key: 'pts', label: 'POINTS', num: true },
  { key: 'status', label: 'STATUS' },
] as const;
type ColKey = (typeof COLS)[number]['key'];

const LINE_H = 4.9;
const REC_H = LINE_H * 2 + 1.8;
const TAG_W = 12.5;
const RESULT_W = 27;
const FIELDS_X = M + 4 + TAG_W + 3;
const FIELDS_W = LW - M - RESULT_W - FIELDS_X;

const TWIN_FONT = 7;
const MIN_FONT = 4.8;
const CELL_PAD = 2.6;   // 0.8 left inset + 1.5 right inset + a little air so highlights never touch the text

interface TableLayout { font: number; x: Record<string, number>; w: Record<string, number>; }

/** Keeps the three longest samples per column: enough to size it without measuring every row. */
function keepLongest(list: string[], v: string): void {
  if (!v) return;
  if (list.length < 3) { list.push(v); return; }
  let min = 0;
  for (let i = 1; i < list.length; i++) if (list[i].length < list[min].length) min = i;
  if (v.length > list[min].length) list[min] = v;
}

/**
 * Sizes each column to its widest value so nothing is cut off. If the natural widths do not fit the page,
 * the body font steps down (never below MIN_FONT) until they do; spare width is shared out proportionally.
 */
function fitColumns(
  doc: jsPDF, cols: readonly { key: string; label: string }[], samples: Record<string, string[]>,
  startX: number, availW: number, baseFont: number, headerFont: number,
): TableLayout {
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(baseFont);
  const valueW = cols.map((c) => Math.max(0, ...samples[c.key].map((v) => doc.getTextWidth(v))) * 1.07);   // 1.07: bold highlights are wider
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(headerFont);
  const headW = cols.map((c) => doc.getTextWidth(c.label) + 0.15 * c.label.length);

  const natural = (f: number) => cols.map((_, i) => Math.max((valueW[i] * f) / baseFont, headW[i]) + CELL_PAD);
  let font = baseFont;
  let widths = natural(font);
  while (widths.reduce((a, b) => a + b, 0) > availW && font > MIN_FONT) {
    font = Math.round((font - 0.1) * 10) / 10;
    widths = natural(font);
  }
  const total = widths.reduce((a, b) => a + b, 0);
  widths = total > availW ? widths.map((w) => (w * availW) / total) : widths.map((w) => w + ((availW - total) * w) / total);

  const x: Record<string, number> = {};
  const w: Record<string, number> = {};
  let cx = startX;
  cols.forEach((c, i) => { x[c.key] = cx; w[c.key] = widths[i]; cx += widths[i]; });
  return { font, x, w };
}

function twinValues(it: ExceptionItem): { payflow: Record<ColKey, string>; recon: Record<ColKey, string> } {
  const r = it.row;
  const payflowTerminal = r.payflow_terminal_name !== '-' ? r.payflow_terminal_name : r.recon_terminal_name;
  return {
    payflow: {
      txn: dash(r.payflow_txn_id), mrt: dash(r.payflow_mrt_ref_id), tid: dash(r.payflow_terminal_id), tname: dash(payflowTerminal),
      acq: dash(r.payflow_acq_id), pay: dash(r.payflow_payment_type), old: plain(r.payflow_old_amount), amt: plain(r.payflow_new_amount),
      diff: it.flags.amount === false && it.variance > 0 ? plain(it.variance) : '',
      pts: dash(r.payflow_points), status: dash(r.payflow_status),
    },
    recon: {
      txn: dash(r.recon_txn_id), mrt: dash(r.recon_mrt_ref_id), tid: dash(r.recon_terminal_id), tname: dash(r.recon_terminal_name),
      acq: '', pay: '', old: '', amt: plain(r.recon_new_amount), diff: '', pts: dash(r.recon_points), status: dash(r.recon_status),
    },
  };
}

function computeLayout(doc: jsPDF, items: ExceptionItem[]): TableLayout {
  const samples: Record<string, string[]> = {};
  for (const c of COLS) samples[c.key] = [];
  for (const it of items) {
    const v = twinValues(it);
    for (const c of COLS) { keepLongest(samples[c.key], v.payflow[c.key]); keepLongest(samples[c.key], v.recon[c.key]); }
  }
  return fitColumns(doc, COLS, samples, FIELDS_X, FIELDS_W, TWIN_FONT, 6);
}

function twinStrip(doc: jsPDF, y: number, T: TableLayout): number {
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, y, LCW, 7, 1.2, 1.2, 'F');
  for (const c of COLS) {
    const isNum = 'num' in c && c.num;
    label(doc, c.label, isNum ? T.x[c.key] + T.w[c.key] - 1.5 : T.x[c.key] + 0.8, y + 4.6, 6, WHITE, { bold: true, align: isNum ? 'right' : 'left', charSpace: 0.15 });
  }
  label(doc, 'RESULT', LW - M - RESULT_W / 2, y + 4.6, 6, WHITE, { bold: true, align: 'center', charSpace: 0.15 });
  return y + 7 + 1.4;
}

function drawRecord(doc: jsPDF, it: ExceptionItem, y: number, T: TableLayout): void {
  const r = it.row;
  doc.setFillColor(...BG_RED);
  doc.rect(M, y - 0.4, LCW, REC_H - 0.8, 'F');
  doc.setFillColor(...RED);
  doc.rect(M, y - 0.4, 1.3, REC_H - 0.8, 'F');

  // Which figure the amount check really compared on the PayFlow side (points payments use the gross amount).
  const amtKey: ColKey = isPointsType(r) ? 'old' : 'amt';
  const { payflow, recon } = twinValues(it);

  const hot = (side: 'payflow' | 'recon', key: ColKey): boolean => {
    if (it.flags.amount === false && (key === 'diff' || key === (side === 'payflow' ? amtKey : 'amt'))) return true;
    if (it.flags.points === false && key === 'pts') return true;
    if (it.flags.status === false && key === 'status') return true;
    return false;
  };

  const lines: { side: 'payflow' | 'recon'; data: Record<ColKey, string>; ly: number }[] = [
    { side: 'payflow', data: payflow, ly: y },
    { side: 'recon', data: recon, ly: y + LINE_H },
  ];

  for (const ln of lines) {
    doc.setFillColor(...(ln.side === 'payflow' ? PAYFLOW_TAG : RECON_TAG));
    doc.roundedRect(M + 4, ln.ly + 0.5, TAG_W, 3.6, 1, 1, 'F');
    label(doc, ln.side === 'payflow' ? 'PAYFLOW' : 'RECON', M + 4 + TAG_W / 2, ln.ly + 3, 5.2, WHITE, { bold: true, align: 'center', charSpace: 0.2 });

    for (const c of COLS) {
      const text = ln.data[c.key];
      if (!text) continue;
      const isNum = 'num' in c && c.num;
      const cellX = T.x[c.key];
      const cellW = T.w[c.key];
      const flagged = hot(ln.side, c.key);
      if (flagged) {
        doc.setFillColor(...TINT_RED);
        doc.roundedRect(cellX - 0.4, ln.ly + 0.2, cellW - 0.8, LINE_H - 0.6, 0.8, 0.8, 'F');
      }
      doc.setFont('helvetica', flagged ? 'bold' : 'normal');
      doc.setFontSize(T.font);
      // Columns are sized to the widest value, so this only trims in the extreme case where even the minimum font cannot fit.
      const shown = fit(doc, text, cellW - 1.8);
      label(doc, shown, isNum ? cellX + cellW - 1.5 : cellX + 0.8, ln.ly + 3.4, T.font, flagged ? RED : (ln.side === 'recon' ? MUTED : INK), { bold: flagged, align: isNum ? 'right' : 'left' });
    }
  }

  // Result: verdict chip on the PayFlow line, A / P / S check dots on the recon line.
  const rx = LW - M - RESULT_W;
  doc.setFillColor(...TINT_RED);
  doc.roundedRect(rx + 2, y + 0.4, RESULT_W - 4, 3.8, 1.2, 1.2, 'F');
  label(doc, 'MISMATCH', rx + RESULT_W / 2, y + 3.1, 6.2, RED, { bold: true, align: 'center' });

  const dots: [string, boolean | null][] = [['A', it.flags.amount], ['P', it.flags.points], ['S', it.flags.status]];
  dots.forEach(([letter, flag], i) => {
    const dx = rx + 6.2 + i * 7.3;
    doc.setFillColor(...(flag === false ? RED : flag === true ? GREEN : LINE));
    doc.circle(dx, y + LINE_H + 2.3, 1.9, 'F');
    label(doc, letter, dx, y + LINE_H + 3.1, 5.2, flag === null ? MUTED : WHITE, { bold: true, align: 'center' });
  });

  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.15);
  doc.line(M, y + REC_H - 0.4, M + LCW, y + REC_H - 0.4);
}

const RESULT_KEY = 'Result dots:  A = Amount    P = Points    S = Status    (green = match, red = differs, grey = not compared)';

/** Returns the page the register starts on, or 0 when there is nothing to list. */
async function drawRegister(doc: jsPDF, a: ReconReportModel): Promise<number> {
  if (a.exceptions.length === 0) return 0;
  const T = computeLayout(doc, a.exceptions);
  doc.addPage(PAGE_FORMAT, 'landscape');
  const start = doc.getNumberOfPages();
  (doc as any).outline?.add?.(null, `Exception register (${num(a.exceptions.length)})`, { pageNumber: start });

  // Band
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, M, LCW, 14, 1.8, 1.8, 'F');
  label(doc, 'EXCEPTION REGISTER', M + 5, M + 6, 11, WHITE, { bold: true, charSpace: 0.3 });
  const listed = a.unlisted > 0 ? `top ${num(a.exceptions.length)} of ${num(a.mismatched)}` : `all ${num(a.mismatched)}`;
  label(doc, `${listed} records that need attention, largest amount difference first`, M + 5, M + 11, 8, [190, 205, 230]);
  if (a.unlisted > 0) label(doc, `${num(a.unlisted)} smaller ones are in the CSV export`, LW - M - 5, M + 9, 8.5, [255, 214, 153], { align: 'right', bold: true });
  let y = M + 14 + 4;
  label(doc, RESULT_KEY, LW - M, y + 2, 7.5, MUTED, { align: 'right' });
  y = twinStrip(doc, y + 4, T);

  let done = 0;
  for (const it of a.exceptions) {
    if (y + REC_H > L_BOTTOM) {
      doc.addPage(PAGE_FORMAT, 'landscape');
      label(doc, 'Exception register (continued)', M, M + 3.5, 8, MUTED, { bold: true });
      label(doc, RESULT_KEY, LW - M, M + 3.5, 7.5, MUTED, { align: 'right' });
      y = twinStrip(doc, M + 6, T);
    }
    drawRecord(doc, it, y, T);
    y += REC_H;
    if (++done % 200 === 0) await tick();
  }
  return start;
}

// ── matched & not-compared listing (landscape, compact) ──────
const CCOLS = [
  { key: 'txn', label: 'TXN ID' },
  { key: 'mrt', label: 'MERCHANT REF' },
  { key: 'tname', label: 'TERMINAL' },
  { key: 'pay', label: 'PAYMENT TYPE' },
  { key: 'amtV', label: 'AMOUNT PAYFLOW', num: true },
  { key: 'amtR', label: 'AMOUNT RECON', num: true },
  { key: 'ptsV', label: 'PTS PAYFLOW', num: true },
  { key: 'ptsR', label: 'PTS RECON', num: true },
  { key: 'stV', label: 'STATUS PAYFLOW' },
  { key: 'stR', label: 'STATUS RECON' },
] as const;

const COMPACT_H = 4.7;
const COMPACT_FONT = 6.8;
const CFIELDS_X = M + 4;
const CFIELDS_W = LW - M - RESULT_W - CFIELDS_X;

function compactValues(it: ListedRecord): Record<string, string> {
  const r = it.row;
  const v = payflowCompareAmount(r);
  return {
    txn: dash(r.payflow_txn_id !== '-' ? r.payflow_txn_id : r.recon_txn_id),
    mrt: dash(r.payflow_mrt_ref_id !== '-' ? r.payflow_mrt_ref_id : r.recon_mrt_ref_id),
    tname: dash(it.terminal), pay: dash(r.payflow_payment_type),
    amtV: plain(v), amtR: plain(r.recon_new_amount),
    ptsV: dash(r.payflow_points), ptsR: dash(r.recon_points),
    stV: dash(r.payflow_status), stR: dash(r.recon_status),
  };
}

function compactStrip(doc: jsPDF, y: number, C: TableLayout): number {
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, y, LCW, 7, 1.2, 1.2, 'F');
  for (const c of CCOLS) {
    const isNum = 'num' in c && c.num;
    label(doc, c.label, isNum ? C.x[c.key] + C.w[c.key] - 1.5 : C.x[c.key] + 0.8, y + 4.6, 5.8, WHITE, { bold: true, align: isNum ? 'right' : 'left', charSpace: 0.1 });
  }
  label(doc, 'RESULT', LW - M - RESULT_W / 2, y + 4.6, 6, WHITE, { bold: true, align: 'center', charSpace: 0.15 });
  return y + 7 + 1;
}

function drawCompact(doc: jsPDF, it: ListedRecord, y: number, zebra: boolean, C: TableLayout): void {
  if (zebra) { doc.setFillColor(...SOFT); doc.rect(M, y - 0.3, LCW, COMPACT_H, 'F'); }
  const match = it.verdict === 'match';
  doc.setFillColor(...(match ? GREEN : FAINT));
  doc.rect(M, y - 0.3, 1.1, COMPACT_H, 'F');

  const cells = compactValues(it);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(C.font);
  for (const c of CCOLS) {
    const isNum = 'num' in c && c.num;
    const isRecon = c.key === 'amtR' || c.key === 'ptsR' || c.key === 'stR';
    doc.setTextColor(...(isRecon ? MUTED : INK));
    const shown = fit(doc, cells[c.key], C.w[c.key] - 1.8);
    doc.text(shown, isNum ? C.x[c.key] + C.w[c.key] - 1.5 : C.x[c.key] + 0.8, y + 3, { align: isNum ? 'right' : 'left' });
  }
  label(doc, match ? 'MATCH' : 'NOT COMPARED', LW - M - RESULT_W / 2, y + 3, match ? 6.2 : 5, match ? GREEN : FAINT, { bold: true, align: 'center' });
}

/** Returns the page the listing starts on, or 0 when there is nothing to list. */
async function drawOthers(doc: jsPDF, a: ReconReportModel): Promise<number> {
  if (a.others.length === 0) return 0;
  const samples: Record<string, string[]> = {};
  for (const c of CCOLS) samples[c.key] = [];
  for (const it of a.others) {
    const v = compactValues(it);
    for (const c of CCOLS) keepLongest(samples[c.key], v[c.key]);
  }
  const C = fitColumns(doc, CCOLS, samples, CFIELDS_X, CFIELDS_W, COMPACT_FONT, 5.8);

  doc.addPage(PAGE_FORMAT, 'landscape');
  const start = doc.getNumberOfPages();
  (doc as any).outline?.add?.(null, `Matched & not-compared records (${num(a.others.length)})`, { pageNumber: start });

  doc.setFillColor(...NAVY);
  doc.roundedRect(M, M, LCW, 14, 1.8, 1.8, 'F');
  label(doc, 'MATCHED & NOT-COMPARED RECORDS', M + 5, M + 6, 11, WHITE, { bold: true, charSpace: 0.3 });
  const all = a.matched + a.notCompared;
  const listed = a.othersUnlisted > 0 ? `newest ${num(a.others.length)} of ${num(all)}` : `all ${num(all)}`;
  label(doc, `${listed} records with no difference, newest first`, M + 5, M + 11, 8, [190, 205, 230]);
  if (a.othersUnlisted > 0) label(doc, `${num(a.othersUnlisted)} older ones are in the CSV export`, LW - M - 5, M + 9, 8.5, [255, 214, 153], { align: 'right', bold: true });
  let y = compactStrip(doc, M + 14 + 4, C);

  let i = 0;
  let done = 0;
  for (const it of a.others) {
    if (y + COMPACT_H > L_BOTTOM) {
      doc.addPage(PAGE_FORMAT, 'landscape');
      label(doc, 'Matched & not-compared records (continued)', M, M + 3.5, 8, MUTED, { bold: true });
      y = compactStrip(doc, M + 6, C);
      i = 0;
    }
    drawCompact(doc, it, y, i++ % 2 === 1, C);
    y += COMPACT_H;
    if (++done % 400 === 0) await tick();
  }
  return start;
}

// ── last page: how to read it ────────────────────────────────
function drawMethod(doc: jsPDF, a: ReconReportModel, meta: ReportMeta): number {
  doc.addPage(PAGE_FORMAT, 'landscape');
  const page = doc.getNumberOfPages();
  const y0 = pageHeader(doc, meta, 'How to read this report', 'Definitions, ranking and filters', false);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.line(M, y0, LW - M, y0);

  const colW = (LCW - 12) / 2;
  const colX = [M, M + colW + 12];
  const ys = [y0 + 8, y0 + 8];
  const section = (col: number, title: string, body: string[]) => {
    label(doc, title.toUpperCase(), colX[col], ys[col], 7.5, BLUE, { bold: true, charSpace: 0.3 });
    ys[col] += 5;
    for (const b of body) ys[col] = paragraph(doc, b, colX[col], ys[col], colW, 8.8, INK, { lead: 4.3 }) + 2.2;
    ys[col] += 3;
  };

  section(0, 'What is compared', [
    'Each transaction in the recon file is paired with the PayFlow order that has the same transaction id. Three checks run on every pair.',
    'Amount: the recon amount against the PayFlow amount. For points payments (Points, Points + Card, Point to Point) the PayFlow figure used is the gross (old) amount; for every other payment type it is the final amount.',
    'Points: points redeemed on the PayFlow side against points in the recon file.',
    'Status: the PayFlow order status against the status code in the recon file.',
  ]);
  section(0, 'Result of a transaction', [
    'Matched: at least one check could be made and none of them differs.',
    'Needs attention (mismatch): at least one check differs. A PayFlow transaction with no recon record yet counts here, with every check FALSE.',
    'Not compared: no check could be made.',
    'Match rate = matched / (matched + needs attention). Transactions that were not compared are left out of the rate and shown separately.',
  ]);
  section(1, 'Value position and difference', [
    'Only records with an amount on both sides are counted. Net variance is the PayFlow total minus the Recon total. "PayFlow higher" and "Recon higher" add up the size of each difference separately, so offsetting differences are not hidden by the net figure.',
    'Difference in the register is the absolute gap between the two amounts, in the same units as the amounts.',
  ]);
  section(1, 'Ranking and what is listed', [
    `The exception register is ranked by size of the amount difference, then by how many checks differ, then by transaction amount.${a.unlisted > 0 ? ` It lists the first ${num(a.exceptions.length)} of ${num(a.mismatched)}; the other ${num(a.unlisted)} are included in every count and chart but are only in the CSV export.` : ' Every exception is listed.'}`,
    `Matched and not-compared records follow the register, newest first.${a.othersUnlisted > 0 ? ` The first ${num(a.others.length)} of ${num(a.matched + a.notCompared)} are listed; the older ${num(a.othersUnlisted)} are in every count and chart but only in the CSV export.` : ' Every one is listed.'}`,
    'Times are shown in India Standard Time (IST).',
  ]);

  // Filters card
  const filters = meta.filters && meta.filters.length > 0 ? meta.filters : [{ label: 'Filters', value: 'none (all transactions in the period)' }];
  const fy0 = ys[1];
  const fh = 14 + filters.length * 6;
  card(doc, colX[1], fy0, colW, fh);
  cardTitle(doc, colX[1], fy0, colW, 'Filters applied');
  filters.forEach((f, i) => {
    const fy = fy0 + 15 + i * 6;
    label(doc, f.label, colX[1] + 6, fy, 8.5, MUTED, { bold: true });
    label(doc, fitText(doc, f.value, colW - 50, 8.5), colX[1] + 44, fy, 8.5, INK);
  });
  return page;
}

// ── footers ──────────────────────────────────────────────────
function drawFooters(doc: jsPDF, meta: ReportMeta): void {
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    const w = doc.internal.pageSize.getWidth();
    const h = doc.internal.pageSize.getHeight();
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(M, h - 11, w - M, h - 11);
    label(doc, 'Strictly Confidential - PayFlow', M, h - 6.5, 7.5, FAINT, { bold: true });
    label(doc, `${meta.title}  -  Generated ${meta.generatedAt}  -  Page ${p} of ${total}`, w - M, h - 6.5, 7.5, FAINT, { bold: true, align: 'right' });
  }
}

/**
 * Builds the whole report into `doc` (created landscape). Page 2 (Position) is reserved and drawn last, once the pages
 * of the later sections are known, so its contents list can point at them. Yields to the browser / event
 * loop regularly so a long register does not block it.
 */
export async function renderReconComparePdf(doc: jsPDF, model: ReconReportModel, meta: ReportMeta): Promise<void> {
  doc.setProperties({ title: `${meta.title} - ${periodText(meta)}`, subject: 'Recon Transaction Compare', author: 'PayFlow Admin Panel', creator: 'PayFlow Admin Panel' });
  (doc as any).outline?.add?.(null, 'Terminal & status summary', { pageNumber: 1 });
  drawSummary(doc, model, meta);
  if (!meta.detail) {
    drawFooters(doc, meta);
    return;
  }

  doc.addPage(PAGE_FORMAT, 'landscape');
  (doc as any).outline?.add?.(null, 'Position', { pageNumber: 2 });

  doc.addPage(PAGE_FORMAT, 'landscape');
  const pages: PageMap = { where: 3, scorecard: 4, register: 0, others: 0, method: 0 };
  (doc as any).outline?.add?.(null, 'Where it breaks', { pageNumber: 3 });
  drawWhere(doc, model, meta);

  (doc as any).outline?.add?.(null, 'Terminal scorecard', { pageNumber: 4 });
  await drawScorecard(doc, model, meta);

  pages.register = await drawRegister(doc, model);
  pages.others = await drawOthers(doc, model);
  pages.method = drawMethod(doc, model, meta);
  (doc as any).outline?.add?.(null, 'How to read this report', { pageNumber: pages.method });

  doc.setPage(2);
  drawPosition(doc, model, meta, pages);
  drawFooters(doc, meta);
}
