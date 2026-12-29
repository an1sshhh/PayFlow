import moment from 'moment-timezone';
import { TrendPoint } from '../../modules/dashboard/component/dashboard-trend/dashboard-trend.component';

/**
 * Shapes and pure helpers for the dashboard-section templates of the Payment Transaction Report.
 * The rules (success rate, status order, insights, band edges ...) are the dashboard's own
 * (src/app/modules/dashboard/dashboard.component.ts), applied to the report's filtered orders.
 * Amounts from the API are minor units.
 */

export const IST = 'Asia/Kolkata';

// ── API shapes (server/services/reportSections.service.js) ───────────────────

export interface CountRow {
  count: number;
  amount: number;
  capturedCount: number;
  capturedAmount: number;
  failedCount: number;
  failedAmount?: number;
  pendingCount?: number;
  inProgressCount?: number;
  refundedCount?: number;
  refundedAmount?: number;
  refundedValue?: number;
  statusCounts?: Record<string, number>;
  successRate: number;
  currency?: string;
}

export interface KpiBlock {
  total: number; captured: number; failed: number; successRate: number;
}

export interface PreviousKpi extends KpiBlock {
  fromDate: string; toDate: string; partial: boolean;
}

export interface CustomerStats {
  customers?: number; transactions?: number; repeat?: number; payingCustomers?: number; withFailure?: number;
  failedThenPaid?: number; onlyFailed?: number; maxPerCustomer?: number;
  band1?: number; band2to3?: number; band4to9?: number; band10plus?: number; withoutEmail?: number;
}

export interface JourneyOutcome { status: string; group: string; count: number; started: number; sent: number }
export interface Journey { total: number; started: number; sent: number; outcomes: JourneyOutcome[] }
export interface HeatCell { dow: number; hour: number; count: number; capturedCount: number; failedCount: number }
export interface TicketBand {
  currency: string; band: number; count: number; capturedCount: number; failedCount: number;
  amount: number; capturedAmount: number; maxAmount: number;
}
export interface TerminalRow {
  terminal: string; currency: string; method: string; attempted: number; captured: number; capturedAmount: number;
}

export interface ReportSectionsData {
  sections: string[];
  generatedAt: string;
  filters: { fromDate: string | null; toDate: string | null; granularity: 'hour' | 'day' };
  kpi?: KpiBlock;
  previousKpi?: PreviousKpi;
  counts?: Record<string, number>;
  byStatus?: { status: string; currency: string; count: number; amount: number }[];
  byCurrency?: (CountRow & { currency: string })[];
  byAcquirer?: (CountRow & { label: string; name: string; code: string; currency: string })[];
  byPaymentType?: (CountRow & { type: string; currency: string })[];
  byFailureReason?: { message: string; code: string | null; source: string | null; step: string | null; currency: string; count: number; amount: number }[];
  failedWithoutReason?: { currency: string; count: number; amount: number }[];
  byCardScheme?: (CountRow & { scheme: string; cardType: string | null })[];
  byCardBin?: (CountRow & { bin: string; scheme: string | null; cardType: string | null; type: string | null; description: string | null; currency: string })[];
  customers?: CustomerStats;
  trend?: { granularity: 'hour' | 'day'; points: TrendPoint[] };
  previousByCurrency?: { currency: string; count: number; capturedCount: number; capturedAmount: number }[];
  previousFailureReasons?: { message: string; count: number }[];
  heatmap?: HeatCell[];
  journey?: Journey;
  ticketBands?: TicketBand[];
  terminalSettlement?: TerminalRow[];
}

// ── Formatting ───────────────────────────────────────────────────────────────

const CURRENCY_SYMBOLS: Record<string, string> = { INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: '\u20C3' };

export function formatMoney(minorUnits: number | undefined, currency: string | undefined): string {
  const value = (minorUnits ?? 0) / 100;
  const code = (currency ?? '').toUpperCase();
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  return `${CURRENCY_SYMBOLS[code] ?? currency ?? ''}\u00A0${value.toLocaleString(locale, { maximumFractionDigits: 2 })}`.trim();
}

export const pct = (value: number | undefined): string => `${(value ?? 0).toFixed(0)}%`;
export const ratePct = (part: number, whole: number): number => (whole ? (part / whole) * 100 : 0);
export const formatCount = (v: number | undefined): string => (v ?? 0).toLocaleString('en-IN');
export const sumField = <T>(rows: T[], field: keyof T): number => rows.reduce((n, r) => n + (Number(r[field]) || 0), 0);

/** >=70 good, >=40 mid, else bad. */
export function rateTone(rate: number): 'good' | 'mid' | 'bad' {
  if (rate >= 70) return 'good';
  return rate >= 40 ? 'mid' : 'bad';
}

