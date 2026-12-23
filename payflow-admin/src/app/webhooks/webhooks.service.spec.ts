import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { Merchant, WebhookDelivery, WebhookEndpoint } from '../shared/models';
import { DeliveryFilterValue, WEBHOOK_URL_PATTERN, WebhooksService } from './webhooks.service';

function delivery(overrides: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    id: 'whd_1',
    merchantId: 'mer_1',
    endpointId: 'whe_1',
    url: 'https://example.com/hooks',
    eventId: 'evt_1',
    eventType: 'payment.captured',
    paymentId: 'pay_1',
    refundId: null,
    status: 'RETRYING',
    attemptCount: 2,
    maxAttempts: 6,
    nextAttemptAt: '2026-01-31T09:30:20.000Z',
    lastAttemptAt: '2026-01-31T09:30:10.000Z',
    deliveredAt: null,
    lastStatusCode: 500,
    lastError: 'HTTP 500',
    isReplay: false,
    replayOf: null,
    jobId: 'job_1',
    createdAt: '2026-01-31T09:30:00.000Z',
    updatedAt: '2026-01-31T09:30:10.000Z',
    attempts: [
      {
        attempt: 1,
        startedAt: '2026-01-31T09:30:00.000Z',
        durationMs: 80,
        statusCode: 500,
        success: false,
        error: 'HTTP 500',
        responseBody: null,
      },
      {
        attempt: 2,
        startedAt: '2026-01-31T09:30:10.000Z',
        durationMs: 5000,
        statusCode: null,
        success: false,
        error: 'timeout',
        responseBody: null,
      },
    ],
    ...overrides,
  };
}

describe('WebhooksService', () => {
  let service: WebhooksService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(WebhooksService);
  });

  it('keeps "*" alone when every event is chosen', () => {
    expect(service.normalizeEvents(['payment.captured', '*'])).toEqual(['*']);
    expect(service.normalizeEvents(['payment.captured', 'refund.processed'])).toEqual([
      'payment.captured',
      'refund.processed',
    ]);
    expect(service.eventsLabel(['*'])).toBe('All events');
    expect(service.eventsLabel(['a', 'b', 'c', 'd'])).toBe('a, b +2 more');
  });

  it('builds the attempt timeline newest first with the scheduled retry on top', () => {
    const items = service.attemptTimeline(delivery());
    expect(items.map((item) => item.id)).toEqual(['next', 'attempt-2', 'attempt-1']);
    expect(items[0].title).toBe('Attempt 3 scheduled');
    expect(items[1].title).toBe('Attempt 2: no response');
    expect(items[2].title).toBe('Attempt 1: HTTP 500');
    expect(items.every((item) => item.tone !== undefined)).toBe(true);
  });

  it('only offers replay for final deliveries', () => {
    expect(service.canReplay(delivery())).toBe(false);
    expect(service.canReplay(delivery({ status: 'SUCCEEDED' }))).toBe(true);
    expect(service.canReplay(delivery({ status: 'FAILED' }))).toBe(true);
  });

  it('reconstructs the delivery headers of the latest attempt', () => {
    const headers = service.requestHeaders(delivery());
    expect(headers['X-PayFlow-Event-Id']).toBe('evt_1');
    expect(headers['X-PayFlow-Delivery-Id']).toBe('whd_1');
    expect(headers['X-PayFlow-Attempt']).toBe('2');
    expect(headers['X-PayFlow-Signature']).toMatch(/^t=1769851810,v1=/);
  });

  it('accepts http(s) URLs with a dotted host or localhost only', () => {
    expect(WEBHOOK_URL_PATTERN.test('https://example.com/webhook')).toBe(true);
    expect(WEBHOOK_URL_PATTERN.test('http://localhost:4000/webhooks/sink/ok')).toBe(true);
    expect(WEBHOOK_URL_PATTERN.test('https://hooks.example.co.in:8443/a?b=c')).toBe(true);
    expect(WEBHOOK_URL_PATTERN.test('ftp://example.com')).toBe(false);
    expect(WEBHOOK_URL_PATTERN.test('https://example')).toBe(false);
    expect(WEBHOOK_URL_PATTERN.test('example.com/webhook')).toBe(false);
  });

  it('labels the secret, the merchant and the delivery health', () => {
    const endpoint = {
      id: 'whe_1',
      merchantId: 'mer_1',
      secretLast4: '9f2c',
      lastDeliveryAt: null,
      consecutiveFailures: 0,
    } as unknown as WebhookEndpoint;
    expect(service.secretLabel(endpoint)).toBe('whsec_...9f2c');
    expect(service.deliveryHealth(endpoint)).toBe('No deliveries yet');
    const now = new Date('2026-01-31T10:00:00.000Z');
    const failing = {
      ...endpoint,
      lastDeliveryAt: '2026-01-31T09:00:00.000Z',
      consecutiveFailures: 3,
    } as WebhookEndpoint;
    expect(service.deliveryHealth(failing, now)).toMatch(/3 failing in a row$/);
    const merchants = [{ id: 'mer_1', name: 'Demo Store' }] as Merchant[];
    expect(service.merchantLabel('mer_1', merchants)).toBe('Demo Store');
    expect(service.merchantLabel('mer_2', merchants)).toBe('mer_2');
  });

  describe('buildDeliveryQuery', () => {
    const empty: DeliveryFilterValue = {
      q: '',
      endpointId: null,
      eventType: [],
      status: [],
      from: '',
      to: '',
    };
    const base = { limit: 10, sort: '-createdAt' };

    it('sends only the filters in use, from page 1', () => {
      const result = service.buildDeliveryQuery(empty, base);
      expect(result).toEqual({ ok: true, query: { page: 1, limit: 10, sort: '-createdAt' } });
    });

    it('routes the search box to the payment, refund or event id', () => {
      const pay = service.buildDeliveryQuery({ ...empty, q: ' pay_123 ' }, base);
      const ref = service.buildDeliveryQuery({ ...empty, q: 'ref_9' }, base);
      const evt = service.buildDeliveryQuery({ ...empty, q: 'evt_7' }, base);
      expect(pay.ok && pay.query.paymentId).toBe('pay_123');
      expect(ref.ok && ref.query.refundId).toBe('ref_9');
      expect(evt.ok && evt.query.eventId).toBe('evt_7');
    });

    it('adds endpoint, event types, statuses and the IST date range', () => {
      const now = new Date('2026-02-10T06:30:00.000Z');
      const result = service.buildDeliveryQuery(
        {
          ...empty,
          endpointId: 'whe_1',
          eventType: ['payment.captured'],
          status: ['FAILED', 'RETRYING'],
          from: '2026-02-01',
          to: '2026-02-02',
        },
        base,
        now,
      );
      expect(result).toEqual({
        ok: true,
        query: {
          page: 1,
          limit: 10,
          sort: '-createdAt',
          endpointId: 'whe_1',
          eventType: ['payment.captured'],
          status: ['FAILED', 'RETRYING'],
          from: '2026-01-31T18:30:00.000Z',
          to: '2026-02-02T18:30:00.000Z',
        },
      });
    });

    it('refuses an incomplete or reversed date range', () => {
      expect(service.buildDeliveryQuery({ ...empty, from: '2026-02-01' }, base)).toEqual({
        ok: false,
        message: 'Please select both a From and a To date.',
      });
      expect(
        service.buildDeliveryQuery({ ...empty, from: '2026-02-05', to: '2026-02-01' }, base),
      ).toEqual({ ok: false, message: 'From date cannot be after To date.' });
    });
  });
});
