import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import {
  DashboardGatewayStat,
  DashboardOverview,
  DashboardTimeseriesPoint,
} from '../../shared/models';
import { DASHBOARD_RANGES, DashboardData, DashboardService } from './dashboard.service';

// Shapes copied from real responses of the dashboard endpoints.
const OVERVIEW: DashboardOverview = {
  period: { from: '2026-12-10T20:16:00.000Z', to: '2026-12-11T20:16:00.000Z' },
  currency: 'INR',
  payments: {
    total: 67,
    captured: 58,
    authorized: 2,
    pending: 2,
    failed: 4,
    cancelled: 1,
    successRate: 0.9242,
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
  attempts: 38,
  trafficShare: 0.5352,
  fallbackRate: 0.0526,
};

const POINT: DashboardTimeseriesPoint = {
  bucketStart: '2026-12-11T19:00:00.000Z',
  payments: 10,
  captured: 9,
  failed: 1,
  capturedAmount: 500000,
  refundedAmount: 0,
  successRate: 0.9,
};

describe('DashboardService', () => {
  let service: DashboardService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(DashboardService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('builds the KPI tiles from the overview', () => {
    const tiles = service.kpis(OVERVIEW, DASHBOARD_RANGES[0], true);
    expect(tiles.map((tile) => tile.id)).toEqual([
      'volume',
      'payments',
      'success',
      'fees',
      'refunds',
      'balance',
      'fallback',
    ]);
    const byId = Object.fromEntries(tiles.map((tile) => [tile.id, tile]));
    expect(byId['volume'].value).toBe(9007545);
    expect(byId['success'].value).toBe(0.9242);
    expect(byId['success'].tone).toBe('success');
    expect(byId['success'].hint).toBe('60 of 65 resolved payments');
    expect(byId['fees'].value).toBe(172500);
    expect(byId['balance'].value).toBe(190926260);
    expect(byId['balance'].link).toBe('/ledger');
    expect(byId['fallback'].value).toBe('3 / 4');
    expect(byId['fallback'].trend?.label).toBe('75.0% recovered');
    expect(
      service.kpis(OVERVIEW, DASHBOARD_RANGES[0], false).find((tile) => tile.id === 'balance')
        ?.link,
    ).toBeNull();
    // Loading state: every tile without a value.
    expect(service.kpis(null, DASHBOARD_RANGES[0], true).every((tile) => tile.value === null)).toBe(
      true,
    );
  });

  it('flags a low success rate in amber, never as an error colour', () => {
    const low = { ...OVERVIEW, payments: { ...OVERVIEW.payments, successRate: 0.62 } };
    expect(
      service.kpis(low, DASHBOARD_RANGES[0], true).find((tile) => tile.id === 'success')?.tone,
    ).toBe('warning');
  });

  it('uses the API traffic share and derives it when the API omits it', () => {
    const rows = service.gatewayRows([
      GATEWAY,
      {
        ...GATEWAY,
        gatewayCode: 'acquirer_three',
        name: 'Acquirer three',
        payments: 30,
        trafficShare: 0.4648,
        fallbackRate: 0,
      },
    ]);
    expect(rows.map((row) => [row.id, row.share, row.fallback])).toEqual([
      ['razorpay', 0.5352, 0.0526],
      ['acquirer_three', 0.4648, 0],
    ]);
    const legacy = service.gatewayRows([
      { ...GATEWAY, trafficShare: undefined, fallbackRate: undefined, payments: 30 },
      {
        ...GATEWAY,
        gatewayCode: 'acquirer_three',
        trafficShare: undefined,
        fallbackRate: undefined,
        payments: 10,
      },
    ]);
    expect(legacy.map((row) => [row.share, row.fallback])).toEqual([
      [0.75, null],
      [0.25, null],
    ]);
  });

  it('maps the time series to volume and count series', () => {
    const empty: DashboardTimeseriesPoint = {
      ...POINT,
      bucketStart: '2026-12-11T20:00:00.000Z',
      payments: 0,
      captured: 0,
      failed: 0,
      capturedAmount: 0,
      successRate: 0,
    };
    const trend = service.trend([POINT, empty], 'hour');
    expect(trend.categories).toHaveLength(2);
    expect(trend.hasData).toBe(true);
    expect(trend.volume.find((series) => series.secondaryAxis)?.data).toEqual([0.9, null]);
    expect(trend.counts.map((series) => series.data)).toEqual([
      [9, 0],
      [1, 0],
      [0, 0],
    ]);
    expect(service.trend([empty], 'day').hasData).toBe(false);
  });

  it('drops empty slices from the status mix', () => {
    const slices = service.statusSlices({
      ...OVERVIEW,
      payments: { ...OVERVIEW.payments, cancelled: 0 },
    });
    expect(slices.map((slice) => slice.name)).toEqual([
      'Captured',
      'Authorized',
      'Pending',
      'Failed',
    ]);
  });

  it('loads every section independently: one failing endpoint keeps the others', async () => {
    const result = firstValueFrom(service.load(DASHBOARD_RANGES[1], 'INR'));
    const respond = (path: string, data: unknown) =>
      http
        .expectOne((req) => req.url === `${environment.apiUrl}/${path}`)
        .flush({ status: true, message: 'OK', data, error: null });

    const timeseries = http.expectOne(
      (req) => req.url === `${environment.apiUrl}/dashboard/timeseries`,
    );
    expect(timeseries.request.params.get('interval')).toBe('day');
    expect(timeseries.request.params.get('currency')).toBe('INR');
    timeseries.flush({ status: true, message: 'OK', data: [POINT], error: null });
    respond('dashboard/overview', OVERVIEW);
    respond('dashboard/gateways', [GATEWAY]);
    respond('dashboard/methods', []);
    respond('payments', []);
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
    expect(data.gateways.data).toHaveLength(1);
    expect(data.failures.data).toBeNull();
    expect(data.failures.error).toBe('Internal Server Error');
  });
});
