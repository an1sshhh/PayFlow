import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import {
  DashboardFailureStat,
  DashboardGatewayStat,
  DashboardMethodStat,
  DashboardOverview,
  DashboardTimeseriesPoint,
} from '../../shared/models';
import { DashboardComponent } from './dashboard.component';
import { DashboardData, DashboardRequest } from './dashboard.models';
import { DashboardService } from './dashboard.service';

// Shapes copied from real responses of the dashboard endpoints.
const OVERVIEW: DashboardOverview = {
  period: { from: '2026-12-15T18:30:00.000Z', to: '2026-12-16T10:00:00.000Z' },
  currency: 'INR',
  payments: {
    total: 67,
    captured: 58,
    authorized: 2,
    pending: 2,
    failed: 4,
    cancelled: 1,
    successRate: 0.9231,
  },
  volume: {
    capturedAmount: 9007545,
    refundedAmount: 100000,
    netAmount: 8907545,
    averageTicket: 155302,
  },
  fees: { gatewayFee: 150000, platformFee: 22500 },
  refunds: { total: 3, processed: 2, pending: 1, failed: 0 },
  routing: { fallbackPayments: 4, fallbackRecovered: 3, averageAttempts: 1.06 },
  balance: { merchantPayable: 190926260 },
};

const PREVIOUS: DashboardOverview = {
  ...OVERVIEW,
  payments: { ...OVERVIEW.payments, total: 50, captured: 40, successRate: 0.8 },
};

const GATEWAY: DashboardGatewayStat = {
  gatewayCode: 'razorpay',
  name: 'Razorpay',
  healthStatus: 'UP',
  circuitState: 'CLOSED',
  payments: 34,
  captured: 34,
  failed: 0,
  successRate: 1,
  capturedAmount: 9007545,
  avgLatencyMs: 397,
  fallbackWins: 1,
};

const NOW = new Date('2026-12-16T10:00:00.000Z'); // 15:30 IST

const point = (bucketStart: string, payments: number, captured = 0, failed = 0) =>
  ({
    bucketStart,
    payments,
    captured,
    failed,
    capturedAmount: 0,
    refundedAmount: 0,
    successRate: 0,
  }) satisfies DashboardTimeseriesPoint;

