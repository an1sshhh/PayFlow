import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { PfTimelineItem } from '../shared/components';
import { ApiResponse, IdOnly, Merchant, SelectOption } from '../shared/models';
import {
  CreateWebhookEndpointRequest,
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  UpdateWebhookEndpointRequest,
  WEBHOOK_ALL_EVENTS,
  WEBHOOK_DELIVERY_STATUSES,
  WebhookDelivery,
  WebhookDeliveryListQuery,
  WebhookDeliveryStatus,
  WebhookEndpoint,
  WebhookEndpointListQuery,
  WebhookEndpointWithSecret,
  WebhookEventTypeInfo,
} from '../shared/models/webhook.model';
import { ApiRequestOptions, ApiService, toData } from '../shared/services/api.service';
import {
  PRECISE_DATE_TIME_FORMAT,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  humanize,
  toApiRange,
  validateDateRange,
} from '../shared/utils';

/** Header names of every outbound delivery (CONTRACT 12.4). */
export const WEBHOOK_HEADERS = {
  signature: 'X-PayFlow-Signature',
  eventId: 'X-PayFlow-Event-Id',
  eventType: 'X-PayFlow-Event-Type',
  deliveryId: 'X-PayFlow-Delivery-Id',
  attempt: 'X-PayFlow-Attempt',
} as const;

export const WEBHOOK_USER_AGENT = 'PayFlow-Webhooks/1.0';

/** Signatures older than this are rejected by a receiver (replay protection). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Page size of both lists (reference panel lists page by 10). */
export const WEBHOOK_PAGE_SIZE = 10;

/** http(s) URL with a dotted host or localhost, optional port and path. */
export const WEBHOOK_URL_PATTERN = /^https?:\/\/(localhost|[\w-]+(\.[\w-]+)+)(:\d{1,5})?(\/\S*)?$/i;

/** Messages of the webhook screens (same wording as the reference panel's webhook tab). */
export const WEBHOOK_MESSAGES = {
  urlRequired: 'URL is required.',
  urlInvalid: 'Please enter a valid URL (e.g. https://example.com/webhook).',
  eventsRequired: 'Please select at least one event.',
  saved: 'Webhook saved.',
  saveFailed: 'Failed to save webhook.',
  deleted: 'Webhook deleted.',
  deleteFailed: 'Failed to delete webhook.',
  selectMerchant: 'Select a merchant in the top bar to add a webhook.',
} as const;

/** Raw values of the deliveries filter form. */
export interface DeliveryFilterValue {
  q: string;
  endpointId: string | number | boolean | null;
  eventType: (string | number)[];
  status: (string | number)[];
  /** pf-date-picker values ('YYYY-MM-DD'); both empty = any date. */
  from: string;
  to: string;
}

/** Deliveries query built from the filters, or the message explaining why it cannot be. */
export type DeliveryQueryResult =
  { ok: true; query: WebhookDeliveryListQuery } | { ok: false; message: string };

/** Local development receivers served by the API (dev only). */
export const WEBHOOK_SINK_URLS: readonly SelectOption[] = [
  { value: 'http://localhost:4000/webhooks/sink/ok', label: 'Dev sink: always 200' },
  { value: 'http://localhost:4000/webhooks/sink/fail', label: 'Dev sink: always 500' },
  { value: 'http://localhost:4000/webhooks/sink/flaky', label: 'Dev sink: 500 twice, then 200' },
  { value: 'http://localhost:4000/webhooks/sink/slow', label: 'Dev sink: times out' },
];

/** Webhook endpoints and deliveries (`/core/webhooks`, CONTRACT 13.10). */
@Injectable({ providedIn: 'root' })
export class WebhooksService {
  private readonly api = inject(ApiService);

  // ── API ──────────────────────────────────────────────────────────────────

  listEventTypes(): Observable<WebhookEventTypeInfo[]> {
    return this.api
      .get<WebhookEventTypeInfo[]>('webhooks/event-types', null, { skipErrorToast: true })
      .pipe(toData());
  }