// ── Statuses ─────────────────────────────────────────────────────────────────

export const STATUS_ORDER = ['CREATED', 'INIT', 'INPROGRESS', 'PENDING', 'CAPTURED', 'FAIL', 'FAILED', 'DROPED', 'REFUND_PENDING', 'PARTIAL_REFUNDED', 'REFUNDED'];

/** Statuses present in the data, in funnel order: one column each in every breakdown table. */
export function statusColumns(byStatus: ReportSectionsData['byStatus']): string[] {
  const present = new Set<string>((byStatus ?? []).map(r => String(r.status ?? 'UNKNOWN')));
  const rank = (st: string) => { const i = STATUS_ORDER.indexOf(st); return i < 0 ? STATUS_ORDER.length : i; };
  return [...present].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export const statusKey = (status: string): string => `st_${status}`;

export function sumStatusCounts(rows: { statusCounts?: Record<string, number> }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) for (const [st, n] of Object.entries(r.statusCounts ?? {})) out[st] = (out[st] ?? 0) + n;
  return out;
}

// ── Payment methods ──────────────────────────────────────────────────────────

// Purples and greys that differ in lightness; green and amber stay for success and failure.
const METHOD_COLORS: Record<string, string> = {
  'CARD': '--pf-chart-1', 'CARDS': '--pf-chart-1', 'CREDIT_CARD': '--pf-chart-1', 'CREDIT': '--pf-chart-1', 'DEBIT_CARD': '--pf-chart-3', 'DEBIT': '--pf-chart-3',
  'POINTS': '--pf-chart-4', 'POINTS + CARD': '--pf-chart-previous', 'POINT_TO_POINT': '--pf-chart-4',
  'EMI': '--pf-chart-5', 'UPI': '--pf-chart-2', 'NETBANKING': '--pf-mauve', 'WALLET': '--pf-slate', 'CASH': '--pf-slate-light',
  'OTHER': '--pf-line-strong', 'UNKNOWN': '--pf-line-strong', 'UNSPECIFIED': '--pf-line-strong', 'DROPPED': '--pf-line-strong', 'N/A': '--pf-line-strong',
};
const METHOD_FALLBACK = ['--pf-line-heavy', '--pf-chart-6', '--pf-slate', '--pf-mauve', '--pf-slate-light'];

const methodKey = (type: string): string => String(type ?? '').trim().replace(/\s+/g, ' ').toUpperCase() || 'OTHER';

/** A method keeps one colour in every range and every section (unknown names hash to a stable one). */
export function colorForMethod(type: string): string {
  const key = methodKey(type);
  const fixed = METHOD_COLORS[key];
  if (fixed) return `var(${fixed})`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `var(${METHOD_FALLBACK[(h >>> 0) % METHOD_FALLBACK.length]})`;
}

const METHOD_LABELS: Record<string, string> = { 'CARD': 'Card', 'POINTS + CARD': 'Card+Points', 'POINTS': 'Points', 'EMI': 'EMI', 'POINT_TO_POINT': 'Point to Point' };
export const methodLabel = (type: string): string => METHOD_LABELS[methodKey(type)] ?? type;

// ── Ticket-size bands ────────────────────────────────────────────────────────

/** Band edges in major units (1-2-5 steps); band b = number of edges <= amount. Must match the server. */
export const TICKET_EDGES = [2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8];
export const TICKET_TOP_BAND = TICKET_EDGES.length;

