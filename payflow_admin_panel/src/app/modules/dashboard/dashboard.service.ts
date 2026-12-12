import { Injectable, inject } from '@angular/core';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';

import type {
  PfChartSeries,
  PfChartSlice,
  PfStatFormat,
  PfStatTrend,
  IconName,
} from '../../shared/components';
import {
  Currency,
  DashboardFailureStat,
  DashboardGatewayStat,
  DashboardInterval,
  DashboardMethodStat,
  DashboardOverview,
  DashboardQuery,
  DashboardTimeseriesPoint,
  PAYMENT_METHOD_OPTIONS,
  Payment,
  SelectOption,
} from '../../shared/models';
import { ApiRequestOptions, ApiService } from '../../shared/services';
import {
  formatDateTime,
  formatMoney,
  formatMoneyCompact,
  formatNumber,
  formatPercent,
  humanize,
} from '../../shared/utils';

export type DashboardRangeId = '24h' | '7d' | '30d' | '90d';

export interface DashboardRange {
  id: DashboardRangeId;
  label: string;
  shortLabel: string;
  hours: number;
  interval: DashboardInterval;
}

export const DASHBOARD_RANGES: readonly DashboardRange[] = [
  { id: '24h', label: 'Last 24 hours', shortLabel: '24h', hours: 24, interval: 'hour' },
  { id: '7d', label: 'Last 7 days', shortLabel: '7d', hours: 24 * 7, interval: 'day' },
  { id: '30d', label: 'Last 30 days', shortLabel: '30d', hours: 24 * 30, interval: 'day' },
  { id: '90d', label: 'Last 90 days', shortLabel: '90d', hours: 24 * 90, interval: 'day' },
];

export const DASHBOARD_CURRENCY_OPTIONS: SelectOption[] = [
  { value: 'INR', label: 'INR' },
  { value: 'USD', label: 'USD' },
  { value: 'AED', label: 'AED' },
];

/** One section's data, or the message of why it could not be loaded. */
export interface Section<T> {
  data: T | null;
  error: string | null;
}

export interface DashboardData {
  overview: Section<DashboardOverview>;
  timeseries: Section<DashboardTimeseriesPoint[]>;
  gateways: Section<DashboardGatewayStat[]>;
  methods: Section<DashboardMethodStat[]>;
  failures: Section<DashboardFailureStat[]>;
  recent: Section<Payment[]>;
}

export interface KpiTile {
  id: string;
  label: string;
  value: number | string | null;
  format: PfStatFormat;
  compact: boolean;
  icon: IconName;
  tone: 'primary' | 'success' | 'warning' | 'navy' | 'neutral';
  hint: string;
  trend: PfStatTrend | null;
  link: string | readonly (string | number)[] | null;
}

export interface TrendChart {
  categories: string[];
  volume: PfChartSeries[];
  counts: PfChartSeries[];
  hasData: boolean;
}

/** Row of the gateway performance table. `id` = gateway code. */
export interface GatewayPerformanceRow extends DashboardGatewayStat {
  id: string;
  /** 0-1, from the API or derived from the payments when the API omits it. */
  share: number;
  /** 0-1 or null when the API does not report it. */
  fallback: number | null;
}

const RECENT_PAYMENTS = 8;

/**
 * Dashboard data (CONTRACT 13.14) for a range and currency, and its mapping to KPI tiles,
 * chart series and table rows. Every section loads independently: one failing endpoint
 * leaves the others on screen.
 */
@Injectable({ providedIn: 'root' })
export class DashboardService {
  private readonly api = inject(ApiService);

  /** The `from` / `to` window of a range ending now. */
  windowFor(range: DashboardRange, now: Date = new Date()): { from: string; to: string } {
    return {
      from: new Date(now.getTime() - range.hours * 60 * 60 * 1000).toISOString(),
      to: now.toISOString(),
    };
  }

