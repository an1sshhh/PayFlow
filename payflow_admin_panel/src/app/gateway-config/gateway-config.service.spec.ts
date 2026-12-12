import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { Gateway } from '../shared/models';
import { GatewayConfigService, amountValidator, percentValidator } from './gateway-config.service';

const GATEWAY: Gateway = {
  id: 'gw_1',
  code: 'razorpay',
  name: 'Razorpay',
  description: '',
  enabled: true,
  priority: 2,
  supportedMethods: ['card', 'wallet'],
  supportedCurrencies: ['INR', 'USD', 'AED'],
  fees: {
    card: { percentBps: 290, fixed: 300 },
    upi: null,
    netbanking: null,
    wallet: { percentBps: 290, fixed: 300 },
  },
  limits: { minAmount: 5000, maxAmount: 100000000 },
  configuration: {
    configured: false,
    status: 'not configured',
    mode: 'test',
    reason: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set',
    webhookSecretSet: false,
  },
  health: {
    status: 'UP',
    lastCheckedAt: null,
    lastUpAt: null,
    lastDownAt: null,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    lastLatencyMs: null,
    lastError: null,
  },
  circuit: {
    state: 'CLOSED',
    consecutiveFailures: 0,
    openedAt: null,
    nextProbeAt: null,
    lastTransitionAt: null,
    reason: null,
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('GatewayConfigService', () => {
  let service: GatewayConfigService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(GatewayConfigService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('round-trips the fee model without floating point maths', () => {
    const form = service.toSettingsForm(GATEWAY);
    expect(form.fees.card).toEqual({ offered: true, percent: '2.90', fixed: '3.00' });
    expect(form.fees.upi.offered).toBe(false);
    expect(form.minAmount).toBe('50.00');

    form.fees.upi = { offered: true, percent: '0.5', fixed: '' };
    form.fees.wallet.offered = false;
    form.maxAmount = '2,50,000.75';
    const body = service.buildGatewayUpdate(form);
    expect(body.supportedMethods).toEqual(['card', 'upi']);
    expect(body.fees).toEqual({
      card: { percentBps: 290, fixed: 300 },
      upi: { percentBps: 50, fixed: 0 },
      netbanking: null,
      wallet: null,
    });
    expect(body.limits).toEqual({ minAmount: 5000, maxAmount: 25000075 });
    expect(body.priority).toBe(2);
  });

  it('describes fees for the cards', () => {
    expect(service.feeText(GATEWAY.fees.card)).toBe('2.90% + ₹3.00');
    expect(service.feeText(null)).toBe('Not offered');
    expect(service.feeRows(GATEWAY).map((row) => row.offered)).toEqual([true, false, false, true]);
  });

  it('shows the acquirer configuration state as the API reports it, never a secret', () => {
    const missing = service.configurationView(GATEWAY);
    expect(missing).toMatchObject({
      key: 'NOT_CONFIGURED',
      label: 'Not configured',
      configured: false,
      modeLabel: 'Test mode',
      isTestMode: true,
      webhookSecretLabel: 'Not set',
      reason: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set',
    });
    expect(missing.summary).toContain('not configured');

    const ready = service.configurationView({
      configuration: {
        configured: true,
        status: 'configured',
        mode: 'test',
        reason: null,
        webhookSecretSet: true,
      },
    });
    expect(ready).toMatchObject({
      key: 'CONFIGURED',
      label: 'Configured',
      webhookSecretLabel: 'Set',
      webhookSecretSet: true,
      reason: null,
    });
    // Only these flags are exposed: no key id, key secret or webhook secret field exists.
    expect(Object.keys(ready).sort()).toEqual(
      [
        'configured',
        'isTestMode',
        'key',
        'label',
        'modeLabel',
        'reason',
        'summary',
        'webhookSecretLabel',
        'webhookSecretSet',
      ].sort(),
    );

    const refused = service.configurationView({
      configuration: {
        configured: false,
        status: 'refused: live keys',
        mode: 'live',
        reason: 'live keys are refused',
        webhookSecretSet: false,
      },
    });
    expect(refused.key).toBe('REFUSED');
    expect(refused.isTestMode).toBe(false);
    expect(service.configurationView({ configuration: null }).key).toBe('NOT_CONFIGURED');
  });

  it('validates amounts and percentages typed by the user', () => {
    expect(amountValidator(new FormControl('5,000.50'))).toBeNull();
    expect(amountValidator(new FormControl('5.505'))).toEqual({ amount: true });
    expect(amountValidator(new FormControl(''))).toBeNull();
    expect(percentValidator(new FormControl('100'))).toBeNull();
    expect(percentValidator(new FormControl('100.01'))).not.toBeNull();
  });

  it('loads gateways with their metrics and survives a failing metrics call', async () => {
    const pending = firstValueFrom(service.listWithMetrics(60, true));
    http
      .expectOne(`${environment.apiUrl}/gateways`)
      .flush({
        status: true,
        message: 'OK',
        data: [GATEWAY, { ...GATEWAY, code: 'second_acquirer', priority: 1 }],
        error: null,
      });
    http
      .expectOne(
        (request) => request.url === `${environment.apiUrl}/gateways/second_acquirer/metrics`,
      )
      .flush(
        {
          status: false,
          message: 'boom',
          data: null,
          error: { code: 'INTERNAL_ERROR', type: 'INTERNAL', details: null },
        },
        { status: 500, statusText: 'Error' },
      );
    const metricsRequest = http.expectOne(
      (request) => request.url === `${environment.apiUrl}/gateways/razorpay/metrics`,
    );
    expect(metricsRequest.request.params.get('windowMinutes')).toBe('60');
    metricsRequest.flush({
      status: true,
      message: 'OK',
      data: {
        gatewayCode: 'razorpay',
        windowMinutes: 60,
        method: null,
        totals: {
          attempts: 4,
          success: 3,
          declined: 1,
          gatewayErrors: 0,
          timeouts: 0,
          pending: 0,
          successRate: 0.75,
          smoothedSuccessRate: 0.8571,
          avgLatencyMs: 120,
          maxLatencyMs: 200,
          amountSuccess: 1000,
        },
        byMethod: [],
        series: [],
      },
      error: null,
    });
    const overviews = await pending;
    expect(overviews.map((item) => item.gateway.code)).toEqual(['second_acquirer', 'razorpay']);
    expect(overviews[0].metrics).toBeNull();
    expect(overviews[1].metrics?.totals.smoothedSuccessRate).toBe(0.8571);
    const rows = service.comparisonRows(overviews);
    expect(rows[0].successRate).toBeNull();
    expect(rows[1].avgLatencyMs).toBe(120);
    expect(rows[1].configuration).toBe('NOT_CONFIGURED');
  });

  it('charts attempts still waiting for the acquirer as pending, so the chart matches the totals', () => {
    const chart = service.metricsChart({
      gatewayCode: 'razorpay',
      windowMinutes: 60,
      method: null,
      totals: {
        attempts: 5,
        success: 1,
        declined: 1,
        gatewayErrors: 0,
        timeouts: 0,
        pending: 3,
        successRate: 0.5,
        smoothedSuccessRate: 0.85,
        avgLatencyMs: 300,
        maxLatencyMs: 400,
        amountSuccess: 1000,
      },
      byMethod: [],
      series: [
        { bucketStart: '2026-12-12T07:10:00.000Z', attempts: 2, success: 0, declined: 0, gatewayErrors: 0, timeouts: 0, avgLatencyMs: 0 },
        { bucketStart: '2026-12-12T07:20:00.000Z', attempts: 3, success: 1, declined: 1, gatewayErrors: 0, timeouts: 0, avgLatencyMs: 300 },
      ],
    });
    const pendingSeries = chart.volume.find((series) => series.name === 'Pending');
    expect(pendingSeries?.data).toEqual([2, 1]);
    expect(pendingSeries?.stack).toBe('attempts');
    const stacked = chart.categories.map((_, index) =>
      chart.volume.reduce((sum, series) => sum + (series.data[index] ?? 0), 0),
    );
    expect(stacked).toEqual([2, 3]);
  });
});