const shortAmount = (n: number): string => (n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}K` : String(n));

export function bandLabel(band: number, currency: string): string {
  if (band <= 0) return `under ${currency} ${shortAmount(TICKET_EDGES[0])}`;
  if (band >= TICKET_TOP_BAND) return `${currency} ${shortAmount(TICKET_EDGES[TICKET_TOP_BAND - 1])}+`;
  return `${currency} ${shortAmount(TICKET_EDGES[band - 1])} – ${shortAmount(TICKET_EDGES[band])}`;
}

// ── Trend ────────────────────────────────────────────────────────────────────

/** The API returns only buckets that had transactions; fill every bucket in the range (up to now) with zeros. */
export function fillTrendGaps(points: TrendPoint[], granularity: 'hour' | 'day', fromDate: string | null, toDate: string | null): TrendPoint[] {
  if (!fromDate || !toDate) return points;
  const hourly = granularity === 'hour';
  const unit = hourly ? 'hour' : 'day';
  const fmt = hourly ? 'YYYY-MM-DD HH:00' : 'YYYY-MM-DD';
  const nowIst = moment().tz(IST);
  const start = moment(fromDate).tz(IST).startOf(unit);
  const endRaw = moment(toDate).tz(IST);
  const end = (endRaw.isAfter(nowIst) ? nowIst : endRaw).startOf(unit);
  const byBucket = new Map(points.map(p => [p.bucket, p]));
  const out: TrendPoint[] = [];
  for (let m = start.clone(); !m.isAfter(end) && out.length < 1500; m.add(1, unit)) {
    const key = m.format(fmt);
    out.push(byBucket.get(key) ?? { bucket: key, count: 0, capturedCount: 0, failedCount: 0 });
  }
  points.forEach(p => { if (!out.some(o => o.bucket === p.bucket)) out.push(p); });
  return out.sort((a, b) => a.bucket.localeCompare(b.bucket));
}

// ── Key insights ─────────────────────────────────────────────────────────────

export interface Insight { tone: 'good' | 'bad' | 'warn' | 'info'; icon: string; title: string; detail: string }

export function previousPeriodLabel(p: PreviousKpi): string {
  const from = moment(p.fromDate).tz(IST);
  const to = moment(p.toDate).tz(IST);
  const days = from.isSame(to, 'day') ? from.format('D MMM') : `${from.format('D MMM')} – ${to.format('D MMM')}`;
  return p.partial ? `${days}, until ${to.format('HH:mm')}` : days;
}

function comparisonPhrase(p: PreviousKpi): string {
  if (!p.partial) return 'the previous period';
  const oneDay = moment(p.fromDate).tz(IST).isSame(moment(p.toDate).tz(IST), 'day');
  return oneDay
    ? `the same time yesterday (until ${moment(p.toDate).tz(IST).format('HH:mm')})`
    : `the same point in the previous period (${previousPeriodLabel(p)})`;
}

function comparisonInsights(d: ReportSectionsData): Insight[] {
  const k = d.kpi;
  const p = d.previousKpi;
  if (!k || !p) return [];
  if (!p.total) {
    return [{ tone: 'info', icon: 'info', title: 'No previous-period data', detail: 'Nothing was recorded in the period before this one, so there is no comparison.' }];
  }
  const phrase = comparisonPhrase(p);
  const out: Insight[] = [];
  const diff = (k.successRate ?? 0) - (p.successRate ?? 0);
  if (Math.abs(diff) >= 1) {
    const up = diff > 0;
    out.push({
      tone: up ? 'good' : 'bad', icon: up ? 'arrow-up' : 'arrow-down',
      title: `Success rate ${up ? 'up' : 'down'} ${Math.abs(diff).toFixed(1)} pts`,
      detail: `${pct(k.successRate)} now vs ${pct(p.successRate)} at ${phrase}.`,
    });
  }
  const volChange = ((k.total - p.total) / p.total) * 100;
  if (Math.abs(volChange) >= 10) {
    out.push({
      tone: 'info', icon: 'trend',
      title: `Volume ${volChange > 0 ? 'up' : 'down'} ${Math.abs(volChange).toFixed(0)}%`,
      detail: `${formatCount(k.total)} transactions vs ${formatCount(p.total)} at ${phrase}.`,
    });
  }
  return out;
}

function failureInsights(d: ReportSectionsData): Insight[] {
  const out: Insight[] = [];
  const reasons = d.byFailureReason ?? [];
  if (reasons.length) {
    const byMsg = new Map<string, number>();
    for (const r of reasons) byMsg.set(r.message || 'Unknown', (byMsg.get(r.message || 'Unknown') ?? 0) + r.count);
    const [msg, cnt] = [...byMsg.entries()].sort((a, b) => b[1] - a[1])[0];
    out.push({
      tone: 'bad', icon: 'error', title: 'Most common failure',
      detail: `"${msg}" — ${formatCount(cnt)} transactions (${pct(ratePct(cnt, sumField(reasons, 'count')))} of all recorded failure reasons).`,
    });
  }
  const unexplained = sumField(d.failedWithoutReason ?? [], 'count');
  if (unexplained > 0) {
    out.push({
      tone: 'warn', icon: 'help', title: `${formatCount(unexplained)} failures have no reason recorded`,
      detail: `${pct(ratePct(unexplained, d.kpi?.failed ?? 0))} of failed transactions carry no failure reason — listed as "No reason recorded" under Failure Funnel.`,
    });
  }
  return out;
}

function weakestAcquirerInsight(d: ReportSectionsData): Insight[] {
  const total = d.kpi?.total ?? 0;
  const minVolume = Math.max(20, Math.round(total * 0.01));
  const weakest = [...(d.byAcquirer ?? [])]
    .filter(r => r.count >= minVolume)
    .sort((a, b) => a.successRate - b.successRate || b.count - a.count)[0];
  if (!weakest || weakest.successRate >= 70) return [];
  return [{
    tone: 'warn', icon: 'bank', title: 'Lowest-performing acquirer',
    detail: `${weakest.name || weakest.code || 'N/A'} (${weakest.currency}) — ${pct(weakest.successRate)} success on ${formatCount(weakest.count)} transactions.`,
  }];
}

function peakInsight(d: ReportSectionsData): Insight[] {
  const points = d.trend?.points ?? [];
  if (points.length <= 1) return [];
  const hourly = d.trend?.granularity === 'hour';
  const peak = points.reduce((best, pt) => (pt.count > best.count ? pt : best), points[0]);
  const label = hourly
    ? `${peak.bucket.slice(11, 16)}–${String((Number(peak.bucket.slice(11, 13)) + 1) % 24).padStart(2, '0')}:00`
    : moment(peak.bucket, 'YYYY-MM-DD').format('D MMM');
  return [{
    tone: 'info', icon: 'clock-rotate-left', title: `Busiest ${hourly ? 'hour' : 'day'}: ${label}`,
    detail: `${formatCount(peak.count)} transactions, ${pct(ratePct(peak.capturedCount, peak.count))} success.`,
  }];
}

function emiInsight(d: ReportSectionsData): Insight[] {
  const emi = (d.byPaymentType ?? []).filter(r => methodKey(r.type) === 'EMI');
  const attempted = sumField(emi, 'count');
  if (attempted <= 0 || sumField(emi, 'capturedCount') > 0) return [];
  return [{
    tone: 'bad', icon: 'card', title: 'No EMI payment was captured',
    detail: `${formatCount(attempted)} EMI payments were attempted and none went through. The acquirer routing for EMI may need review.`,
  }];
}

function growingFailureInsight(d: ReportSectionsData): Insight[] {
  const p = d.previousKpi;
  if (!p || !d.previousFailureReasons) return [];
  const prev = new Map(d.previousFailureReasons.map(r => [r.message, r.count]));
  const now = new Map<string, number>();
  for (const r of d.byFailureReason ?? []) now.set(r.message, (now.get(r.message) ?? 0) + r.count);
  let best: { msg: string; n: number; before: number } | null = null;
  for (const [msg, n] of now) {
    const before = prev.get(msg) ?? 0;
    if (n >= 5 && (before === 0 || n >= 1.25 * before) && (!best || n - before > best.n - best.before)) best = { msg, n, before };
  }
  if (!best) return [];
  return [{
    tone: 'warn', icon: 'arrow-up', title: best.before === 0 ? 'A new failure reason appeared' : 'A failure reason is growing',
    detail: `"${best.msg}" — ${formatCount(best.n)} now vs ${formatCount(best.before)} at ${comparisonPhrase(p)}.`,
  }];
}

function currencyMoveInsight(d: ReportSectionsData): Insight[] {
  const p = d.previousKpi;
  if (!p || !d.previousByCurrency) return [];
  const prev = new Map(d.previousByCurrency.map(r => [r.currency, r]));
  let best: { cur: string; change: number; now: number; before: number } | null = null;
  for (const c of d.byCurrency ?? []) {
    const before = prev.get(c.currency);
    if (!before?.capturedAmount) continue;
    if (Math.max(c.capturedCount, before.capturedCount) < 20) continue;
    const change = ((c.capturedAmount - before.capturedAmount) / before.capturedAmount) * 100;
    if (Math.abs(change) >= 15 && (!best || Math.abs(change) > Math.abs(best.change))) {
      best = { cur: c.currency, change, now: c.capturedAmount, before: before.capturedAmount };
    }
  }
  if (!best) return [];
  const up = best.change > 0;
  return [{
    tone: up ? 'good' : 'bad', icon: up ? 'arrow-up' : 'arrow-down',
    title: `${best.cur} money captured ${up ? 'up' : 'down'} ${Math.abs(best.change).toFixed(0)}%`,
    detail: `${formatMoney(best.now, best.cur)} now vs ${formatMoney(best.before, best.cur)} at ${comparisonPhrase(p)}.`,
  }];
}

function customerInsight(d: ReportSectionsData): Insight[] {
  const cu = d.customers;
  if (!cu?.onlyFailed) return [];
  return [{
    tone: 'bad', icon: 'user', title: `${formatCount(cu.onlyFailed)} customers only ever had a FAIL`,
    detail: `They tried to pay but never succeeded in this period (${pct(ratePct(cu.onlyFailed, cu.withFailure ?? 0))} of customers who hit a failure).`,
  }];
}

/** Plain-language highlights from the loaded numbers. Empty when there is nothing to say. */
export function buildInsights(d: ReportSectionsData): Insight[] {
  if (!d.kpi?.total) return [];
  return [
    ...comparisonInsights(d),
    ...failureInsights(d),
    ...weakestAcquirerInsight(d),
    ...peakInsight(d),
    ...emiInsight(d),
    ...growingFailureInsight(d),
    ...currencyMoveInsight(d),
    ...customerInsight(d),
  ];
}