  load(range: DashboardRange, currency: Currency): Observable<DashboardData> {
    const query: DashboardQuery = { ...this.windowFor(range), currency };
    const options: ApiRequestOptions = { skipErrorToast: true };
    return forkJoin({
      overview: this.section(this.api.get<DashboardOverview>('dashboard/overview', query, options)),
      timeseries: this.section(
        this.api.get<DashboardTimeseriesPoint[]>(
          'dashboard/timeseries',
          { ...query, interval: range.interval },
          options,
        ),
      ),
      gateways: this.section(
        this.api.get<DashboardGatewayStat[]>('dashboard/gateways', query, options),
      ),
      methods: this.section(
        this.api.get<DashboardMethodStat[]>('dashboard/methods', query, options),
      ),
      failures: this.section(
        this.api.get<DashboardFailureStat[]>('dashboard/failures', query, options),
      ),
      recent: this.section(
        this.api.get<Payment[]>(
          'payments',
          { page: 1, limit: RECENT_PAYMENTS, sort: '-createdAt', currency },
          options,
        ),
      ),
    });
  }

  private section<T>(request: Observable<{ data: T }>): Observable<Section<T>> {
    return request.pipe(
      map((response) => ({ data: response.data, error: null })),
      catchError((error: unknown) =>
        of<Section<T>>({ data: null, error: ApiService.toApiError(error).message }),
      ),
    );
  }

  // ── KPI tiles ─────────────────────────────────────────────────────────────

  kpis(
    overview: DashboardOverview | null,
    range: DashboardRange,
    canSeeLedger: boolean,
  ): KpiTile[] {
    const o = overview;
    const currency = o?.currency ?? 'INR';
    const fees = o ? o.fees.gatewayFee + o.fees.platformFee : null;
    const fallbackPayments = o?.routing.fallbackPayments ?? 0;
    const rangeText = range.label.toLowerCase();
    return [
      {
        id: 'volume',
        label: 'Captured volume',
        value: o?.volume.capturedAmount ?? null,
        format: 'money',
        compact: true,
        icon: 'trending-up',
        tone: 'primary',
        hint: o
          ? `Net ${formatMoneyCompact(o.volume.netAmount, currency)} after refunds | avg ticket ${formatMoney(o.volume.averageTicket, currency)}`
          : rangeText,
        trend: null,
        link: '/transactions',
      },
      {
        id: 'payments',
        label: 'Payments',
        value: o?.payments.total ?? null,
        format: 'number',
        compact: false,
        icon: 'payments',
        tone: 'navy',
        hint: o
          ? `${formatNumber(o.payments.captured)} captured | ${formatNumber(o.payments.failed)} failed | ${formatNumber(o.payments.pending)} pending`
          : rangeText,
        trend: null,
        link: '/transactions',
      },
      {
        id: 'success',
        label: 'Success rate',
        value: o?.payments.successRate ?? null,
        format: 'percent',
        compact: false,
        icon: 'check-circle',
        tone: o && o.payments.total > 0 && o.payments.successRate < 0.8 ? 'warning' : 'success',
        hint: o
          ? `${formatNumber(o.payments.captured + o.payments.authorized)} of ${formatNumber(Math.max(0, o.payments.total - o.payments.pending))} resolved payments`
          : rangeText,
        trend: null,
        link: null,
      },
      {
        id: 'fees',
        label: 'Fees',
        value: fees,
        format: 'money',
        compact: true,
        icon: 'percent',
        tone: 'neutral',
        hint: o
          ? `Gateway ${formatMoneyCompact(o.fees.gatewayFee, currency)} | Platform ${formatMoneyCompact(o.fees.platformFee, currency)}`
          : rangeText,
        trend: null,
        link: null,
      },
      {
        id: 'refunds',
        label: 'Refunds',
        value: o?.volume.refundedAmount ?? null,
        format: 'money',
        compact: true,
        icon: 'refund',
        tone: 'neutral',
        hint: o
          ? `${formatNumber(o.refunds.total)} refunds | ${formatNumber(o.refunds.pending)} pending | ${formatNumber(o.refunds.failed)} failed`
          : rangeText,
        trend: null,
        link: '/refunds',
      },
      {
        id: 'balance',
        label: 'Merchant balance',
        value: o?.balance.merchantPayable ?? null,
        format: 'money',
        compact: true,
        icon: 'wallet',
        tone: 'primary',
        hint: 'Payable to the merchant now (ledger)',
        trend: null,
        link: canSeeLedger ? '/ledger' : null,
      },
      {
        id: 'fallback',
        label: 'Fallback recoveries',
        value: o
          ? `${formatNumber(o.routing.fallbackRecovered)} / ${formatNumber(fallbackPayments)}`
          : null,
        format: 'text',
        compact: false,
        icon: 'routing',
        tone: 'success',
        hint: o
          ? `Payments saved by a second gateway | ${o.routing.averageAttempts.toFixed(2)} attempts per payment`
          : rangeText,
        trend:
          o && fallbackPayments > 0
            ? {
                direction: 'up',
                label: `${formatPercent(o.routing.fallbackRecovered / fallbackPayments)} recovered`,
                positive: true,
              }
            : null,
        link: null,
      },
    ];
  }

