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
  eventId: 'X-PayFlow-Event-Id',
  eventType: 'X-PayFlow-Event-Type',
  deliveryId: 'X-PayFlow-Delivery-Id',
  attempt: 'X-PayFlow-Attempt',
} as const;

export const WEBHOOK_USER_AGENT = 'PayFlow-Webhooks/1.0';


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
  ): Observable<ApiResponse<WebhookEndpoint>> {
    return this.api.post<WebhookEndpoint>('webhooks/endpoints', body, options);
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

  requestHeaders(delivery: WebhookDelivery): Record<string, string> {
    const attempts = delivery.attempts ?? [];
    const last = attempts.length ? attempts[attempts.length - 1] : null;
    return {
      'Content-Type': 'application/json',
      'User-Agent': WEBHOOK_USER_AGENT,
      [WEBHOOK_HEADERS.eventId]: delivery.eventId,
      [WEBHOOK_HEADERS.eventType]: delivery.eventType,
      [WEBHOOK_HEADERS.deliveryId]: delivery.id,
      [WEBHOOK_HEADERS.attempt]: String(last?.attempt ?? Math.max(delivery.attemptCount, 1)),
    };
  }

}
