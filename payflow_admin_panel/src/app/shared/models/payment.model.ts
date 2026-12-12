/** Payments, attempts, timeline events and refunds (CONTRACT 8, 13.8, 13.9, 13.15, 14). */
import {
  ActorRef,
  CaptureMode,
  CardNetwork,
  Currency,
  JsonObject,
  JsonValue,
  Metadata,
  PaymentMethod,
} from './common.model';
import { GatewayErrorCode } from './gateway.model';
import { RoutingDecision, RoutingStrategy } from './routing.model';

export type PaymentStatus =
  | 'CREATED'
  | 'PENDING'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'FAILED'
  | 'CANCELLED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED';

export type RefundStatus = 'PENDING' | 'PROCESSED' | 'FAILED';
export type AttemptStatus = 'INITIATED' | 'SUCCESS' | 'FAILED' | 'PENDING' | 'TIMEOUT';
export type AttemptResolution = 'SUCCESS' | 'FAILED' | 'VOIDED';
export type PaymentSource = 'api' | 'panel';
export type PaymentFailureCode =
  GatewayErrorCode | 'NO_GATEWAY_AVAILABLE' | 'ALL_GATEWAYS_FAILED' | 'PENDING_EXPIRED';

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'CREATED',
  'PENDING',
  'AUTHORIZED',
  'CAPTURED',
  'FAILED',
  'CANCELLED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];
export const REFUND_STATUSES: readonly RefundStatus[] = ['PENDING', 'PROCESSED', 'FAILED'];
/** A refund can be created while the payment is in one of these statuses. */
export const REFUNDABLE_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'PARTIALLY_REFUNDED',
];
export const TERMINAL_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'FAILED',
  'CANCELLED',
  'REFUNDED',
];

export type PaymentEventType =
  | 'PAYMENT_CREATED'
  | 'ROUTING_DECIDED'
  | 'ATTEMPT_STARTED'
  | 'ATTEMPT_SUCCEEDED'
  | 'ATTEMPT_FAILED'
  | 'ATTEMPT_TIMEOUT'
  | 'ATTEMPT_PENDING'
  | 'FALLBACK_TRIGGERED'
  | 'PAYMENT_PENDING'
  | 'PAYMENT_AUTHORIZED'
  | 'PAYMENT_CAPTURED'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_CANCELLED'
  | 'CAPTURE_FAILED'
  | 'VOID_FAILED'
  | 'REFUND_CREATED'
  | 'REFUND_PROCESSED'
  | 'REFUND_FAILED'
  | 'STATUS_SYNCED'
  | 'GATEWAY_CALLBACK_RECEIVED'
  | 'TIMEOUT_RESOLVED'
  | 'PENDING_EXPIRED';

export interface PaymentMethodDetails {
  cardNetwork: CardNetwork | null;
  cardLast4: string | null;
  upiVpa: string | null;
  bankCode: string | null;
  walletProvider: string | null;
}

