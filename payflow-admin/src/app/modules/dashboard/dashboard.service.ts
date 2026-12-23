import { Injectable, inject } from '@angular/core';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';

import {
  CURRENCIES,
  Currency,
  DashboardFailureStat,
  DashboardGatewayStat,
  DashboardMethodStat,
  DashboardOverview,
  DashboardTimeseriesPoint,
  SelectOption,
} from '../../shared/models';
import { ApiRequestOptions, ApiService } from '../../shared/services';
import { rangeDays, toApiRange } from '../../shared/utils';
import {
  DAY_MS,
  HOUR_MS,
  NO_REASON_LABEL,
  UNKNOWN_FAILURE_CODE,
  comparisonPhrase,
  compactCount,
  count,
  countOf,
  countDelta,
  dayLabel,
  dayShortLabel,
  failureReason,
  istDayKey,
  istDayStart,
  istTime,
  methodColor,
  methodLabel,
  pct,
  previousPeriodLabel,
  rateDelta,
  ratioOf,
} from './dashboard-format.util';
import {
  AcquirerCurrencyRow,
  AcquirerRow,
  AcquirerTableRow,
  AcquirerTotals,
  CoverageItem,
  CurrencyRow,
  DashboardData,
  DashboardPeriod,
  DashboardRequest,
  DashboardView,
  FailureRow,
  GlanceTile,
  Insight,
  PaymentTypeRow,
  PaymentView,
  Section,
  TrendPoint,
  TrendView,
} from './dashboard.models';

/** The longest window the dashboard endpoints accept. */
export const MAX_RANGE_DAYS = 92;

/** Below this success rate the at-a-glance tile shows the warning dot instead of the good one. */
export const GLANCE_SUCCESS_WARN_BELOW = 0.8;

export const DASHBOARD_CURRENCY_OPTIONS: SelectOption<Currency>[] = CURRENCIES.map((currency) => ({
  value: currency,
  label: currency,
}));

/** Plain-language "what does this mean" of each section title. */
export const SECTION_HELP = {
  insights:
    'Automatic highlights from the numbers below — the things most worth a look first. Click one to jump to its section.',
  trend:
    'How many transactions came in over time, split into captured, failed and other (pending, authorized, cancelled). One bar per hour when a single day is selected, otherwise one bar per day.',
  currency:
    'One row per currency. Amounts are never added across currencies. Captured = money actually collected; net = captured minus refunds.',
  acquirer:
    'Acquirers (the banks/processors that handle the payment), ranked by transactions. Click a row to see its currencies; the arrow opens its transactions.',
  payment:
    'Transactions by payment type (card, UPI, netbanking, wallet), with success rate and captured amount.',
  failure:
    'Why transactions failed, most frequent first. Code is the failure code stored on the payment. Failed transactions with no reason stored appear as "No reason recorded" (grey), so every failure is counted.',
} as const;

/** Plain-language KPI definitions of the at-a-glance strip. */
export const KPI_HELP: Readonly<Record<string, string>> = {
  Transactions: 'Every transaction started in the selected range, in any status.',
  'Success rate':
    'Captured or authorized ÷ resolved payments (pending excluded). Arrows compare with the previous period of the same length — if the range includes today, both are cut at the current time.',
};

/** Filters of one load, before the API window is derived. */
export interface DashboardFilterInput {
  fromDay: string;
  toDay: string;
  currency: Currency;
  merchantId: string | null;
  merchantName: string | null;
}

export type AcquirerCurrenciesState = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Dashboard data (CONTRACT 13.14) for a date range, currency and (staff) merchant, and the
 * pure mapping of the responses to what the page shows. Every endpoint loads independently:
 * one failing call leaves the other sections on screen.
 */
@Injectable({ providedIn: 'root' })
export class DashboardService {
  private readonly api = inject(ApiService);

  // ── Request ─────────────────────────────────────────────────────────────

  /** Inline validation message of the date filters, or null when they can be loaded. */
  validate(fromDay: string, toDay: string, now: Date = new Date()): string | null {
    const days = rangeDays(fromDay, toDay);
    if (days === null) {
      return 'Please select both a From and a To date.';
    }
    if (days < 1) {
      return 'From date cannot be after To date.';
    }
    if (days > MAX_RANGE_DAYS) {
      return `The date range can cover at most ${MAX_RANGE_DAYS} days.`;
    }
    const window = toApiRange(fromDay, toDay, now);
    if (!window || Date.parse(window.from) >= Date.parse(window.to)) {
      return 'From date cannot be in the future.';
    }
    return null;
  }