describe('DashboardService', () => {
  let service: DashboardService;
  let http: HttpTestingController;

  const todayRequest = (): DashboardRequest =>
    service.buildRequest(
      {
        fromDay: '2026-12-16',
        toDay: '2026-12-16',
        currency: 'INR',
        merchantId: null,
        merchantName: null,
      },
      NOW,
    )!;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(DashboardService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('validates the date range before any call', () => {
    expect(service.validate('', '2026-12-16', NOW)).toBe(
      'Please select both a From and a To date.',
    );
    expect(service.validate('2026-12-16', '2026-12-10', NOW)).toBe(
      'From date cannot be after To date.',
    );
    expect(service.validate('2026-08-01', '2026-12-16', NOW)).toBe(
      'The date range can cover at most 92 days.',
    );
    expect(service.validate('2026-12-20', '2026-12-21', NOW)).toBe(
      'From date cannot be in the future.',
    );
    expect(service.validate('2026-09-16', '2026-12-16', NOW)).toBeNull();
  });

  it('compares today with the same time yesterday', () => {
    const request = todayRequest();
    expect(request.from).toBe('2026-12-15T18:30:00.000Z');
    expect(request.to).toBe('2026-12-16T10:00:00.000Z');
    expect(request.previous).toEqual({
      from: '2026-12-14T18:30:00.000Z',
      to: '2026-12-15T10:00:00.000Z',
      partial: true,
    });
  });

  it('compares a closed range with the period of the same length before it', () => {
    const request = service.buildRequest(
      {
        fromDay: '2026-12-08',
        toDay: '2026-12-14',
        currency: 'USD',
        merchantId: 'mer_1',
        merchantName: 'Demo',
      },
      NOW,
    )!;
    expect(request.previous).toEqual({
      from: '2026-11-30T18:30:00.000Z',
      to: '2026-12-07T18:30:00.000Z',
      partial: false,
    });
  });

  it('loads every section independently: one failing endpoint keeps the others', async () => {
    const request = { ...todayRequest(), merchantId: 'mer_1' };
    const result = firstValueFrom(service.load(request));
    const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

    const overviews = http.match((req) => req.url === `${environment.apiUrl}/dashboard/overview`);
    // Current, previous period and one per currency.
    expect(overviews).toHaveLength(5);
    const previous = overviews.find(
      (req) => req.request.params.get('from') === request.previous.from,
    )!;
    expect(previous.request.params.get('to')).toBe(request.previous.to);
    expect(overviews.every((req) => req.request.params.get('merchantId') === 'mer_1')).toBe(true);
    expect(overviews.map((req) => req.request.params.get('currency')).sort()).toEqual([
      'AED',
      'INR',
      'INR',
      'INR',
      'USD',
    ]);
    overviews.forEach((req) =>
      req.flush(
        ok(
          req === previous
            ? PREVIOUS
            : { ...OVERVIEW, currency: req.request.params.get('currency') },
        ),
      ),
    );

    const timeseries = http.expectOne(
      (req) => req.url === `${environment.apiUrl}/dashboard/timeseries`,
    );
    expect(timeseries.request.params.get('interval')).toBe('hour');
    timeseries.flush(ok([point('2026-12-15T18:00:00.000Z', 2, 2)]));
    http
      .expectOne((req) => req.url === `${environment.apiUrl}/dashboard/gateways`)
      .flush(ok([GATEWAY]));
    http.expectOne((req) => req.url === `${environment.apiUrl}/dashboard/methods`).flush(ok([]));
    http
      .expectOne((req) => req.url === `${environment.apiUrl}/dashboard/failures`)
      .flush(
        {
          status: false,
          message: 'Internal Server Error',
          data: null,
          error: { code: 'INTERNAL_ERROR', type: 'INTERNAL_SERVER_ERROR', details: null },
        },
        { status: 500, statusText: 'Internal Server Error' },
      );

    const data: DashboardData = await result;
    expect(data.overview.data?.payments.total).toBe(67);
    expect(data.previous.data?.payments.total).toBe(50);
    expect(data.perCurrency.data?.map((row) => row.currency)).toEqual(['INR', 'USD', 'AED']);
    expect(data.gateways.data).toHaveLength(1);
    expect(data.failures.data).toBeNull();
    expect(data.failures.error).toBe('Internal Server Error');

    const view = service.buildView(data, request);
    expect(view.allFailed).toBe(false);
    expect(view.errors.failure).toBe('Internal Server Error');
    expect(view.currencyRows).toHaveLength(3);
  });

  it('labels hourly buckets in IST, clamped to the range', () => {
    const trend = service.trend(
      [
        point('2026-12-15T18:00:00.000Z', 2, 2),
        point('2026-12-15T19:00:00.000Z', 5, 3, 1),
        point('2026-12-16T09:00:00.000Z', 1, 1),
      ],
      todayRequest(),
    );
    expect(trend.granularity).toBe('hour');
    expect(trend.points.map((p) => [p.label, p.fullLabel])).toEqual([
      ['00:00', '00:00–00:30'],
      ['00:30', '00:30–01:30'],
      ['14:30', '14:30–15:30'],
    ]);
    expect(trend.points[1]).toMatchObject({ count: 5, captured: 3, failed: 1, other: 1 });
  });

  it('folds hourly buckets into IST days for a multi-day range', () => {
    const request = service.buildRequest(
      {
        fromDay: '2026-12-13',
        toDay: '2026-12-15',
        currency: 'INR',
        merchantId: null,
        merchantName: null,
      },
      NOW,
    )!;
    const trend = service.trend(
      [
        point('2026-12-12T18:00:00.000Z', 1, 1),
        point('2026-12-13T17:00:00.000Z', 2, 1, 1),
        point('2026-12-13T18:00:00.000Z', 4, 4),
      ],
      request,
    );
    expect(trend.granularity).toBe('day');
    expect(trend.points.map((p) => [p.key, p.label, p.fullLabel, p.count])).toEqual([
      ['2026-12-13', '13 Dec', '13 Dec 2026', 3],
      ['2026-12-14', '14 Dec', '14 Dec 2026', 4],
      ['2026-12-15', '15 Dec', '15 Dec 2026', 0],
    ]);
    expect(service.trendNote(trend)).toBe('7 transactions · 86% success · Peak 14 Dec 2026 (4)');
  });

  it('keeps the last hourly bucket on the last day of a past range', () => {
    const request = service.buildRequest(
      {
        fromDay: '2026-11-29',
        toDay: '2026-11-30',
        currency: 'INR',
        merchantId: null,
        merchantName: null,
      },
      NOW,
    )!;
    // 18:00Z = 23:30-00:30 IST; the range ends at 00:00 IST on 1 Dec.
    const trend = service.trend([point('2026-11-30T18:00:00.000Z', 3, 3)], request);
    expect(trend.points.map((p) => [p.key, p.count])).toEqual([
      ['2026-11-29', 0],
      ['2026-11-30', 3],
    ]);
  });

  it('counts the bucket across midnight for today when the range is cut at now', () => {
    const justAfterMidnight = new Date('2026-12-15T18:40:00.000Z'); // 00:10 IST on 16 Dec
    const request = service.buildRequest(
      {
        fromDay: '2026-12-15',
        toDay: '2026-12-16',
        currency: 'INR',
        merchantId: null,
        merchantName: null,
      },
      justAfterMidnight,
    )!;
    // 18:00Z = 23:30-00:30 IST, cut at 00:10 IST.
    const trend = service.trend([point('2026-12-15T18:00:00.000Z', 2, 2)], request);
    expect(trend.points.map((p) => [p.key, p.count])).toEqual([
      ['2026-12-15', 0],
      ['2026-12-16', 2],
    ]);
  });

  it('builds the at-a-glance tiles with deltas vs the previous period', () => {
    const tiles = service.glance(OVERVIEW, PREVIOUS, todayRequest());
    expect(tiles.map((tile) => tile.label)).toEqual([
      'Transactions',
      'Success rate',
      'CAPTURED',
      'AUTHORIZED',
      'PENDING',
      'FAILED',
      'CANCELLED',
    ]);
    expect(tiles[0].delta).toEqual({
      text: '34%',
      dir: 'up',
      tone: 'neutral',
      title: 'vs 15 Dec, until 15:30: 50',
    });
    expect(tiles[1]).toMatchObject({ value: '92%', full: '92.31%' });
    expect(tiles[1].delta).toMatchObject({ text: '12.3 pts', dir: 'up', tone: 'good' });
    expect(tiles[2].delta).toMatchObject({ text: '45%', tone: 'good' });
    expect(tiles[5].tone).toBe('warning');
    expect(tiles[1].tone).toBe('good');
    // Success-rate tone follows the value; nothing to judge on an empty period.
    const low = { ...OVERVIEW, payments: { ...OVERVIEW.payments, successRate: 0.5 } };
    expect(service.glance(low, null, todayRequest())[1].tone).toBe('warning');
    const empty = {
      ...OVERVIEW,
      payments: {
        total: 0,
        captured: 0,
        authorized: 0,
        pending: 0,
        failed: 0,
        cancelled: 0,
        successRate: 0,
      },
    };
    expect(service.glance(empty, null, todayRequest()).map((tile) => tile.tone)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    // No previous period: no arrows.
    expect(service.glance(OVERVIEW, null, todayRequest())[0].delta).toBeNull();
  });

  it('writes the key insights in plain language', () => {
    const failures: DashboardFailureStat[] = [
      { code: 'CARD_DECLINED', count: 3, share: 0.75 },
      { code: 'UNKNOWN', count: 1, share: 0.25 },
    ];
    const weak: DashboardGatewayStat = {
      ...GATEWAY,
      gatewayCode: 'sim_alpha',
      name: 'Alpha',
      payments: 30,
      successRate: 0.5,
      circuitState: 'OPEN',
    };
    const request = todayRequest();
    const insights = service.insights({
      overview: OVERVIEW,
      previous: PREVIOUS,
      failures,
      gateways: [GATEWAY, weak],
      trend: service.trend(
        [point('2026-12-15T18:00:00.000Z', 2, 2), point('2026-12-15T19:00:00.000Z', 5, 3)],
        request,
      ),
      request,
    });
    expect(insights.map((insight) => insight.title)).toEqual([
      'Success rate up 12.3 pts',
      'Volume up 34%',
      'Most common failure',
      '1 failure has no reason recorded',
      'Lowest-performing acquirer',
      'Acquirer down',
      'Busiest hour: 00:30–01:30',
    ]);
    expect(insights[0].detail).toBe('92% now vs 80% at the same time yesterday (until 15:30).');
    expect(insights[2]).toMatchObject({
      detail: '"Card declined" — 3 transactions (100% of all recorded failure reasons).',
      section: 'sec-failure',
      search: 'Card declined',
    });
    expect(insights[3].search).toBe('No reason recorded');
    expect(insights[4].detail).toBe('Alpha — 50% success on 30 transactions.');
    expect(insights[6]).toMatchObject({ section: 'sec-trend', focus: '2026-12-15T19:00:00.000Z' });

    const none = service.insights({
      overview: OVERVIEW,
      previous: { ...PREVIOUS, payments: { ...PREVIOUS.payments, total: 0 } },
      failures: [],
      gateways: [],
      trend: null,
      request,
    });
    expect(none.map((insight) => insight.title)).toEqual(['No previous-period data']);
  });

  it('expands an acquirer into its currencies', () => {
    const acquirers = service.acquirerRows([GATEWAY], 'INR');
    const currencies = service.acquirerCurrencies([
      { currency: 'INR', stats: [{ ...GATEWAY, payments: 30 }] },
      { currency: 'USD', stats: [{ ...GATEWAY, payments: 10 }] },
      { currency: 'AED', stats: [{ ...GATEWAY, payments: 0 }] },
    ]);
    const expanded = new Set(['razorpay']);

    expect(
      service.acquirerTableRows(acquirers, new Set(), null, 'idle').map((row) => row.kind),
    ).toEqual(['acquirer']);
    expect(
      service.acquirerTableRows(acquirers, expanded, null, 'loading').map((row) => row.label),
    ).toEqual(['Razorpay', 'Loading currencies…']);
    expect(
      service.acquirerTableRows(acquirers, expanded, null, 'error').map((row) => row.kind),
    ).toEqual(['acquirer', 'error']);
    const rows = service.acquirerTableRows(acquirers, expanded, currencies, 'ready');
    expect(rows.map((row) => [row.label, row.shareText])).toEqual([
      ['Razorpay', '100%'],
      ['INR', '75% of Razorpay'],
      ['USD', '25% of Razorpay'],
    ]);
    expect(service.acquirerTotals(acquirers)).toEqual({
      entities: 1,
      total: 34,
      captured: 34,
      successRate: 1,
    });
  });

  it('maps payment types with a footer and the captured mix', () => {
    const methods: DashboardMethodStat[] = [
      { method: 'upi', payments: 10, captured: 5, successRate: 0.6, capturedAmount: 5000 },
      { method: 'card', payments: 30, captured: 15, successRate: 0.7, capturedAmount: 90000 },
      { method: 'wallet', payments: 0, captured: 0, successRate: 0, capturedAmount: 0 },
    ];
    const view = service.paymentView(methods, 'INR', OVERVIEW)!;
    expect(view.types.map((row) => [row.label, row.share, row.color])).toEqual([
      ['Card', 0.75, '--chart_color_1'],
      ['UPI', 0.25, '--chart_color_2'],
    ]);
    expect(view.footer).toMatchObject({
      label: 'All payment types',
      payments: 40,
      captured: 20,
      successRate: 0.9231,
      total: true,
    });
    expect(view.capturedMix.map((item) => [item.label, item.share])).toEqual([
      ['Card', 0.75],
      ['UPI', 0.25],
    ]);
    expect(service.paymentView([], 'INR', OVERVIEW)).toBeNull();
  });

  it('labels failures without a code as "No reason recorded"', () => {
    const rows = service.failureRows([
      { code: 'UNKNOWN', count: 1, share: 0.2 },
      { code: 'INSUFFICIENT_FUNDS', count: 4, share: 0.8 },
    ]);
    expect(rows.map((row) => [row.reason, row.code, row.noReason])).toEqual([
      ['Insufficient funds', 'INSUFFICIENT_FUNDS', false],
      ['No reason recorded', 'UNKNOWN', true],
    ]);
  });

  it('flags a load where every endpoint failed', () => {
    const failed = { data: null, error: 'Network error' };
    const data: DashboardData = {
      overview: failed,
      previous: failed,
      timeseries: failed,
      gateways: failed,
      methods: failed,
      failures: failed,
      perCurrency: failed,
    };
    const view = service.buildView(data, todayRequest());
    expect(view.allFailed).toBe(true);
    expect(view.glance).toEqual([]);
  });
});

// The page tests live in this file too: with the Vitest builder, a second spec entry that also
// imports the dashboard modules made the shared chunk's constants undefined in the component.

const EMPTY_OVERVIEW: DashboardOverview = {
  period: { from: '2026-12-15T18:30:00.000Z', to: '2026-12-16T10:00:00.000Z' },
  currency: 'INR',
  payments: {
    total: 0,
    captured: 0,
    authorized: 0,
    pending: 0,
    failed: 0,
    cancelled: 0,
    successRate: 0,
  },
  volume: { capturedAmount: 0, refundedAmount: 0, netAmount: 0, averageTicket: 0 },
  fees: { gatewayFee: 0, platformFee: 0 },
  refunds: { total: 0, processed: 0, pending: 0, failed: 0 },
  routing: { fallbackPayments: 0, fallbackRecovered: 0, averageAttempts: 0 },
  balance: { merchantPayable: 0 },
};

describe('DashboardComponent', () => {
  let fixture: ComponentFixture<DashboardComponent>;
  let http: HttpTestingController;

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const button = (label: string): HTMLButtonElement | undefined =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label,
    );

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('opens on the intro and makes no request until "Show dashboard"', () => {
    expect(text()).toContain('Analytics overview across merchants, acquirers and currencies');
    expect(text()).toContain('Dashboard is ready when you are');
    expect(text()).not.toContain('Export all');
    http.expectNone(() => true);
  });

  const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

  /** Answers every pending dashboard call with an empty result. */
  function flushEmpty(): void {
    const overviews = http.match((req) => req.url === `${environment.apiUrl}/dashboard/overview`);
    expect(overviews).toHaveLength(5);
    overviews.forEach((req) =>
      req.flush(ok({ ...EMPTY_OVERVIEW, currency: req.request.params.get('currency') })),
    );
    const timeseries = http.expectOne(
      (req) => req.url === `${environment.apiUrl}/dashboard/timeseries`,
    );
    expect(timeseries.request.params.get('interval')).toBe('hour');
    timeseries.flush(ok([]));
    http.expectOne((req) => req.url === `${environment.apiUrl}/dashboard/gateways`).flush(ok([]));
    http.expectOne((req) => req.url === `${environment.apiUrl}/dashboard/methods`).flush(ok([]));
    http.expectOne((req) => req.url === `${environment.apiUrl}/dashboard/failures`).flush(ok([]));
    // Acquirer filter options (live) and the breakdown sections ported from the reference
    // panel, whose endpoints the API does not serve yet (404 ROUTE_NOT_FOUND).
    http
      .match((req) => req.url === `${environment.apiUrl}/gateways/options`)
      .forEach((req) => req.flush(ok([])));
    const notServed = {
      status: false,
      message: 'Route not found',
      data: null,
      error: { code: 'ROUTE_NOT_FOUND', type: 'NOT_FOUND', details: null },
    };
    for (const path of ['base/dashboard/summary', 'base/dashboard/filter-options']) {
      http
        .match((req) => req.url === `${environment.apiUrl}/${path}`)
        .forEach((req) => req.flush(notServed, { status: 404, statusText: 'Not Found' }));
    }
  }

  it('loads every section on "Show dashboard" and reports an empty result', async () => {
    button('Show dashboard')?.click();
    fixture.detectChanges();
    expect(text()).toContain('From date');
    expect(text()).toContain('Export all');

    flushEmpty();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(text()).toContain('No data for these filters');
    expect(text()).toContain('No failed transactions for these filters');
    expect(text()).toContain('Updated');
  });

  it('refuses a range longer than 92 days without calling the API', () => {
    button('Show dashboard')?.click();
    fixture.detectChanges();
    flushEmpty();

    const component = fixture.componentInstance as unknown as {
      filters: { patchValue(value: { from: string; to: string }): void };
    };
    component.filters.patchValue({ from: '2026-01-01', to: '2026-12-01' });
    button('Apply')?.click();
    fixture.detectChanges();
    expect(text()).toContain('The date range can cover at most 92 days.');
    http.expectNone(() => true);
  });
});