export interface PaymentCustomer {
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface PaymentFees {
  gatewayFee: number;
  platformFee: number;
  totalFee: number;
}

export interface PaymentFailure {
  code: PaymentFailureCode;
  message: string;
  gatewayCode: string | null;
  retryable: boolean;
}

/**
 * What the customer must do to finish a PENDING payment: open the PayFlow-hosted checkout page
 * (CONTRACT 7.4). Cleared when the payment leaves PENDING.
 */
export interface PaymentNextAction {
  type: 'redirect';
  /** `<PUBLIC_BASE_URL>/checkout/<paymentId>?token=...` - a short-lived signed link. */
  url: string;
  expiresAt: string | null;
}

/** All amounts are integer minor units (paise). */
export interface Payment {
  id: string;
  merchantId: string;
  orderId: string | null;
  amount: number;
  currency: Currency;
  amountAuthorized: number;
  amountCaptured: number;
  amountRefunded: number;
  amountRefundPending: number;
  status: PaymentStatus;
  method: PaymentMethod;
  methodDetails: PaymentMethodDetails;
  captureMode: CaptureMode;
  customer: PaymentCustomer;
  description: string | null;
  metadata: Metadata;
  gatewayCode: string | null;
  gatewayRef: string | null;
  nextAction: PaymentNextAction | null;
  /** Where the hosted checkout sends the customer afterwards. */
  returnUrl: string | null;
  routing: RoutingDecision | null;
  attemptCount: number;
  fees: PaymentFees;
  failure: PaymentFailure | null;
  idempotencyKey: string | null;
  source: PaymentSource;
  createdBy: ActorRef;
  authorizedAt: string | null;
  capturedAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
  refundedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentAttemptError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface PaymentAttempt {
  id: string;
  paymentId: string;
  merchantId: string;
  gatewayCode: string;
  sequence: number;
  isFallback: boolean;
  routingRank: number | null;
  routingScore: number | null;
  status: AttemptStatus;
  amount: number;
  currency: Currency;
  method: PaymentMethod;
  capture: boolean;
  gatewayRef: string | null;
  error: PaymentAttemptError | null;
  latencyMs: number | null;
  /** Set for attempts that timed out and were resolved later. */
  resolution: AttemptResolution | null;
  resolvedAt: string | null;
  rawResponse: JsonValue;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One entry of the payment timeline. */
export interface PaymentEvent {
  id: string;
  paymentId: string;
  merchantId: string;
  type: PaymentEventType;
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus | null;
  gatewayCode: string | null;
  attemptId: string | null;
  refundId: string | null;
  message: string;
  data: JsonObject;
  actor: ActorRef;
  createdAt: string;
}

export interface RefundFailure {
  code: string;
  message: string;
  retryable: boolean;
}

export interface Refund {
  id: string;
  paymentId: string;
  merchantId: string;
  gatewayCode: string;
  gatewayRef: string;
  gatewayRefundRef: string | null;
  amount: number;
  currency: Currency;
  status: RefundStatus;
  reason: string | null;
  metadata: Metadata;
  failure: RefundFailure | null;
  idempotencyKey: string | null;
  createdBy: ActorRef;
  processedAt: string | null;
  failedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** `GET /payments/:id` - everything the detail page needs in one call. */
export interface PaymentDetail extends Payment {
  attempts: PaymentAttempt[];
  events: PaymentEvent[];
  refunds: Refund[];
}

/** `GET /refunds/:id` */
export interface RefundDetail extends Refund {
  payment: Payment;
}

export interface CreatePaymentRoutingInput {
  strategy?: RoutingStrategy;
  preferredGateway?: string;
  excludeGateways?: string[];
}

/** Body of `POST /payments` (the panel's Test Payment page). */
export interface CreatePaymentRequest {
  /** Minor units, 1..100000000000. */
  amount: number;
  currency?: Currency;
  method: PaymentMethod;
  methodDetails?: Partial<{
    cardNetwork: CardNetwork;
    cardLast4: string;
    upiVpa: string;
    bankCode: string;
    walletProvider: string;
  }>;
  captureMode?: CaptureMode;
  orderId?: string;
  customer?: Partial<{ name: string; email: string; phone: string }>;
  description?: string;
  metadata?: Metadata;
  routing?: CreatePaymentRoutingInput;
  /** http(s) URL, max 2048: where the hosted checkout sends the customer afterwards. */
  returnUrl?: string;
}

export interface CapturePaymentRequest {
  /** Minor units; omitted = the full authorized amount. */
  amount?: number;
}

export interface CancelPaymentRequest {
  reason?: string;
}

export interface CreateRefundRequest {
  /** Minor units; omitted = everything that is still refundable. */
  amount?: number;
  reason?: string;
  metadata?: Metadata;
}

export interface PaymentListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  from?: string;
  to?: string;
  status?: PaymentStatus[];
  method?: PaymentMethod[];
  gatewayCode?: string[];
  currency?: Currency;
  source?: PaymentSource;
  amountMin?: number;
  amountMax?: number;
  orderId?: string;
  /** Exact payment id, order id or gateway reference, or part of the customer email. */
  q?: string;
}

export interface RefundListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  from?: string;
  to?: string;
  status?: RefundStatus[];
  paymentId?: string;
  gatewayCode?: string;
}