  listEndpoints(
    query: WebhookEndpointListQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<WebhookEndpoint[]>> {
    return this.api.get<WebhookEndpoint[]>('webhooks/endpoints', query, options);
  }

  createEndpoint(
    body: CreateWebhookEndpointRequest,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<WebhookEndpointWithSecret>> {
    return this.api.post<WebhookEndpointWithSecret>('webhooks/endpoints', body, options);
  }

  updateEndpoint(
    endpointId: string,
    body: UpdateWebhookEndpointRequest,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<WebhookEndpoint>> {
    return this.api.patch<WebhookEndpoint>(`webhooks/endpoints/${endpointId}`, body, options);
  }

  deleteEndpoint(
    endpointId: string,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<IdOnly>> {
    return this.api.delete<IdOnly>(`webhooks/endpoints/${endpointId}`, options);
  }

  rotateSecret(endpointId: string): Observable<ApiResponse<WebhookEndpointWithSecret>> {
    return this.api.post<WebhookEndpointWithSecret>(
      `webhooks/endpoints/${endpointId}/rotate-secret`,
    );
  }

  sendTestEvent(endpointId: string): Observable<ApiResponse<WebhookDelivery>> {
    return this.api.post<WebhookDelivery>(`webhooks/endpoints/${endpointId}/test`);
  }

  listDeliveries(
    query: WebhookDeliveryListQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<WebhookDelivery[]>> {
    return this.api.get<WebhookDelivery[]>('webhooks/deliveries', query, options);
  }

  getDelivery(deliveryId: string, options: ApiRequestOptions = {}): Observable<WebhookDelivery> {
    return this.api
      .get<WebhookDelivery>(`webhooks/deliveries/${deliveryId}`, null, options)
      .pipe(toData());
  }

  replayDelivery(deliveryId: string): Observable<ApiResponse<WebhookDelivery>> {
    return this.api.post<WebhookDelivery>(`webhooks/deliveries/${deliveryId}/replay`);
  }

  /** Every endpoint in scope (the API caps a merchant at 10), for the deliveries filter. */
  listEndpointOptions(): Observable<WebhookEndpoint[]> {
    return this.api
      .get<WebhookEndpoint[]>(
        'webhooks/endpoints',
        { page: 1, limit: 100, sort: '-createdAt' },
        { skipErrorToast: true },
      )
      .pipe(toData());
  }

  // ── Mapping ──────────────────────────────────────────────────────────────

  /** Options of the event-type multi-select; `*` (all events) first. */
  eventTypeOptions(types: readonly WebhookEventTypeInfo[]): SelectOption[] {
    const known = types.length
      ? types
      : SUBSCRIBABLE_WEBHOOK_EVENT_TYPES.map((type) => ({ type, description: '' }));
    return [
      {
        value: WEBHOOK_ALL_EVENTS,
        label: 'All events (*)',
        description: 'Every current and future event type',
      },
      ...known.map((info) => ({
        value: info.type,
        label: info.type,
        description: info.description || undefined,
      })),
    ];
  }

  /** Options of the delivery event-type filter (the test event included). */
  deliveryEventTypeOptions(): SelectOption[] {
    return [...SUBSCRIBABLE_WEBHOOK_EVENT_TYPES, 'webhook.test'].map((type) => ({
      value: type,
      label: type,
    }));
  }

  deliveryStatusOptions(): SelectOption[] {
    return WEBHOOK_DELIVERY_STATUSES.map((status) => ({ value: status, label: humanize(status) }));
  }

  endpointOptions(endpoints: readonly WebhookEndpoint[]): SelectOption[] {
    return endpoints.map((endpoint) => ({
      value: endpoint.id,
      label: endpoint.url,
      description: endpoint.description || undefined,
    }));
  }

  /** Merchant name for the all-merchants view (falls back to the id). */
  merchantLabel(merchantId: string, merchants: readonly Merchant[]): string {
    return merchants.find((merchant) => merchant.id === merchantId)?.name ?? merchantId;
  }

  /** `whsec_...1a2b`. */
  secretLabel(endpoint: WebhookEndpoint): string {
    return `whsec_...${endpoint.secretLast4}`;
  }

  /** "No deliveries yet", "5 min ago - healthy", "2 h ago - 3 failing in a row". */
  deliveryHealth(endpoint: WebhookEndpoint, now: Date = new Date()): string {
    if (!endpoint.lastDeliveryAt) {
      return 'No deliveries yet';
    }
    const when = formatRelativeTime(endpoint.lastDeliveryAt, now);
    return endpoint.consecutiveFailures > 0
      ? `${when} - ${endpoint.consecutiveFailures} failing in a row`
      : `${when} - healthy`;
  }

  /**
   * Deliveries query from the filter form. The search box takes an event, payment or refund id;
   * the date range is optional but must be complete and ordered when used.
   */
  buildDeliveryQuery(
    value: DeliveryFilterValue,
    base: Pick<WebhookDeliveryListQuery, 'limit' | 'sort'>,
    now: Date = new Date(),
  ): DeliveryQueryResult {
    let range: { from?: string; to?: string } = {};
    if (value.from || value.to) {
      const message = validateDateRange(value.from, value.to);
      if (message) {
        return { ok: false, message };
      }
      const apiRange = toApiRange(value.from, value.to, now);
      range = apiRange ? { from: apiRange.from, to: apiRange.to } : {};
    }
    const endpointId =
      typeof value.endpointId === 'string' && value.endpointId ? value.endpointId : undefined;
    const query: WebhookDeliveryListQuery = {
      page: 1,
      limit: base.limit ?? WEBHOOK_PAGE_SIZE,
      sort: base.sort ?? '-createdAt',
      ...range,
      ...this.searchFilter(value.q.trim()),
    };
    if (endpointId) {
      query.endpointId = endpointId;
    }
    if (value.eventType.length) {
      query.eventType = value.eventType.map(String);
    }
    if (value.status.length) {
      query.status = value.status.map(String) as WebhookDeliveryStatus[];
    }
    return { ok: true, query };
  }

  /** The search box accepts an event (`evt_`), payment (`pay_`) or refund (`ref_`) id. */
  searchFilter(search: string): Partial<WebhookDeliveryListQuery> {
    if (!search) {
      return {};
    }
    if (search.startsWith('pay_')) {
      return { paymentId: search };
    }
    if (search.startsWith('ref_')) {
      return { refundId: search };
    }
    return { eventId: search };
  }

  /** `*` alone is kept alone: subscribing to everything makes the other entries redundant. */
  normalizeEvents(events: readonly string[]): string[] {
    return events.includes(WEBHOOK_ALL_EVENTS) ? [WEBHOOK_ALL_EVENTS] : [...events];
  }

  eventsLabel(events: readonly string[]): string {
    if (events.includes(WEBHOOK_ALL_EVENTS)) {
      return 'All events';
    }
    if (events.length <= 2) {
      return events.join(', ');
    }
    return `${events.slice(0, 2).join(', ')} +${events.length - 2} more`;
  }

  /** A delivery can be replayed once it reached a final state. */
  canReplay(delivery: WebhookDelivery): boolean {
    return delivery.status === 'SUCCEEDED' || delivery.status === 'FAILED';
  }

  /** Newest attempt first, as a timeline. */
  attemptTimeline(delivery: WebhookDelivery): PfTimelineItem[] {
    const attempts = [...(delivery.attempts ?? [])].sort((a, b) => b.attempt - a.attempt);
    const items: PfTimelineItem[] = attempts.map((attempt) => ({
      id: `attempt-${attempt.attempt}`,
      title: `Attempt ${attempt.attempt}: ${
        attempt.success
          ? 'delivered'
          : attempt.statusCode
            ? `HTTP ${attempt.statusCode}`
            : 'no response'
      }`,
      description: attempt.success ? null : attempt.error,
      timestamp: attempt.startedAt,
      tone: attempt.success ? 'success' : 'navy',
      icon: attempt.success ? 'check-circle' : 'x-circle',
      meta: `Latency ${formatDuration(attempt.durationMs)}`,
      tags: attempt.statusCode ? [`HTTP ${attempt.statusCode}`] : ['No HTTP status'],
    }));
    if (
      (delivery.status === 'RETRYING' || delivery.status === 'PENDING') &&
      delivery.nextAttemptAt
    ) {
      items.unshift({
        id: 'next',
        title: `Attempt ${delivery.attemptCount + 1} scheduled`,
        description: `Next retry at ${formatDateTime(delivery.nextAttemptAt, PRECISE_DATE_TIME_FORMAT)}`,
        timestamp: delivery.nextAttemptAt,
        tone: 'warning',
        icon: 'clock',
        meta: `${delivery.attemptCount} of ${delivery.maxAttempts} attempts used`,
      });
    }
    return items;
  }

  /**
   * The headers sent with the latest attempt. The signature value is computed per attempt with
   * the endpoint secret and is not stored, so it is shown as its format.
   */
  requestHeaders(delivery: WebhookDelivery): Record<string, string> {
    const attempts = delivery.attempts ?? [];
    const last = attempts.length ? attempts[attempts.length - 1] : null;
    const timestamp = last ? Math.floor(new Date(last.startedAt).getTime() / 1000) : null;
    return {
      'Content-Type': 'application/json',
      'User-Agent': WEBHOOK_USER_AGENT,
      [WEBHOOK_HEADERS.signature]: `t=${timestamp ?? '<unix seconds>'},v1=<hex HMAC-SHA256 of "t.<raw body>" with the endpoint secret>`,
      [WEBHOOK_HEADERS.eventId]: delivery.eventId,
      [WEBHOOK_HEADERS.eventType]: delivery.eventType,
      [WEBHOOK_HEADERS.deliveryId]: delivery.id,
      [WEBHOOK_HEADERS.attempt]: String(last?.attempt ?? Math.max(delivery.attemptCount, 1)),
    };
  }

  /** Receiver code sample shown in the signature help panel. */
  verificationSample(): string {
    return [
      "const crypto = require('node:crypto');",
      "const express = require('express');",
      '',
      'const app = express();',
      'const secret = process.env.PAYFLOW_WEBHOOK_SECRET; // whsec_...',
      '',
      '// Verify against the raw bytes: do not parse JSON before checking the signature.',
      "app.post('/webhooks/payflow', express.raw({ type: 'application/json' }), (req, res) => {",
      `  const header = req.get('${WEBHOOK_HEADERS.signature}') || '';`,
      "  const parts = header.split(',').map((part) => part.split('='));",
      "  const timestamp = Number(parts.find(([key]) => key === 't')?.[1]);",
      "  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);",
      '',
      `  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > ${SIGNATURE_TOLERANCE_SECONDS}) {`,
      "    return res.status(400).send('stale or missing timestamp');",
      '  }',
      "  const expected = crypto.createHmac('sha256', secret)",
      "    .update(`${timestamp}.${req.body.toString('utf8')}`)",
      "    .digest('hex');",
      '  const valid = signatures.some((signature) =>',
      '    signature.length === expected.length &&',
      "    crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex')));",
      "  if (!valid) return res.status(400).send('invalid signature');",
      '',
      "  const event = JSON.parse(req.body.toString('utf8'));",
      `  // Deduplicate on event.id (also sent as ${WEBHOOK_HEADERS.eventId}): retries and replays reuse it.`,
      '  res.sendStatus(200);',
      '});',
    ].join('\n');
  }
}
