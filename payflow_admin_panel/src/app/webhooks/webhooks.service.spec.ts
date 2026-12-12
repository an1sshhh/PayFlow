import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { WebhookDelivery } from '../shared/models/webhook.model';
import { WebhooksService } from './webhooks.service';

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
});
