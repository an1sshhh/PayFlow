/** Webhook endpoints, deliveries and inbound gateway events (CONTRACT 12.4, 13.10). */
import { JsonObject } from './common.model';

export type WebhookEventType =
  | 'payment.pending'
  | 'payment.authorized'
  | 'payment.captured'
  | 'payment.failed'
  | 'payment.cancelled'
  | 'refund.pending'
  | 'refund.processed'
  | 'refund.failed'
  | 'webhook.test';

export type WebhookEndpointStatus = 'ENABLED' | 'DISABLED';
export type WebhookDeliveryStatus = 'PENDING' | 'DELIVERING' | 'SUCCEEDED' | 'RETRYING' | 'FAILED';
export type InboundEventStatus = 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED';

/** Subscribe an endpoint to every event type. */
export const WEBHOOK_ALL_EVENTS = '*';

export const SUBSCRIBABLE_WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = [
  'payment.pending',
  'payment.authorized',
  'payment.captured',
  'payment.failed',
  'payment.cancelled',
  'refund.pending',
  'refund.processed',
  'refund.failed',
];

export const WEBHOOK_DELIVERY_STATUSES: readonly WebhookDeliveryStatus[] = [
  'PENDING',
  'DELIVERING',
  'SUCCEEDED',
  'RETRYING',
  'FAILED',
];

/** Entry of `GET /webhooks/event-types`. */
export interface WebhookEventTypeInfo {
  type: WebhookEventType;
  description: string;
}

export interface WebhookEndpoint {
  id: string;
  merchantId: string;
  url: string;
  description: string | null;
  /** Event types, or `['*']` for all. */
  events: string[];
  status: WebhookEndpointStatus;
  secretLast4: string;
  previousSecretExpiresAt: string | null;
  lastDeliveryAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Create and rotate-secret responses: the only time the signing secret is returned. */
export interface WebhookEndpointWithSecret extends WebhookEndpoint {
  secret: string;
}

export interface CreateWebhookEndpointRequest {
  url: string;
  events: string[];
  description?: string;
}

export interface UpdateWebhookEndpointRequest {
  url?: string;
  events?: string[];
  description?: string;
  status?: WebhookEndpointStatus;
}

export interface WebhookEndpointListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  status?: WebhookEndpointStatus;
}

/** The event envelope exactly as it is sent to the merchant. */
export interface WebhookEventPayload {
  id: string;
  type: WebhookEventType;
  apiVersion: string;
  createdAt: string;
  merchantId: string;
  data: JsonObject;
}

export interface WebhookDeliveryAttempt {
  attempt: number;
  startedAt: string;
  durationMs: number;
  statusCode: number | null;
  success: boolean;
  error: string | null;
  responseBody: string | null;
}

export interface WebhookDelivery {
  id: string;
  merchantId: string;
  endpointId: string;
  url: string;
  eventId: string;
  eventType: WebhookEventType;
  paymentId: string | null;
  refundId: string | null;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  deliveredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  isReplay: boolean;
  replayOf: string | null;
  jobId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Detail response only. */
  payload?: WebhookEventPayload;
  /** Detail response only. */
  attempts?: WebhookDeliveryAttempt[];
}

export interface WebhookDeliveryListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  from?: string;
  to?: string;
  status?: WebhookDeliveryStatus[];
  endpointId?: string;
  eventType?: string[];
  eventId?: string;
  paymentId?: string;
  refundId?: string;
  isReplay?: boolean;
}

/** A callback (webhook) received from an acquirer; admin only. */
export interface InboundGatewayEvent {
  id: string;
  gatewayCode: string;
  eventId: string;
  type: string;
  gatewayRef: string | null;
  gatewayRefundRef: string | null;
  paymentId: string | null;
  refundId: string | null;
  merchantId: string | null;
  status: InboundEventStatus;
  error: string | null;
  payload: JsonObject;
  receivedCount: number;
  receivedAt: string;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InboundGatewayEventListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  gatewayCode?: string;
  status?: InboundEventStatus;
  type?: string;
  paymentId?: string;
}
