import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import moment from 'moment-timezone';

import { PfMetricTilesComponent, PfTableComponent, TableColumn, TableRow, badgeText } from '../../ui/data';
import { PfIconComponent } from '../../ui/icon/icon.component';
import { PfAlertComponent, PfButtonComponent, PfEmptyStateComponent } from '../../ui/layout';
import { DashboardTrendComponent } from '../../modules/dashboard/component/dashboard-trend/dashboard-trend.component';
import { ReportSectionId } from '../services/report-template.service';
import {
  IST,
  Insight,
  ReportSectionsData,
  TICKET_TOP_BAND,
  bandLabel,
  buildInsights,
  colorForMethod,
  fillTrendGaps,
  formatCount,
  formatMoney,
  methodLabel,
  pct,
  rateTone,
  ratePct,
  statusColumns,
  statusKey,
  sumField,
  sumStatusCounts,
} from './report-sections.util';

/** A selected section template, in display order. */
export interface SectionItem {
  code: string;
  name: string;
  section: ReportSectionId;
}

interface TableView {
  columns: TableColumn[];
  rows: TableRow[];
  total: number;
  hidden: number;
}

interface HeatCellView {
  hour: number;
  count: number;
  captured: number;
  failed: number;
  rate: number;
  /** -1 = no traffic (hatched), 0 = lightest tint, 1..5 = darker. */
  step: number;
}

interface HeatRow {
  dow: number;
  label: string;
  cells: HeatCellView[];
  total: number;
  rate: number;
}

interface Callout {
  tone: 'info' | 'good' | 'bad';
  title: string;
  detail: string;
}

type HeatMetric = 'count' | 'rate' | 'failed';

const ROW_LIMIT = 10;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Monday first; dow is 1 = Sunday .. 7 = Saturday. */
const WEEK_ORDER = [2, 3, 4, 5, 6, 7, 1];
const NO_REASON_LABEL = 'No reason recorded';

const num = (v: number | undefined): number => v ?? 0;
const text = (v: number | undefined): string => formatCount(v);

/**
 * The report sections picked as templates in the Payment Transaction Report, drawn from data
 * the server computed over the report's own filters. Tables use pf-table; the trend chart is the
 * dashboard's own component.
 */
