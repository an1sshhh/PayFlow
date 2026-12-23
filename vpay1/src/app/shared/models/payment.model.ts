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
import { RoutingDecision } from './routing.model';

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
  | GatewayErrorCode
  | 'NO_GATEWAY_AVAILABLE'
  | 'ALL_GATEWAYS_FAILED'
  | 'PENDING_EXPIRED'
  /** A staff user closed a stuck CREATED / PENDING payment ('Update Status'). */
  | 'MANUALLY_CLOSED'
  /** A merchant monitoring rule refused the payment at creation (`details.rule`). */
  | 'RISK_RULE_BLOCKED'
  /** A merchant velocity limit refused the payment at creation (`details.scope` ...). */
  | 'VELOCITY_LIMIT_EXCEEDED';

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
  | 'PENDING_EXPIRED'
  /** The hosted checkout had no allowed method and was opened without a restriction. */
  | 'CHECKOUT_METHODS_UNRESTRICTED'
  /** The paid method differs from the declared one or is outside the allowed ones (outcome kept). */
  | 'PAID_METHOD_MISMATCH'
  /** Refused at creation by a merchant monitoring rule (`data.rule`). */
  | 'RISK_RULE_BLOCKED'
  /** Refused at creation by a merchant velocity limit. */
  | 'VELOCITY_LIMIT_EXCEEDED'
  /** A velocity threshold was reached; the payment went on (`data.thresholds`). */
  | 'VELOCITY_THRESHOLD_REACHED'
  /** A chargeback was raised (`data.chargebackId`, `data.amount`, `data.reason`). */
  | 'CHARGEBACK_OPENED'
  /** A chargeback was resolved (`data.outcome`: WON | LOST). */
  | 'CHARGEBACK_RESOLVED';

/** Statuses a staff user may close a stuck payment to (`POST /payments/:id/status`). */
export type ManualCloseStatus = 'FAILED' | 'CANCELLED';

/** Body of `POST /payments/:id/status`: close a stuck CREATED / PENDING payment by hand. */
export interface ChangePaymentStatusRequest {
  status: ManualCloseStatus;
  note: string;
  /** Send the merchant webhook (`payment.failed` / `payment.cancelled`). */
  notifyMerchant: boolean;
}

export type ChargebackStatus = 'OPEN' | 'WON' | 'LOST';
export type ChargebackOutcome = Exclude<ChargebackStatus, 'OPEN'>;

/** `GET /payments/:id/chargeback`: case tracking only (no ledger posting, payment unchanged). */
export interface Chargeback {
  id: string;
  paymentId: string;
  merchantId: string;
  /** Disputed amount, minor units. */
  amount: number;
  currency: Currency;
  status: ChargebackStatus;
  reason: string;
  resolutionNote: string | null;
  createdBy: ActorRef;
  resolvedBy: ActorRef | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateChargebackRequest {
  reason: string;
  /** Minor units; omitted = captured minus refunded. */
  amount?: number;
}

export interface ResolveChargebackRequest {
  status: ChargebackOutcome;
  resolutionNote: string;
}

export interface PaymentMethodDetails {
  cardNetwork: CardNetwork | null;
  cardLast4: string | null;
  upiVpa: string | null;
  bankCode: string | null;
  walletProvider: string | null;
}

/**
 * The method the customer actually paid with, as the acquirer reported it (CONTRACT 8.8). Null
 * until a successful attempt names it; stays null on a payment that failed or was cancelled unpaid.
 */
export interface PaidMethod {
  /** Null for an acquirer method PayFlow has no name for (see acquirerMethod). */
  method: PaymentMethod | null;
  /** The acquirer's own method name, e.g. card, netbanking, emi. */
  acquirerMethod: string | null;
  /** Bank master code (or the acquirer's code upper-cased when it maps to no master). */
  bankCode: string | null;
  /** Wallet master code (same rule as bankCode). */
  walletCode: string | null;
  /** Upper-case network, e.g. VISA, MASTERCARD, RUPAY, AMEX. */
  cardNetwork: string | null;
  cardType: 'CREDIT' | 'DEBIT' | 'PREPAID' | null;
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
  /** Why a risk control refused the payment (CONTRACT 8.9); null otherwise. */
  details?: JsonObject | null;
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
  /** What the customer actually paid with (CONTRACT 8.8); null until known. */
  paidMethod: PaidMethod | null;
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