  /** Filters -> request (API window and the comparison period). Null when invalid. */
  buildRequest(input: DashboardFilterInput, now: Date = new Date()): DashboardRequest | null {
    if (this.validate(input.fromDay, input.toDay, now)) {
      return null;
    }
    const window = toApiRange(input.fromDay, input.toDay, now);
    if (!window) {
      return null;
    }
    return {
      ...input,
      from: window.from,
      to: window.to,
      previous: this.previousPeriod(input.fromDay, input.toDay, window.from, window.to),
    };
  }

  /**
   * The period of the same calendar length right before the range. When the range includes
   * today (its end is cut at now) both ends move back by that length, so today is compared
   * with the same time yesterday.
   */
  previousPeriod(fromDay: string, toDay: string, from: string, to: string): DashboardPeriod {
    const length = (rangeDays(fromDay, toDay) ?? 1) * DAY_MS;
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    return {
      from: new Date(fromMs - length).toISOString(),
      to: new Date(toMs - length).toISOString(),
      partial: toMs < fromMs + length,
    };
  }

  // ── Calls ───────────────────────────────────────────────────────────────

  load(request: DashboardRequest): Observable<DashboardData> {
    const query = this.query(request, request.currency);
    const options = this.options();
    return forkJoin({
      overview: this.section(this.api.get<DashboardOverview>('dashboard/overview', query, options)),
      previous: this.section(
        this.api.get<DashboardOverview>(
          'dashboard/overview',
          { ...query, from: request.previous.from, to: request.previous.to },
          options,
        ),
      ),
      // Hourly buckets, folded into IST days for multi-day ranges (92 days = 2,208 buckets).
      timeseries: this.section(
        this.api.get<DashboardTimeseriesPoint[]>(
          'dashboard/timeseries',
          { ...query, interval: 'hour' },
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
      perCurrency: this.section(
        forkJoin(
          CURRENCIES.map((currency) =>
            this.api.get<DashboardOverview>(
              'dashboard/overview',
              this.query(request, currency),
              options,
            ),
          ),
        ).pipe(
          map((responses) => ({
            data: responses
              .map((response) => response.data)
              .filter((overview): overview is DashboardOverview => !!overview),
          })),
        ),
      ),
    });
  }

  /** Per-currency figures of every acquirer (Acquirer summary sub-rows), by gateway code. */
  loadAcquirerCurrencies(
    request: DashboardRequest,
  ): Observable<Map<string, AcquirerCurrencyRow[]>> {
    const options = this.options();
    return forkJoin(
      CURRENCIES.map((currency) =>
        this.api
          .get<DashboardGatewayStat[]>('dashboard/gateways', this.query(request, currency), options)
          .pipe(map((response) => ({ currency, stats: response.data ?? [] }))),
      ),
    ).pipe(map((perCurrency) => this.acquirerCurrencies(perCurrency)));
  }

  acquirerCurrencies(
    perCurrency: readonly { currency: Currency; stats: readonly DashboardGatewayStat[] }[],
  ): Map<string, AcquirerCurrencyRow[]> {
    const byCode = new Map<string, AcquirerCurrencyRow[]>();
    for (const { currency, stats } of perCurrency) {
      for (const stat of stats) {
        if (stat.payments <= 0) {
          continue;
        }
        const rows = byCode.get(stat.gatewayCode) ?? [];
        rows.push({
          currency,
          payments: stat.payments,
          share: 0,
          captured: stat.captured,
          failed: stat.failed,
          successRate: stat.successRate,
          capturedAmount: stat.capturedAmount,
        });
        byCode.set(stat.gatewayCode, rows);
      }
    }
    for (const [code, rows] of byCode) {
      const total = rows.reduce((sum, row) => sum + row.payments, 0);
      byCode.set(
        code,
        rows
          .map((row) => ({ ...row, share: ratioOf(row.payments, total) }))
          .sort((a, b) => b.payments - a.payments),
      );
    }
    return byCode;
  }

  private query(request: DashboardRequest, currency: Currency): Record<string, string> {
    const query: Record<string, string> = { from: request.from, to: request.to, currency };
    if (request.merchantId) {
      query['merchantId'] = request.merchantId;
    }
    return query;
  }

  /**
   * The page renders its own errors, and the merchant comes from the dashboard filter (the
   * top bar's X-Merchant-Id header would otherwise win over `merchantId`).
   */
  private options(): ApiRequestOptions {
    return { skipErrorToast: true, skipMerchantScope: true };
  }

  private section<T>(request: Observable<{ data: T }>): Observable<Section<T>> {
    return request.pipe(
      map((response) => ({ data: response.data ?? null, error: null })),
      catchError((error: unknown) =>
        of<Section<T>>({ data: null, error: ApiService.toApiError(error).message }),
      ),
    );
  }

  // ── View ────────────────────────────────────────────────────────────────

  /** Everything the page shows, built once per response. */
  buildView(data: DashboardData, request: DashboardRequest): DashboardView {
    const overview = data.overview.data;
    const previous = data.previous.data;
    const trend = data.timeseries.data ? this.trend(data.timeseries.data, request) : null;
    const acquirers = this.acquirerRows(data.gateways.data ?? [], request.currency);
    const sections: Section<unknown>[] = Object.values(data);
    return {
      allFailed: sections.every((section) => section.data === null && section.error !== null),
      empty: !!overview && overview.payments.total === 0,
      glance: overview ? this.glance(overview, previous, request) : [],
      coverage: this.coverage(data),
      insights: overview
        ? this.insights({
            overview,
            previous,
            failures: data.failures.data ?? [],
            gateways: data.gateways.data ?? [],
            trend,
            request,
          })
        : [],
      trend,
      currencyRows: this.currencyRows(data.perCurrency.data ?? []),
      acquirers,
      acquirerTotals: this.acquirerTotals(acquirers),
      payment: data.methods.data
        ? this.paymentView(data.methods.data, request.currency, overview)
        : null,
      failures: this.failureRows(data.failures.data ?? []),
      errors: {
        glance: data.overview.error,
        trend: data.timeseries.error,
        currency: data.perCurrency.error,
        acquirer: data.gateways.error,
        payment: data.methods.error,
        failure: data.failures.error,
      },
    };
  }

  /** At a glance: Transactions, Success rate and the five status counts. */
  glance(
    overview: DashboardOverview,
    previous: DashboardOverview | null,
    request: DashboardRequest,
  ): GlanceTile[] {
    const p = overview.payments;
    const prev = previous?.payments ?? null;
    const label = previousPeriodLabel(
      request.previous.from,
      request.previous.to,
      request.previous.partial,
    );
    const tile = (
      name: string,
      value: number,
      tone: GlanceTile['tone'],
      delta: GlanceTile['delta'],
    ): GlanceTile => ({
      label: name,
      value: compactCount(value),
      full: count(value),
      tone,
      help: KPI_HELP[name] ?? null,
      delta,
    });
    return [
      tile('Transactions', p.total, null, countDelta(p.total, prev?.total ?? null, null, label)),
      {
        label: 'Success rate',
        value: pct(p.successRate),
        full: `${(p.successRate * 100).toFixed(2)}%`,
        tone: !p.total ? null : p.successRate < GLANCE_SUCCESS_WARN_BELOW ? 'warning' : 'good',
        help: KPI_HELP['Success rate'],
        delta: prev ? rateDelta(p.successRate, prev.successRate, prev.total, label) : null,
      },
      tile(
        'CAPTURED',
        p.captured,
        p.captured ? 'good' : null,
        countDelta(p.captured, prev?.captured ?? null, true, label),
      ),
      tile('AUTHORIZED', p.authorized, null, null),
      tile('PENDING', p.pending, null, null),
      tile('FAILED', p.failed, p.failed ? 'warning' : null, null),
      tile('CANCELLED', p.cancelled, null, null),
    ];
  }

  coverage(data: DashboardData): CoverageItem[] {
    const currencies = (data.perCurrency.data ?? []).filter((row) => row.payments.total > 0).length;
    const acquirers = (data.gateways.data ?? []).filter((row) => row.payments > 0).length;
    const methods = (data.methods.data ?? []).filter((row) => row.payments > 0).length;
    return [
      { label: currencies === 1 ? 'currency' : 'currencies', value: count(currencies) },
      { label: acquirers === 1 ? 'acquirer' : 'acquirers', value: count(acquirers) },
      { label: methods === 1 ? 'payment type' : 'payment types', value: count(methods) },
    ];
  }

  // ── Trend ───────────────────────────────────────────────────────────────

  /**
   * Hourly buckets for a single day, IST days otherwise. The API truncates buckets on UTC
   * hours (IST is UTC+05:30), so an hourly bucket is labelled with its IST start clamped to
   * the range ('00:00', then '00:30', '01:30' ...). For days, each bucket is first clamped to
   * the range and goes to the IST day of its midpoint, so the bucket across IST midnight counts
   * for the new day. The end is clamped only where the range ends on an IST midnight (a past
   * day): there the last bucket stays on the range's last day. A range cut at now keeps the
   * bucket whole, so the first minutes after midnight count for today.
   */
  trend(points: readonly DashboardTimeseriesPoint[], request: DashboardRequest): TrendView {
    const fromMs = Date.parse(request.from);
    const toMs = Date.parse(request.to);
    if (rangeDays(request.fromDay, request.toDay) === 1) {
      return {
        granularity: 'hour',
        points: points
          .map((point) => {
            const bucketMs = Date.parse(point.bucketStart);
            return {
              point,
              start: Math.max(bucketMs, fromMs),
              end: Math.min(bucketMs + HOUR_MS, toMs),
            };
          })
          .filter(({ start, end }) => start < end)
          .map(({ point, start, end }) =>
            this.trendPoint(
              point.bucketStart,
              istTime(start),
              `${istTime(start)}–${istTime(end)}`,
              point,
            ),
          ),
      };
    }
    const byDay = new Map<string, DashboardTimeseriesPoint[]>();
    // A range cut at now (today) does not end on an IST midnight.
    const endsAtMidnight = istDayStart(istDayKey(toMs)) === toMs;
    for (const point of points) {
      // Buckets are UTC hours (IST :30 to :30). Clamp to the range before taking the midpoint,
      // so the last bucket (e.g. 23:30-00:30 IST, cut at midnight) stays on the range's last day
      // instead of adding a day after it.
      const bucketMs = Date.parse(point.bucketStart);
      const start = Math.max(bucketMs, fromMs);
      const end = Math.min(bucketMs + HOUR_MS, toMs);
      if (start >= end) {
        continue;
      }
      const midEnd = endsAtMidnight ? end : bucketMs + HOUR_MS;
      const day = istDayKey(start + (midEnd - start) / 2);
      byDay.set(day, [...(byDay.get(day) ?? []), point]);
    }
    // Every IST day of the range up to now, including quiet ones.
    const days = new Set<string>();
    const lastDay = istDayKey(toMs - 1);
    for (
      let dayMs = istDayStart(request.fromDay);
      istDayKey(dayMs) <= lastDay && days.size <= MAX_RANGE_DAYS;
      dayMs += DAY_MS
    ) {
      days.add(istDayKey(dayMs));
    }
    byDay.forEach((_, day) => days.add(day));
    return {
      granularity: 'day',
      points: [...days].sort().map((day) => {
        const bucket = byDay.get(day) ?? [];
        const sum = (field: 'payments' | 'captured' | 'failed'): number =>
          bucket.reduce((total, point) => total + point[field], 0);
        return this.trendPoint(day, dayShortLabel(day), dayLabel(day), {
          payments: sum('payments'),
          captured: sum('captured'),
          failed: sum('failed'),
        });
      }),
    };
  }

  private trendPoint(
    key: string,
    label: string,
    fullLabel: string,
    counts: { payments: number; captured: number; failed: number },
  ): TrendPoint {
    return {
      key,
      label,
      fullLabel,
      count: counts.payments,
      captured: counts.captured,
      failed: counts.failed,
      other: Math.max(counts.payments - counts.captured - counts.failed, 0),
    };
  }

  /** '<n> transactions · <pct> success · Peak <bucket> (<n>)' - the trend export note. */
  trendNote(trend: TrendView | null): string {
    const points = trend?.points ?? [];
    const peak = this.peak(points);
    if (!peak) {
      return '';
    }
    const total = points.reduce((sum, point) => sum + point.count, 0);
    const captured = points.reduce((sum, point) => sum + point.captured, 0);
    return `${countOf(total, 'transaction')} · ${pct(ratioOf(captured, total))} success · Peak ${peak.fullLabel} (${count(peak.count)})`;
  }

  /** The busiest bucket (the first one on a tie), or null without any transaction. */
  peak(points: readonly TrendPoint[]): TrendPoint | null {
    let best: TrendPoint | null = null;
    for (const point of points) {
      if (point.count > 0 && (!best || point.count > best.count)) {
        best = point;
      }
    }
    return best;
  }

  // ── Tables ──────────────────────────────────────────────────────────────

  currencyRows(overviews: readonly DashboardOverview[]): CurrencyRow[] {
    return overviews
      .filter((overview) => overview.payments.total > 0)
      .map((overview) => ({
        currency: overview.currency,
        total: overview.payments.total,
        captured: overview.payments.captured,
        authorized: overview.payments.authorized,
        pending: overview.payments.pending,
        failed: overview.payments.failed,
        cancelled: overview.payments.cancelled,
        successRate: overview.payments.successRate,
        capturedAmount: overview.volume.capturedAmount,
        refundedAmount: overview.volume.refundedAmount,
        averageTicket: overview.volume.averageTicket,
        netAmount: overview.volume.netAmount,
        fees: overview.fees.gatewayFee + overview.fees.platformFee,
      }));
  }

  /** Acquirers ranked by transactions (configured acquirers without traffic last). */
  acquirerRows(stats: readonly DashboardGatewayStat[], currency: Currency): AcquirerRow[] {
    const total = stats.reduce((sum, stat) => sum + stat.payments, 0);
    return stats
      .map((stat) => ({
        code: stat.gatewayCode,
        name: stat.name || stat.gatewayCode,
        currency,
        payments: stat.payments,
        share: ratioOf(stat.payments, total),
        captured: stat.captured,
        failed: stat.failed,
        successRate: stat.successRate,
        capturedAmount: stat.capturedAmount,
        healthStatus: stat.healthStatus,
        circuitState: stat.circuitState,
        avgLatencyMs: stat.avgLatencyMs,
      }))
      .sort((a, b) => b.payments - a.payments || a.name.localeCompare(b.name));
  }

  acquirerTotals(rows: readonly AcquirerRow[]): AcquirerTotals {
    const total = rows.reduce((sum, row) => sum + row.payments, 0);
    const weighted = rows.reduce((sum, row) => sum + row.successRate * row.payments, 0);
    return {
      entities: rows.length,
      total,
      captured: rows.reduce((sum, row) => sum + row.captured, 0),
      successRate: ratioOf(weighted, total),
    };
  }

  /**
   * Acquirer table rows: each acquirer, followed by its currencies when expanded (or a
   * loading / error line while they are not known).
   */
  acquirerTableRows(
    acquirers: readonly AcquirerRow[],
    expanded: ReadonlySet<string>,
    currencies: ReadonlyMap<string, AcquirerCurrencyRow[]> | null,
    currenciesState: AcquirerCurrenciesState,
  ): AcquirerTableRow[] {
    const rows: AcquirerTableRow[] = [];
    for (const acquirer of acquirers) {
      const open = expanded.has(acquirer.code);
      rows.push({
        key: acquirer.code,
        kind: 'acquirer',
        code: acquirer.code,
        name: acquirer.name,
        label: acquirer.name,
        currency: acquirer.currency,
        payments: acquirer.payments,
        share: acquirer.share,
        shareText: pct(acquirer.share),
        captured: acquirer.captured,
        failed: acquirer.failed,
        successRate: acquirer.successRate,
        capturedAmount: acquirer.capturedAmount,
        healthStatus: acquirer.healthStatus,
        circuitState: acquirer.circuitState,
        avgLatencyMs: acquirer.avgLatencyMs,
        expanded: open,
      });
      if (open) {
        rows.push(...this.acquirerSubRows(acquirer, currencies, currenciesState));
      }
    }
    return rows;
  }

  private acquirerSubRows(
    acquirer: AcquirerRow,
    currencies: ReadonlyMap<string, AcquirerCurrencyRow[]> | null,
    state: AcquirerCurrenciesState,
  ): AcquirerTableRow[] {
    const blank = (
      key: string,
      kind: AcquirerTableRow['kind'],
      label: string,
    ): AcquirerTableRow => ({
      key: `${acquirer.code}:${key}`,
      kind,
      code: acquirer.code,
      name: acquirer.name,
      label,
      currency: acquirer.currency,
      payments: null,
      share: null,
      shareText: '',
      captured: null,
      failed: null,
      successRate: null,
      capturedAmount: null,
      healthStatus: null,
      circuitState: null,
      avgLatencyMs: null,
      expanded: false,
    });
    if (state === 'error') {
      return [blank('error', 'error', 'Currencies could not be loaded.')];
    }
    if (state !== 'ready' || !currencies) {
      return [blank('loading', 'loading', 'Loading currencies…')];
    }
    const subRows = currencies.get(acquirer.code) ?? [];
    if (!subRows.length) {
      return [blank('none', 'loading', 'No transactions in any currency.')];
    }
    return subRows.map((sub) => ({
      ...blank(sub.currency, 'currency', sub.currency),
      currency: sub.currency,
      payments: sub.payments,
      share: sub.share,
      shareText: `${pct(sub.share)} of ${acquirer.name}`,
      captured: sub.captured,
      failed: sub.failed,
      successRate: sub.successRate,
      capturedAmount: sub.capturedAmount,
    }));
  }

  /** Payment type section; the overall success rate is the overview's (same scope). */
  paymentView(
    methods: readonly DashboardMethodStat[],
    currency: Currency,
    overview: DashboardOverview | null,
  ): PaymentView | null {
    const active = methods.filter((row) => row.payments > 0);
    if (!active.length) {
      return null;
    }
    const total = active.reduce((sum, row) => sum + row.payments, 0);
    const captured = active.reduce((sum, row) => sum + row.captured, 0);
    const successRate = overview ? overview.payments.successRate : null;
    const types: PaymentTypeRow[] = [...active]
      .sort((a, b) => b.payments - a.payments)
      .map((row) => ({
        key: row.method,
        method: row.method,
        label: methodLabel(row.method),
        color: methodColor(row.method),
        currency,
        payments: row.payments,
        share: ratioOf(row.payments, total),
        captured: row.captured,
        successRate: row.successRate,
        capturedAmount: row.capturedAmount,
        total: false,
      }));
    return {
      total,
      captured,
      successRate,
      capturedMix: active
        .filter((row) => row.captured > 0)
        .sort((a, b) => b.captured - a.captured)
        .map((row) => ({
          method: row.method,
          label: methodLabel(row.method),
          color: methodColor(row.method),
          captured: row.captured,
          share: ratioOf(row.captured, captured),
        })),
      types,
      footer: {
        key: '__all__',
        method: null,
        label: 'All payment types',
        color: '--color_neutral',
        currency,
        payments: total,
        share: 1,
        captured,
        successRate,
        capturedAmount: null,
        total: true,
      },
    };
  }

  failureRows(failures: readonly DashboardFailureStat[]): FailureRow[] {
    return [...failures]
      .sort((a, b) => b.count - a.count)
      .map((row) => {
        const code = row.code || UNKNOWN_FAILURE_CODE;
        return {
          key: code,
          code,
          reason: failureReason(code),
          count: row.count,
          share: row.share,
          noReason: code === UNKNOWN_FAILURE_CODE,
        };
      });
  }

  // ── Key insights ────────────────────────────────────────────────────────

  insights(input: {
    overview: DashboardOverview;
    previous: DashboardOverview | null;
    failures: readonly DashboardFailureStat[];
    gateways: readonly DashboardGatewayStat[];
    trend: TrendView | null;
    request: DashboardRequest;
  }): Insight[] {
    if (!input.overview.payments.total) {
      return [];
    }
    return [
      ...this.comparisonInsights(input.overview, input.previous, input.request),
      ...this.failureInsights(input.failures, input.overview),
      ...this.acquirerInsights(input.gateways, input.overview),
      ...this.peakInsights(input.trend),
    ];
  }

  /** Success rate and volume vs the previous period. */
  private comparisonInsights(
    overview: DashboardOverview,
    previous: DashboardOverview | null,
    request: DashboardRequest,
  ): Insight[] {
    if (!previous) {
      return [];
    }
    if (!previous.payments.total) {
      return [
        {
          tone: 'info',
          icon: 'info',
          title: 'No previous-period data',
          detail: 'Nothing was recorded in the period before this one, so there is no comparison.',
          section: 'sec-glance',
        },
      ];
    }
    const phrase = comparisonPhrase(
      request.previous.from,
      request.previous.to,
      request.previous.partial,
    );
    const now = overview.payments;
    const before = previous.payments;
    const out: Insight[] = [];
    const diff = (now.successRate - before.successRate) * 100;
    if (Math.abs(diff) >= 1) {
      const up = diff > 0;
      out.push({
        tone: up ? 'good' : 'bad',
        icon: up ? 'trending-up' : 'trending-down',
        title: `Success rate ${up ? 'up' : 'down'} ${Math.abs(diff).toFixed(1)} pts`,
        detail: `${pct(now.successRate)} now vs ${pct(before.successRate)} at ${phrase}.`,
        section: 'sec-glance',
      });
    }
    const volume = ((now.total - before.total) / before.total) * 100;
    if (Math.abs(volume) >= 10) {
      out.push({
        tone: 'info',
        icon: 'activity',
        title: `Volume ${volume > 0 ? 'up' : 'down'} ${Math.abs(volume).toFixed(0)}%`,
        detail: `${countOf(now.total, 'transaction')} vs ${count(before.total)} at ${phrase}.`,
        section: 'sec-glance',
      });
    }
    return out;
  }

  /** Most common recorded failure, and failures that carry no reason. */
  private failureInsights(
    failures: readonly DashboardFailureStat[],
    overview: DashboardOverview,
  ): Insight[] {
    const out: Insight[] = [];
    const recorded = failures.filter((row) => row.code && row.code !== UNKNOWN_FAILURE_CODE);
    const top = [...recorded].sort((a, b) => b.count - a.count)[0];
    if (top) {
      const share = ratioOf(
        top.count,
        recorded.reduce((sum, row) => sum + row.count, 0),
      );
      const reason = failureReason(top.code);
      out.push({
        tone: 'bad',
        icon: 'alert-circle',
        title: 'Most common failure',
        detail: `"${reason}" — ${countOf(top.count, 'transaction')} (${pct(share)} of all recorded failure reasons).`,
        section: 'sec-failure',
        search: reason,
      });
    }
    const unexplained = failures
      .filter((row) => !row.code || row.code === UNKNOWN_FAILURE_CODE)
      .reduce((sum, row) => sum + row.count, 0);
    if (unexplained > 0) {
      out.push({
        tone: 'warn',
        icon: 'help-circle',
        title: `${countOf(unexplained, 'failure')} ${unexplained === 1 ? 'has' : 'have'} no reason recorded`,
        detail: `${pct(ratioOf(unexplained, overview.payments.failed))} of failed transactions carry no failure reason — listed as "${NO_REASON_LABEL}" under Failure funnel.`,
        section: 'sec-failure',
        search: NO_REASON_LABEL,
      });
    }
    return out;
  }

  /** Weakest acquirer with meaningful volume, and acquirers that are down. */
  private acquirerInsights(
    gateways: readonly DashboardGatewayStat[],
    overview: DashboardOverview,
  ): Insight[] {
    const out: Insight[] = [];
    const minVolume = Math.max(20, Math.round(overview.payments.total * 0.01));
    const weakest = gateways
      .filter((row) => row.payments >= minVolume)
      .sort((a, b) => a.successRate - b.successRate || b.payments - a.payments)[0];
    if (weakest && weakest.successRate < 0.7) {
      out.push({
        tone: 'warn',
        icon: 'gateway',
        title: 'Lowest-performing acquirer',
        detail: `${weakest.name || weakest.gatewayCode} — ${pct(weakest.successRate)} success on ${countOf(weakest.payments, 'transaction')}.`,
        section: 'sec-acquirer',
      });
    }
    for (const row of gateways) {
      const down = row.healthStatus === 'DOWN';
      const open = row.circuitState === 'OPEN';
      if (!down && !open) {
        continue;
      }
      const state =
        down && open ? 'is down and its circuit is open' : down ? 'is down' : 'has an open circuit';
      out.push({
        tone: 'bad',
        icon: 'zap',
        title: 'Acquirer down',
        detail: `${row.name || row.gatewayCode} ${state}; new payments are routed to the remaining acquirers.`,
        section: 'sec-acquirer',
      });
    }
    return out;
  }

  /** Busiest hour / day. */
  private peakInsights(trend: TrendView | null): Insight[] {
    if (!trend || trend.points.length <= 1) {
      return [];
    }
    const peak = this.peak(trend.points);
    if (!peak) {
      return [];
    }
    const hourly = trend.granularity === 'hour';
    return [
      {
        tone: 'info',
        icon: 'clock',
        title: `Busiest ${hourly ? 'hour' : 'day'}: ${hourly ? peak.fullLabel : peak.label}`,
        detail: `${countOf(peak.count, 'transaction')}, ${pct(ratioOf(peak.captured, peak.count))} success.`,
        section: 'sec-trend',
        focus: peak.key,
      },
    ];
  }
}