  // ── Trend ───────────────────────────────────────────────────────────────

  trend(
    points: readonly DashboardTimeseriesPoint[] | null,
    interval: DashboardInterval,
  ): TrendChart {
    const rows = points ?? [];
    const format = interval === 'hour' ? 'HH:mm' : 'dd MMM';
    return {
      categories: rows.map((point) => formatDateTime(point.bucketStart, format)),
      volume: [
        {
          name: 'Captured volume',
          data: rows.map((point) => point.capturedAmount),
          color: '--chart_color_1',
        },
        {
          name: 'Refunded',
          data: rows.map((point) => point.refundedAmount),
          color: '--chart_color_3',
        },
        {
          name: 'Success rate',
          data: rows.map((point) => (point.payments > 0 ? point.successRate : null)),
          color: '--chart_color_2',
          secondaryAxis: true,
        },
      ],
      counts: [
        {
          name: 'Captured',
          data: rows.map((point) => point.captured),
          color: '--chart_color_2',
          stack: 'payments',
        },
        {
          name: 'Failed',
          data: rows.map((point) => point.failed),
          color: '--chart_color_3',
          stack: 'payments',
        },
        {
          name: 'Other',
          data: rows.map((point) => Math.max(0, point.payments - point.captured - point.failed)),
          color: '--chart_color_4',
          stack: 'payments',
        },
      ],
      hasData: rows.some((point) => point.payments > 0 || point.refundedAmount > 0),
    };
  }

  // ── Gateways ────────────────────────────────────────────────────────────

  gatewayRows(stats: readonly DashboardGatewayStat[] | null): GatewayPerformanceRow[] {
    const rows = stats ?? [];
    const totalPayments = rows.reduce((sum, row) => sum + row.payments, 0);
    return rows.map((row) => ({
      ...row,
      id: row.gatewayCode,
      share: row.trafficShare ?? (totalPayments > 0 ? row.payments / totalPayments : 0),
      fallback: row.fallbackRate ?? null,
    }));
  }

  gatewaySuccessSeries(rows: readonly GatewayPerformanceRow[]): PfChartSeries[] {
    return [
      {
        name: 'Success rate',
        data: rows.map((row) => (row.payments > 0 ? row.successRate : null)),
      },
    ];
  }

  // ── Status mix and methods ──────────────────────────────────────────────

  statusSlices(overview: DashboardOverview | null): PfChartSlice[] {
    if (!overview) {
      return [];
    }
    const p = overview.payments;
    const slices: PfChartSlice[] = [
      { name: 'Captured', value: p.captured, color: '--chart_color_2' },
      { name: 'Authorized', value: p.authorized, color: '--chart_color_1' },
      { name: 'Pending', value: p.pending, color: '--chart_color_4' },
      { name: 'Failed', value: p.failed, color: '--chart_color_3' },
      { name: 'Cancelled', value: p.cancelled, color: '--chart_color_5' },
    ];
    return slices.filter((slice) => slice.value > 0);
  }

  methodLabel(method: string): string {
    return (
      PAYMENT_METHOD_OPTIONS.find((option) => option.value === method)?.label ?? humanize(method)
    );
  }

  methodCategories(methods: readonly DashboardMethodStat[] | null): string[] {
    return (methods ?? []).map((row) => this.methodLabel(row.method));
  }

  methodSeries(methods: readonly DashboardMethodStat[] | null): PfChartSeries[] {
    const rows = methods ?? [];
    return [
      { name: 'Payments', data: rows.map((row) => row.payments), color: '--chart_color_1' },
      { name: 'Captured', data: rows.map((row) => row.captured), color: '--chart_color_2' },
    ];
  }

  failureLabel(code: string): string {
    return humanize(code);
  }
}