@Component({
  selector: 'app-report-sections',
  standalone: true,
  imports: [
    NgTemplateOutlet, DashboardTrendComponent, PfAlertComponent, PfButtonComponent, PfEmptyStateComponent, PfIconComponent, PfMetricTilesComponent,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './report-sections.component.html',
  styleUrl: './report-sections.component.scss',
})
export class ReportSectionsComponent {
  readonly data = input<ReportSectionsData | null>(null);
  readonly items = input<SectionItem[]>([]);
  readonly loading = input<boolean>(false);
  readonly failed = input<boolean>(false);

  readonly hours = Array.from({ length: 24 }, (_, i) => i);
  readonly pct = pct;
  readonly rateTone = rateTone;
  readonly formatCount = formatCount;
  readonly formatMoney = formatMoney;
  readonly colorForMethod = colorForMethod;

  /** Tables the admin expanded past the first ROW_LIMIT rows. */
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  readonly heatMetric = signal<HeatMetric>('count');
  readonly activeCell = signal<{ dow: number; hour: number } | null>(null);
  private readonly pickedTicketCurrency = signal<string | null>(null);
  private readonly pickedTerminalCurrency = signal<string | null>(null);

  readonly hasData = computed(() => !!this.data()?.kpi?.total || !!this.data()?.journey?.total || !!this.data()?.heatmap?.length);
  readonly isEmpty = computed(() => {
    const d = this.data();
    return !!d && (d.kpi ? d.kpi.total === 0 : (d.journey?.total ?? d.heatmap?.length ?? d.ticketBands?.length ?? d.terminalSettlement?.length ?? 0) === 0);
  });

  private readonly statuses = computed(() => statusColumns(this.data()?.byStatus));

  private statusColumnDefs(): TableColumn[] {
    return this.statuses().map(st => ({ key: statusKey(st), label: badgeText(st), width: '130px', type: 'number', card: 'detail' }));
  }

  private statusCells(row: { statusCounts?: Record<string, number> }): Record<string, string> {
    return Object.fromEntries(this.statuses().map(st => [statusKey(st), text(row.statusCounts?.[st])]));
  }

  // ── Table plumbing ────────────────────────────────────────────────────────

  isExpanded(key: string): boolean {
    return this.expanded().has(key);
  }

  toggleExpanded(key: string): void {
    const next = new Set(this.expanded());
    if (next.has(key)) next.delete(key); else next.add(key);
    this.expanded.set(next);
  }

  private view(key: string, columns: TableColumn[], rows: Record<string, string | number>[]): TableView {
    const all = rows.map((r, i) => ({ id: String(i), ...r }) as TableRow);
    const shown = this.expanded().has(key) ? all : all.slice(0, ROW_LIMIT);
    return { columns, rows: shown, total: all.length, hidden: all.length - shown.length };
  }

  // ── Key insights ──────────────────────────────────────────────────────────

  readonly insights = computed<Insight[]>(() => {
    const d = this.data();
    return d ? buildInsights(d) : [];
  });

  // ── Transaction trend ─────────────────────────────────────────────────────

  readonly trendPoints = computed(() => {
    const d = this.data();
    return d?.trend ? fillTrendGaps(d.trend.points, d.trend.granularity, d.filters.fromDate, d.filters.toDate) : [];
  });
  readonly trendGranularity = computed<'hour' | 'day'>(() => (this.data()?.trend?.granularity === 'hour' ? 'hour' : 'day'));

  // ── When payments happen ──────────────────────────────────────────────────

  /** Weekdays the range covers: all seven for a week or more, otherwise just the days in it. */
  private coveredWeekdays(): number[] {
    const f = this.data()?.filters;
    if (!f?.fromDate || !f?.toDate) return WEEK_ORDER;
    const from = moment(f.fromDate).tz(IST).startOf('day');
    const to = moment(f.toDate).tz(IST).startOf('day');
    if (to.diff(from, 'days') >= 6) return WEEK_ORDER;
    const days = new Set<number>();
    for (const m = from.clone(); !m.isAfter(to); m.add(1, 'day')) days.add(m.day() + 1);
    return WEEK_ORDER.filter(d => days.has(d));
  }

  readonly heat = computed(() => {
    const cells = this.data()?.heatmap ?? [];
    const metric = this.heatMetric();
    const byKey = new Map(cells.map(c => [`${c.dow}-${c.hour}`, c]));
    const days = this.coveredWeekdays();
    const maxCount = Math.max(1, ...cells.map(c => c.count));
    const maxFailed = Math.max(1, ...cells.map(c => c.failedCount));

    const stepOf = (c: HeatCellView): number => {
      if (c.count === 0) return -1;
      const level = metric === 'count' ? c.count / maxCount : metric === 'failed' ? c.failed / maxFailed : c.rate / 100;
      return level > 0 ? Math.min(5, Math.max(1, Math.ceil(level * 5))) : 0;
    };

    const rows: HeatRow[] = days.map(dow => {
      const hours = Array.from({ length: 24 }, (_, hour) => {
        const c = byKey.get(`${dow}-${hour}`);
        const view: HeatCellView = {
          hour, count: num(c?.count), captured: num(c?.capturedCount), failed: num(c?.failedCount),
          rate: ratePct(num(c?.capturedCount), num(c?.count)), step: -1,
        };
        return { ...view, step: stepOf(view) };
      });
      const total = hours.reduce((n, h) => n + h.count, 0);
      const captured = hours.reduce((n, h) => n + h.captured, 0);
      return { dow, label: WEEKDAYS[dow - 1].slice(0, 3), cells: hours, total, rate: ratePct(captured, total) };
    });

    const profile = Array.from({ length: 24 }, (_, hour) => rows.reduce((n, r) => n + r.cells[hour].count, 0));
    const maxProfile = Math.max(1, ...profile);
    return {
      rows,
      profile: profile.map((count, hour) => ({ hour, count, height: Math.round((count / maxProfile) * 100) })),
      callouts: this.heatCallouts(rows, profile),
    };
  });

  private heatCallouts(rows: HeatRow[], profile: number[]): Callout[] {
    const all = rows.flatMap(r => r.cells.map(c => ({ ...c, day: WEEKDAYS[r.dow - 1] })));
    const busy = all.filter(c => c.count > 0);
    if (!busy.length) return [];
    const slot = (h: number) => `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`;
    const out: Callout[] = [];

    const busiest = busy.reduce((b, c) => (c.count > b.count ? c : b), busy[0]);
    out.push({ tone: 'info', title: 'Busiest hour', detail: `${busiest.day} ${slot(busiest.hour)} · ${formatCount(busiest.count)} transactions` });

    let bestRun = { start: 0, len: 0 };
    for (let h = 0, start = 0, len = 0; h < 24; h++) {
      if (profile[h] === 0) { if (len === 0) start = h; len++; if (len > bestRun.len) bestRun = { start, len }; } else len = 0;
    }
    if (bestRun.len >= 2) {
      out.push({ tone: 'info', title: 'Quiet hours', detail: `No transactions between ${String(bestRun.start).padStart(2, '0')}:00 and ${String(bestRun.start + bestRun.len).padStart(2, '0')}:00` });
    }

    const avg = busy.reduce((n, c) => n + c.count, 0) / busy.length;
    const reliable = busy.filter(c => c.count >= Math.max(5, avg * 0.5));
    if (reliable.length >= 2) {
      const best = reliable.reduce((b, c) => (c.rate > b.rate ? c : b), reliable[0]);
      const worst = reliable.reduce((b, c) => (c.rate < b.rate ? c : b), reliable[0]);
      if (best !== worst) {
        out.push({ tone: 'good', title: 'Most reliable hour', detail: `${best.day} ${slot(best.hour)} · ${pct(best.rate)} success` });
        out.push({ tone: 'bad', title: 'Least reliable hour', detail: `${worst.day} ${slot(worst.hour)} · ${pct(worst.rate)} success on ${formatCount(worst.count)}` });
      }
    }
    return out;
  }

  readonly heatReadout = computed(() => {
    const a = this.activeCell();
    if (!a) return 'Hover or focus an hour to see its numbers.';
    const row = this.heat().rows.find(r => r.dow === a.dow);
    const c = row?.cells[a.hour];
    const label = `${WEEKDAYS[a.dow - 1]} ${String(a.hour).padStart(2, '0')}:00–${String((a.hour + 1) % 24).padStart(2, '0')}:00`;
    if (!c?.count) return `${label} · no transactions`;
    return `${label} · ${formatCount(c.count)} transactions · ${formatCount(c.captured)} succeeded (${pct(c.rate)}) · ${formatCount(c.failed)} FAIL`;
  });

  setHeatMetric(metric: HeatMetric): void { this.heatMetric.set(metric); }
  setActiveCell(dow: number, hour: number): void { this.activeCell.set({ dow, hour }); }
  clearActiveCell(): void { this.activeCell.set(null); }

  heatLabel(c: HeatCellView): string {
    return c.count ? `${formatCount(c.count)} transactions, ${pct(c.rate)} success, ${formatCount(c.failed)} failed` : 'No transactions';
  }

  // ── Currency summary ──────────────────────────────────────────────────────

  readonly currencyTable = computed<TableView>(() => {
    const rows = this.data()?.byCurrency ?? [];
    const columns: TableColumn[] = [
      { key: 'currency', label: 'Currency', width: '100px', sticky: true },
      { key: 'transactions', label: 'Transactions', width: '210px', type: 'number', descp_key: 'value' },
      ...this.statusColumnDefs(),
      { key: 'success', label: 'Success', width: '100px', type: 'number', card: 'summary' },
      { key: 'capturedAmount', label: 'Captured amount', width: '160px', type: 'number', card: 'summary' },
      { key: 'failAmount', label: 'FAIL amount', width: '150px', type: 'number' },
      { key: 'refundValue', label: 'Refund value', width: '150px', type: 'number' },
      { key: 'avgTicket', label: 'Avg ticket', width: '150px', type: 'number' },
    ];
    return this.view('currency', columns, rows.map(c => ({
      currency: c.currency,
      transactions: text(c.count), value: `${formatMoney(c.amount, c.currency)} attempted`,
      ...this.statusCells(c),
      success: pct(ratePct(c.capturedCount, c.count)),
      capturedAmount: formatMoney(c.capturedAmount, c.currency),
      failAmount: formatMoney(c.failedAmount, c.currency),
      refundValue: formatMoney(c.refundedValue ?? c.refundedAmount, c.currency),
      avgTicket: formatMoney(c.capturedCount ? c.capturedAmount / c.capturedCount : 0, c.currency),
    })));
  });

  // ── Acquirer summary ──────────────────────────────────────────────────────

  readonly acquirerSummary = computed(() => {
    const rows = this.data()?.byAcquirer ?? [];
    const total = sumField(rows, 'count');
    const captured = sumField(rows, 'capturedCount');
    return { acquirers: new Set(rows.map(r => r.label)).size, total, captured, rate: ratePct(captured, total) };
  });

  readonly acquirerTable = computed<TableView>(() => {
    const rows = [...(this.data()?.byAcquirer ?? [])];
    const total = sumField(rows, 'count');
    const columns: TableColumn[] = [
      { key: 'name', label: 'Acquirer', width: '200px', sticky: true },
      { key: 'currency', label: 'Currency', width: '100px' },
      { key: 'transactions', label: 'Transactions', width: '120px', type: 'number' },
      { key: 'share', label: 'Share of all', width: '110px', type: 'number', card: 'detail' },
      ...this.statusColumnDefs(),
      { key: 'success', label: 'Success', width: '100px', type: 'number', card: 'summary' },
      { key: 'capturedAmount', label: 'Captured amount', width: '160px', type: 'number', card: 'summary' },
    ];
    return this.view('acquirer', columns, rows.sort((a, b) => b.count - a.count).map(r => ({
      name: r.name || r.code || 'N/A',
      currency: r.currency || 'N/A',
      transactions: text(r.count),
      share: pct(ratePct(r.count, total)),
      ...this.statusCells(r),
      success: pct(ratePct(r.capturedCount, r.count)),
      capturedAmount: formatMoney(r.capturedAmount, r.currency),
    })));
  });

  // ── Payment type ──────────────────────────────────────────────────────────

  readonly paymentSummary = computed(() => {
    const rows = this.data()?.byPaymentType ?? [];
    const total = sumField(rows, 'count');
    const captured = sumField(rows, 'capturedCount');
    const byType = new Map<string, number>();
    for (const r of rows) byType.set(r.type || 'Other', (byType.get(r.type || 'Other') ?? 0) + r.capturedCount);
    const mix = [...byType.entries()]
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([type, n]) => ({ type, captured: n, pct: ratePct(n, captured), color: colorForMethod(type) }));
    return { types: new Set(rows.map(r => r.type || 'Other')).size, total, captured, rate: ratePct(captured, total), mix };
  });

  readonly paymentTable = computed<TableView>(() => {
    const rows = [...(this.data()?.byPaymentType ?? [])];
    const total = sumField(rows, 'count');
    const columns: TableColumn[] = [
      { key: 'type', label: 'Payment type', width: '170px', sticky: true },
      { key: 'currency', label: 'Currency', width: '100px' },
      { key: 'transactions', label: 'Transactions', width: '120px', type: 'number' },
      { key: 'share', label: 'Share of all', width: '110px', type: 'number', card: 'detail' },
      ...this.statusColumnDefs(),
      { key: 'success', label: 'Success', width: '100px', type: 'number', card: 'summary' },
      { key: 'capturedAmount', label: 'Captured amount', width: '160px', type: 'number', card: 'summary' },
    ];
    const body = rows.sort((a, b) => b.count - a.count).map(r => ({
      type: r.type || 'Other',
      currency: r.currency || 'N/A',
      transactions: text(r.count),
      share: pct(ratePct(r.count, total)),
      ...this.statusCells(r),
      success: pct(ratePct(r.capturedCount, r.count)),
      capturedAmount: formatMoney(r.capturedAmount, r.currency),
    }));
    const totals = this.data()?.byPaymentType ?? [];
    const captured = sumField(totals, 'capturedCount');
    // Amounts never add across currencies, so the total row carries counts only.
    body.push({
      type: 'All payment types', currency: '-', transactions: text(total), share: '100%',
      ...this.statusCells({ statusCounts: sumStatusCounts(totals) }),
      success: pct(ratePct(captured, total)), capturedAmount: '-',
    });
    return this.view('payment', columns, body);
  });

  // ── Failure Funnel ────────────────────────────────────────────────────────

  readonly failureTable = computed<TableView>(() => {
    const d = this.data();
    const prev = d?.previousFailureReasons ? new Map(d.previousFailureReasons.map(r => [r.message, r.count])) : null;
    const rows = [
      ...(d?.byFailureReason ?? []).map(r => ({ ...r, noReason: false })),
      ...(d?.failedWithoutReason ?? []).map(r => ({
        message: NO_REASON_LABEL, code: null, source: null, step: null, currency: r.currency, count: r.count, amount: r.amount, noReason: true,
      })),
    ].sort((a, b) => b.count - a.count);
    const total = sumField(rows, 'count');

    const vsPrevious = (r: { message: string; count: number; noReason: boolean }): string => {
      if (!prev || r.noReason) return '-';
      const before = prev.get(r.message) ?? 0;
      if (!before) return 'New';
      const change = ((r.count - before) / before) * 100;
      return Math.abs(change) < 0.5 ? 'Flat' : `${change > 0 ? '+' : '-'}${Math.abs(change).toFixed(Math.abs(change) < 10 ? 1 : 0)}%`;
    };

    const columns: TableColumn[] = [
      { key: 'reason', label: 'Reason', width: '320px' },
      { key: 'where', label: 'Where it failed', width: '260px' },
      { key: 'currency', label: 'Currency', width: '100px' },
      { key: 'transactions', label: 'Transactions', width: '120px', type: 'number' },
      { key: 'share', label: 'Share of failures', width: '140px', type: 'number' },
      { key: 'amount', label: 'Amount', width: '150px', type: 'number' },
      ...(prev ? [{ key: 'vsPrevious', label: 'vs previous', width: '120px' } as TableColumn] : []),
    ];
    return this.view('failure', columns, rows.map(r => ({
      reason: r.message || 'Unknown',
      where: r.noReason ? '-' : ([r.code ? `Code ${r.code}` : null, r.source, r.step].filter(Boolean).join(' · ') || '-'),
      currency: r.currency || 'N/A',
      transactions: text(r.count),
      share: pct(ratePct(r.count, total)),
      amount: formatMoney(r.amount, r.currency),
      vsPrevious: vsPrevious(r),
    })));
  });

  // ── From order to payment ─────────────────────────────────────────────────

  readonly journeySteps = computed(() => {
    const j = this.data()?.journey;
    if (!j?.total) return [];
    const captured = j.outcomes.filter(o => o.group === 'captured').reduce((n, o) => n + o.count, 0);
    const step = (n: number, title: string, hint: string, count: number, previous: number, dropLabel: string) => ({
      n, title, hint, count, share: ratePct(count, j.total), drop: n === 1 ? 0 : previous - count, dropLabel,
    });
    return [
      step(1, 'Orders Created', 'Every order in the selected range', j.total, j.total, ''),
      step(2, 'Payment Initiated', 'The customer started paying — an acquirer was assigned', j.started, j.total, 'did not start paying'),
      step(3, 'Sent to Acquirer', 'The payment reached the bank — it has an acquirer transaction id', j.sent, j.started, 'never reached the bank'),
      step(4, 'Captured', 'The bank confirmed — status CAPTURED', captured, j.sent, 'not captured'),
    ];
  });

  readonly journeyNotes = computed(() => {
    const j = this.data()?.journey;
    if (!j?.total) return [];
    const notes: string[] = [];
    if (j.total - j.sent > 0) notes.push(`${formatCount(j.total - j.sent)} of ${formatCount(j.total)} orders never reached the bank (no acquirer transaction id).`);
    const failed = j.outcomes.filter(o => o.group === 'failed');
    const failedTotal = failed.reduce((n, o) => n + o.count, 0);
    if (failedTotal > 0) {
      const rejected = failed.reduce((n, o) => n + o.sent, 0);
      notes.push(`${formatCount(rejected)} of ${formatCount(failedTotal)} failed orders were rejected by the bank; ${formatCount(failedTotal - rejected)} failed before reaching it.`);
    }
    const open = j.outcomes.filter(o => o.group === 'pending' || o.group === 'inProgress').reduce((n, o) => n + o.count, 0);
    if (open > 0) notes.push(`${formatCount(open)} orders are still PENDING or INPROGRESS and may yet change.`);
    return notes;
  });

  readonly journeyTable = computed<TableView>(() => {
    const j = this.data()?.journey;
    const meaning: Record<string, string> = {
      captured: 'Payment collected', refunded: 'Collected, then refunded', partialRefunded: 'Collected, part refunded',
      failed: 'Declined or errored', cancelled: 'Customer left or it expired', created: 'Customer has not paid yet',
      inProgress: 'Still being processed', pending: 'Waiting for the bank', other: 'Other status',
    };
    const columns: TableColumn[] = [
      { key: 'status', label: 'Status', width: '170px', sticky: true },
      { key: 'meaning', label: 'Meaning', width: '220px' },
      { key: 'orders', label: 'Orders', width: '140px', type: 'number' },
      { key: 'initiated', label: 'Payment Initiated', width: '150px', type: 'number' },
      { key: 'sent', label: 'Sent to Acquirer', width: '150px', type: 'number' },
      { key: 'notSent', label: 'Not sent to Acquirer', width: '170px', type: 'number' },
    ];
    if (!j) return this.view('journey', columns, []);
    const body: Record<string, string | number>[] = j.outcomes.map(o => ({
      status: badgeText(o.status),
      meaning: meaning[o.group] ?? meaning['other'],
      orders: `${formatCount(o.count)} (${pct(ratePct(o.count, j.total))})`,
      initiated: `${formatCount(o.started)} (${pct(ratePct(o.started, o.count))})`,
      sent: `${formatCount(o.sent)} (${pct(ratePct(o.sent, o.count))})`,
      notSent: `${formatCount(o.count - o.sent)} (${pct(ratePct(o.count - o.sent, o.count))})`,
    }));
    body.push({
      status: 'Total orders', meaning: '', orders: `${formatCount(j.total)} (100%)`,
      initiated: `${formatCount(j.started)} (${pct(ratePct(j.started, j.total))})`,
      sent: `${formatCount(j.sent)} (${pct(ratePct(j.sent, j.total))})`,
      notSent: `${formatCount(j.total - j.sent)} (${pct(ratePct(j.total - j.sent, j.total))})`,
    });
    return this.view('journey', columns, body);
  });

  // ── Ticket sizes ──────────────────────────────────────────────────────────

  readonly ticketCurrencies = computed(() => {
    const seen = new Set<string>();
    for (const b of this.data()?.ticketBands ?? []) if (/^[A-Z]{3}$/.test(b.currency)) seen.add(b.currency);
    return [...seen].sort();
  });
  readonly ticketCurrency = computed(() => {
    const picked = this.pickedTicketCurrency();
    const all = this.ticketCurrencies();
    return picked && all.includes(picked) ? picked : (all[0] ?? '');
  });
  pickTicketCurrency(currency: string): void { this.pickedTicketCurrency.set(currency); }

  readonly ticket = computed(() => {
    const currency = this.ticketCurrency();
    const bands = [...(this.data()?.ticketBands ?? [])].filter(b => b.currency === currency).sort((a, b) => a.band - b.band);
    if (!currency || !bands.length) return null;

    const total = sumField(bands, 'count');
    const captured = sumField(bands, 'capturedCount');
    const capturedAmount = sumField(bands, 'capturedAmount');
    const biggest = Math.max(...bands.map(b => b.maxAmount));

    // Keep empty bands between the smallest and largest so gaps read as gaps.
    const byBand = new Map(bands.map(b => [b.band, b]));
    const lo = bands[0].band;
    const hi = bands[bands.length - 1].band;
    const filled = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map(band =>
      byBand.get(band) ?? { currency, band, count: 0, capturedCount: 0, failedCount: 0, amount: 0, capturedAmount: 0, maxAmount: 0 });

    let running = 0;
    const median = filled.find(b => (running += b.count) >= total / 2) ?? filled[0];
    const common = filled.reduce((b, c) => (c.count > b.count ? c : b), filled[0]);
    const richest = filled.reduce((b, c) => (c.capturedAmount > b.capturedAmount ? c : b), filled[0]);
    const overall = ratePct(captured, total);
    const weakest = filled
      .filter(b => b.count >= Math.max(5, total * 0.05) && ratePct(b.capturedCount, b.count) <= overall - 10)
      .sort((a, b) => ratePct(a.capturedCount, a.count) - ratePct(b.capturedCount, b.count))[0];

    const takeaway: string[] = [`The most common amount is ${bandLabel(common.band, currency)} (${pct(ratePct(common.count, total))} of payments).`];
    if (richest.band !== common.band && capturedAmount && richest.capturedAmount / capturedAmount >= 0.2) {
      takeaway.push(`Most money comes from ${bandLabel(richest.band, currency)} payments — ${pct(ratePct(richest.capturedAmount, capturedAmount))} of the captured value.`);
    }
    if (weakest) {
      takeaway.push(`${bandLabel(weakest.band, currency)} payments succeed only ${pct(ratePct(weakest.capturedCount, weakest.count))} of the time, against ${pct(overall)} overall.`);
    }

    const columns: TableColumn[] = [
      { key: 'range', label: 'Payment amount', width: '190px', sticky: true },
      { key: 'payments', label: 'Payments', width: '150px', type: 'number' },
      { key: 'captured', label: 'Captured', width: '110px', type: 'number' },
      { key: 'failed', label: 'FAIL', width: '90px', type: 'number' },
      { key: 'other', label: 'Pending / other', width: '130px', type: 'number' },
      { key: 'success', label: 'Success', width: '100px', type: 'number', card: 'summary' },
      { key: 'value', label: 'Captured value', width: '180px', type: 'number' },
    ];
    const rows = filled.map(b => ({
      range: bandLabel(b.band, currency),
      payments: b.count ? `${formatCount(b.count)} (${pct(ratePct(b.count, total))})` : 'No payments',
      captured: text(b.capturedCount),
      failed: text(b.failedCount),
      other: text(b.count - b.capturedCount - b.failedCount),
      success: b.count ? pct(ratePct(b.capturedCount, b.count)) : '-',
      value: b.capturedAmount ? `${formatMoney(b.capturedAmount, currency)} (${pct(ratePct(b.capturedAmount, capturedAmount))})` : '-',
    }));

    return {
      stats: [
        { id: 'average', label: 'Average paid amount', value: formatMoney(captured ? capturedAmount / captured : 0, currency), note: `across ${formatCount(captured)} captured payments` },
        { id: 'typical', label: 'Typical payment', value: bandLabel(median.band, currency), note: 'half of all payments are smaller, half larger' },
        { id: 'largest', label: 'Largest payment', value: formatMoney(biggest, currency), note: 'single highest amount attempted' },
        { id: 'success', label: 'Success rate', value: pct(overall), note: `${formatCount(captured)} of ${formatCount(total)} payments captured` },
      ],
      takeaway,
      table: this.view('ticket', columns, rows),
      topBand: bandLabel(TICKET_TOP_BAND, currency),
    };
  });

  // ── Terminal settlement ───────────────────────────────────────────────────

  readonly terminalCurrencies = computed(() => [...new Set((this.data()?.terminalSettlement ?? []).map(r => r.currency))].sort());
  readonly terminalCurrency = computed(() => {
    const picked = this.pickedTerminalCurrency();
    const all = this.terminalCurrencies();
    return picked && all.includes(picked) ? picked : (all[0] ?? '');
  });
  pickTerminalCurrency(currency: string): void { this.pickedTerminalCurrency.set(currency); }

  readonly terminal = computed(() => {
    const currency = this.terminalCurrency();
    const rows = (this.data()?.terminalSettlement ?? []).filter(r => r.currency === currency);
    if (!currency || !rows.length) return null;

    const byTerminal = new Map<string, { attempted: number; captured: number; amount: number; mix: Map<string, number> }>();
    for (const r of rows) {
      const t = byTerminal.get(r.terminal) ?? { attempted: 0, captured: 0, amount: 0, mix: new Map<string, number>() };
      t.attempted += r.attempted;
      t.captured += r.captured;
      t.amount += r.capturedAmount;
      if (r.captured > 0) t.mix.set(r.method, (t.mix.get(r.method) ?? 0) + r.captured);
      byTerminal.set(r.terminal, t);
    }
    const list = [...byTerminal.entries()].sort((a, b) => b[1].attempted - a[1].attempted);

    const mixText = (mix: Map<string, number>, captured: number): string =>
      [...mix.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${methodLabel(m)} ${pct(ratePct(n, captured))}`).join(' · ') || '-';

    const grandMix = new Map<string, number>();
    let attempted = 0;
    let captured = 0;
    let amount = 0;
    for (const [, t] of list) {
      attempted += t.attempted;
      captured += t.captured;
      amount += t.amount;
      t.mix.forEach((n, m) => grandMix.set(m, (grandMix.get(m) ?? 0) + n));
    }

    const columns: TableColumn[] = [
      { key: 'no', label: '#', width: '60px', card: 'detail' },
      { key: 'terminal', label: 'Terminal', width: '220px', sticky: true, card: 'title' },
      { key: 'attempted', label: 'Attempted', width: '110px', type: 'number' },
      { key: 'captured', label: 'Captured', width: '110px', type: 'number' },
      { key: 'amount', label: `${currency} captured`, width: '170px', type: 'number' },
      { key: 'rate', label: 'Capture rate', width: '120px', type: 'number' },
      { key: 'mix', label: 'Captured payment mix', width: '380px' },
    ];
    const body: Record<string, string | number>[] = list.map(([name, t], i) => ({
      no: String(i + 1), terminal: name, attempted: text(t.attempted), captured: text(t.captured),
      amount: formatMoney(t.amount, currency), rate: `${ratePct(t.captured, t.attempted).toFixed(1)}%`, mix: mixText(t.mix, t.captured),
    }));
    body.push({
      no: '', terminal: `Grand total (${list.length} terminals, ${list.filter(([, t]) => t.attempted > 0).length} active)`,
      attempted: text(attempted), captured: text(captured), amount: formatMoney(amount, currency),
      rate: `${ratePct(captured, attempted).toFixed(1)}%`, mix: mixText(grandMix, captured),
    });

    return {
      table: this.view('terminal', columns, body),
      mix: [...grandMix.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => ({
        method: m, label: methodLabel(m), captured: n, pct: ratePct(n, captured), color: colorForMethod(m),
      })),
    };
  });

  // ── Card networks & types, Card BINs ──────────────────────────────────────

  readonly schemeSummary = computed(() => {
    const rows = this.data()?.byCardScheme ?? [];
    const total = sumField(rows, 'count');
    const captured = sumField(rows, 'capturedCount');
    return { total, captured, rate: ratePct(captured, total), noBin: this.data()?.counts?.['noBinData'] ?? 0 };
  });

  readonly schemeTable = computed<TableView>(() => {
    const rows = [...(this.data()?.byCardScheme ?? [])].sort((a, b) => b.count - a.count);
    const total = sumField(rows, 'count');
    const columns: TableColumn[] = [
      { key: 'network', label: 'Network', width: '160px', sticky: true },
      { key: 'type', label: 'Card type', width: '140px' },
      { key: 'transactions', label: 'Transactions', width: '120px', type: 'number' },
      { key: 'share', label: 'Share of card transactions', width: '190px', type: 'number' },
      ...this.statusColumnDefs(),
      { key: 'success', label: 'Success', width: '100px', type: 'number', card: 'summary' },
    ];
    const captured = sumField(rows, 'capturedCount');
    const body: Record<string, string | number>[] = rows.map(r => ({
      network: (r.scheme || 'Unknown').toUpperCase(), type: r.cardType || 'Unspecified', transactions: text(r.count),
      share: pct(ratePct(r.count, total)), ...this.statusCells(r), success: pct(ratePct(r.capturedCount, r.count)),
    }));
    if (rows.length) {
      body.push({
        network: 'All networks', type: '', transactions: text(total), share: '100%',
        ...this.statusCells({ statusCounts: sumStatusCounts(rows) }), success: pct(ratePct(captured, total)),
      });
    }
    return this.view('scheme', columns, body);
  });

  readonly binSummary = computed(() => {
    const rows = this.data()?.byCardBin ?? [];
    return { bins: new Set(rows.map(r => r.bin)).size, rows: rows.length };
  });

  readonly binTable = computed<TableView>(() => {
    const rows = this.data()?.byCardBin ?? [];
    const columns: TableColumn[] = [
      { key: 'bin', label: 'BIN', width: '110px', sticky: true },
      { key: 'issuer', label: 'Issuer / product', width: '220px' },
      { key: 'network', label: 'Network · type', width: '190px' },
      { key: 'currency', label: 'Currency', width: '100px' },
      { key: 'transactions', label: 'Transactions', width: '120px', type: 'number' },
      ...this.statusColumnDefs(),
      { key: 'success', label: 'Success', width: '100px', type: 'number', card: 'summary' },
      { key: 'amount', label: 'Amount', width: '150px', type: 'number' },
    ];
    return this.view('bin', columns, rows.map(r => ({
      bin: r.bin != null ? String(r.bin) : 'N/A',
      issuer: r.description || '-',
      network: [r.scheme, [r.cardType, r.type].filter(Boolean).join(' · ')].filter(Boolean).join(' — ') || '-',
      currency: r.currency || 'N/A',
      transactions: text(r.count),
      ...this.statusCells(r),
      success: pct(ratePct(r.capturedCount, r.count)),
      amount: formatMoney(r.amount, r.currency),
    })));
  });

  // ── Customer behaviour ────────────────────────────────────────────────────

  readonly customerView = computed(() => {
    const cu = this.data()?.customers;
    const total = cu?.customers ?? 0;
    if (!cu || !total) return null;
    const share = (v: number) => ratePct(v, total);
    const paying = cu.payingCustomers ?? 0;
    const recovered = cu.failedThenPaid ?? 0;
    const lost = cu.onlyFailed ?? 0;
    const hitFailure = cu.withFailure ?? 0;
    const of = (v: number, whole: number) => pct(whole ? (v / whole) * 100 : 0);
    return {
      total,
      withoutEmail: cu.withoutEmail ?? 0,
      kpis: [
        { id: 'unique', label: 'Unique customers', value: formatCount(total), note: `${((cu.transactions ?? 0) / total).toFixed(1)} transactions each on average` },
        { id: 'paid', label: 'Paid successfully', value: of(paying, total), note: `${formatCount(paying)} customers had at least one captured payment` },
        { id: 'back', label: 'Came back', value: of(cu.repeat ?? 0, total), note: `${formatCount(cu.repeat)} customers made more than one transaction` },
        hitFailure
          ? { id: 'recovered', label: 'Recovered after a FAIL', value: of(recovered, hitFailure), note: `${formatCount(recovered)} of ${formatCount(hitFailure)} customers who hit a FAIL still paid` }
          : { id: 'recovered', label: 'Recovered after a FAIL', value: '—', note: 'No customer hit a FAIL' },
      ],
      outcomes: [
        { label: 'Paid first time', detail: 'Captured, never had a FAIL', count: paying - recovered, color: 'var(--pf-chart-1)' },
        { label: 'Paid after a FAIL', detail: 'FAIL at least once, then captured', count: recovered, color: 'var(--pf-chart-2)' },
        { label: 'Only FAIL', detail: 'Tried but never paid — likely lost', count: lost, color: 'var(--pf-amber)' },
        { label: 'No final result', detail: 'Only created, pending or cancelled', count: Math.max(0, total - paying - lost), color: 'var(--pf-line-strong)' },
      ].map(o => ({ ...o, pct: share(o.count) })),
      bands: [
        { label: '1 transaction', count: cu.band1 ?? 0 },
        { label: '2–3 transactions', count: cu.band2to3 ?? 0 },
        { label: '4–9 transactions', count: cu.band4to9 ?? 0 },
        { label: '10+ transactions', count: cu.band10plus ?? 0 },
      ].map(b => ({ ...b, pct: share(b.count) })),
      maxPerCustomer: cu.maxPerCustomer ?? 0,
    };
  });
}
