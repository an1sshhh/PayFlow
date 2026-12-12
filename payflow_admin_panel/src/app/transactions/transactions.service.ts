import { Injectable, inject } from '@angular/core';
import { ParamMap, Params } from '@angular/router';
import { Observable, catchError, of, shareReplay } from 'rxjs';

import type { BadgeTone, IconName, PfListItem, PfTimelineItem } from '../shared/components';
import {
  ApiResponse,
  AttemptStatus,
  CaptureMode,
  CapturePaymentRequest,
  CancelPaymentRequest,
  CardNetwork,
  CreatePaymentRequest,
  CreateRefundRequest,
  Currency,
  GATEWAY_CODES,
  Gateway,
  HealthStatus,
  LedgerTransaction,
  PAYMENT_METHOD_OPTIONS,
  PAYMENT_STATUSES,
  Payment,
  PaymentAttempt,
  PaymentDetail,
  PaymentEvent,
  PaymentEventType,
  PaymentListQuery,
  PaymentMethod,
  PaymentStatus,
  REFUNDABLE_PAYMENT_STATUSES,
  ROUTING_REJECTION_LABELS,
  ROUTING_STRATEGIES,
  ROUTING_STRATEGY_LABELS,
  Refund,
  RoutingDecision,
  RoutingSource,
  RoutingStrategy,
  SelectOption,
} from '../shared/models';
import { ApiError, ApiRequestOptions, ApiService, toData } from '../shared/services';
import {
  compact,
  formatMoney,
  formatPercent,
  fromMinorUnits,
  gatewayLabel,
  humanize,
  toIsoEndOfDayExclusive,
  toIsoStartOfDay,
  toMinorUnits,
} from '../shared/utils';

// ── View models ────────────────────────────────────────────────────────────

/** Raw values of the transactions filter form (amounts in major units, dates as yyyy-mm-dd). */
export interface PaymentFilterValue {
  q: string;
  status: string[];
  gatewayCode: string[];
  method: string[];
  from: string;
  to: string;
  amountMin: string;
  amountMax: string;
}

export const EMPTY_PAYMENT_FILTERS: PaymentFilterValue = {
  q: '',
  status: [],
  gatewayCode: [],
  method: [],
  from: '',
  to: '',
  amountMin: '',
  amountMax: '',
};

/** The outcome of a routing candidate as seen from the attempts of the payment. */
export type CandidateOutcome = AttemptStatus | 'NOT_TRIED';

/** One row of the routing decision table. `id` = gateway code (pf-table row key). */
export interface RoutingCandidateRow {
  id: string;
  gatewayCode: string;
  gatewayName: string;
  rank: number;
  /** 0-1 */
  score: number;
  /** 0-1 */
  successRate: number;
  sampleSize: number | null;
  avgLatencyMs: number | null;
  /** Minor units. */
  estimatedFee: number;
  /** Estimated fee in basis points of the amount. */
  costBps: number | null;
  /** Effective priority (1 = most preferred), or null when unknown. */
  priority: number | null;
  healthStatus: HealthStatus;
  selected: boolean;
  outcome: CandidateOutcome;
  /** Attempt number on this gateway (1-based), null when not tried. */
  attemptSequence: number | null;
  reasons: string[];
}

export interface RoutingRejectedRow {
  gatewayCode: string;
  gatewayName: string;
  reasonLabel: string;
  detail: string | null;
}

/** Everything the routing decision panel shows. */
export interface RoutingView {
  strategy: RoutingStrategy;
  strategyLabel: string;
  source: RoutingSource;
  sourceLabel: string;
  ruleId: string | null;
  ruleName: string | null;
  selected: string | null;
  selectedName: string;
  /** Gateway that finally processed the payment when it differs from the selected one. */
  completedOn: string | null;
  decidedAt: string;
  evaluationMs: number | null;
  /** Plain sentences: which gateway was selected and why. */
  explanation: string[];
  candidates: RoutingCandidateRow[];
  rejected: RoutingRejectedRow[];
}

/** One step of the attempt / fallback chain. */
export interface AttemptStep {
  id: string;
  sequence: number;
  gatewayCode: string;
  gatewayName: string;
  status: AttemptStatus;
  isFallback: boolean;
  routingRank: number | null;
  routingScore: number | null;
  latencyMs: number | null;
  gatewayRef: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryable: boolean;
  resolution: string | null;
  startedAt: string;
  completedAt: string | null;
  /** What happened next: "Fell back to <gateway>", "Payment captured", ... */
  nextStep: string;
}

/** Inputs of the Test Payment form, already validated (amount in major units as typed). */
export interface TestPaymentFormValue {
  amount: string;
  currency: Currency;
  method: PaymentMethod;
  cardNetwork: CardNetwork | null;
  cardLast4: string;
  upiVpa: string;
  bankCode: string;
  walletProvider: string;
  captureMode: CaptureMode;
  orderId: string;
  customerName: string;
  customerEmail: string;
  description: string;
  strategy: RoutingStrategy | null;
  preferredGateway: string | null;
  excludeGateways: string[];
  /** Optional http(s) URL the hosted checkout sends the customer to afterwards. */
  returnUrl: string;
}

/** The hosted checkout link of a PENDING payment, as the panel offers it. */
export interface CheckoutLink {
  url: string;
  expiresAt: string | null;
  /** True once `expiresAt` has passed: the link would be refused (open the payment again). */
  expired: boolean;
}

/** Error code of `POST /payments` when no acquirer has credentials (CONTRACT 8.2, 13.15). */
export const GATEWAY_NOT_CONFIGURED = 'GATEWAY_NOT_CONFIGURED';

// ── Labels and options ─────────────────────────────────────────────────────

const STRATEGY_REASON: Record<RoutingStrategy, string> = {
  SUCCESS_RATE: 'the highest recent success rate',
  LOWEST_COST: 'the lowest estimated gateway fee',
  PRIORITY: 'the configured gateway priority',
  WEIGHTED: 'a weighted score of success rate, cost, latency and priority',
};

const SOURCE_LABELS: Record<RoutingSource, string> = {
  REQUEST_OVERRIDE: 'Requested in the payment',
  RULE: 'Routing rule',
  MERCHANT_DEFAULT: 'Merchant default',
  PLATFORM_DEFAULT: 'Platform default',
};

const EVENT_STYLES: Record<PaymentEventType, { tone: BadgeTone; icon: IconName }> = {
  PAYMENT_CREATED: { tone: 'info', icon: 'plus' },
  ROUTING_DECIDED: { tone: 'primary', icon: 'routing' },
  ATTEMPT_STARTED: { tone: 'neutral', icon: 'send' },
  ATTEMPT_SUCCEEDED: { tone: 'success', icon: 'check-circle' },
  ATTEMPT_FAILED: { tone: 'navy', icon: 'x-circle' },
  ATTEMPT_TIMEOUT: { tone: 'warning', icon: 'clock' },
  ATTEMPT_PENDING: { tone: 'info', icon: 'clock' },
  FALLBACK_TRIGGERED: { tone: 'warning', icon: 'refresh' },
  PAYMENT_PENDING: { tone: 'info', icon: 'clock' },
  PAYMENT_AUTHORIZED: { tone: 'primary', icon: 'lock' },
  PAYMENT_CAPTURED: { tone: 'success', icon: 'check-circle' },
  PAYMENT_FAILED: { tone: 'navy', icon: 'x-circle' },
  PAYMENT_CANCELLED: { tone: 'neutral', icon: 'close' },
  CAPTURE_FAILED: { tone: 'warning', icon: 'alert-triangle' },
  VOID_FAILED: { tone: 'warning', icon: 'alert-triangle' },
  REFUND_CREATED: { tone: 'info', icon: 'refund' },
  REFUND_PROCESSED: { tone: 'success', icon: 'refund' },
  REFUND_FAILED: { tone: 'navy', icon: 'refund' },
  STATUS_SYNCED: { tone: 'neutral', icon: 'refresh' },
  GATEWAY_CALLBACK_RECEIVED: { tone: 'neutral', icon: 'webhook' },
  TIMEOUT_RESOLVED: { tone: 'neutral', icon: 'check' },
  PENDING_EXPIRED: { tone: 'navy', icon: 'clock' },
};

/** Statuses a listed payment can have (CREATED is never returned to callers). */
export const PAYMENT_STATUS_OPTIONS: SelectOption[] = PAYMENT_STATUSES.filter(
  (status) => status !== 'CREATED',
).map((status) => ({ value: status, label: humanize(status) }));

export const GATEWAY_OPTIONS: SelectOption[] = GATEWAY_CODES.map((code) => ({
  value: code,
  label: gatewayLabel(code),
}));

export const METHOD_OPTIONS: SelectOption[] = PAYMENT_METHOD_OPTIONS.map((option) => ({
  value: option.value,
  label: option.label,
}));

export const STRATEGY_OPTIONS: SelectOption[] = ROUTING_STRATEGIES.map((strategy) => ({
  value: strategy,
  label: ROUTING_STRATEGY_LABELS[strategy],
}));

const LIST_SORT_FIELDS = ['createdAt', 'amount', 'status'];

/**
 * Payments of the panel (CONTRACT 13.8): list, detail, capture / void / refund / sync,
 * test payments, and the mapping of API records to what the pages show (routing decision,
 * attempt chain, timeline, detail rows).
 */
@Injectable({ providedIn: 'root' })
export class TransactionsService {
  private readonly api = inject(ApiService);
  private gatewayCache$: Observable<Gateway[]> | null = null;

  // ── HTTP ──────────────────────────────────────────────────────────────────

  list(query: PaymentListQuery): Observable<ApiResponse<Payment[]>> {
    return this.api.get<Payment[]>('payments', query);
  }

  detail(paymentId: string, options: ApiRequestOptions = {}): Observable<PaymentDetail> {
    return this.api
      .get<PaymentDetail>(`payments/${encodeURIComponent(paymentId)}`, null, options)
      .pipe(toData());
  }

  create(body: CreatePaymentRequest, idempotencyKey: string): Observable<ApiResponse<Payment>> {
    return this.api.post<Payment>('payments', body, { idempotencyKey, skipErrorToast: true });
  }

  capture(
    paymentId: string,
    body: CapturePaymentRequest,
    idempotencyKey: string,
  ): Observable<ApiResponse<Payment>> {
    return this.api.post<Payment>(`payments/${encodeURIComponent(paymentId)}/capture`, body, {
      idempotencyKey,
      skipErrorToast: true,
    });
  }

  cancel(
    paymentId: string,
    body: CancelPaymentRequest,
    idempotencyKey: string,
  ): Observable<ApiResponse<Payment>> {
    return this.api.post<Payment>(`payments/${encodeURIComponent(paymentId)}/cancel`, body, {
      idempotencyKey,
    });
  }

  refund(
    paymentId: string,
    body: CreateRefundRequest,
    idempotencyKey: string,
  ): Observable<ApiResponse<Refund>> {
    return this.api.post<Refund>(`payments/${encodeURIComponent(paymentId)}/refunds`, body, {
      idempotencyKey,
      skipErrorToast: true,
    });
  }

  sync(paymentId: string): Observable<ApiResponse<Payment>> {
    return this.api.post<Payment>(`payments/${encodeURIComponent(paymentId)}/sync`);
  }

  /** Ledger postings of one payment (newest first). */
  ledgerTransactions(paymentId: string): Observable<LedgerTransaction[]> {
    return this.api
      .get<LedgerTransaction[]>(
        'ledger/transactions',
        { paymentId, limit: 50, sort: '-postedAt' },
        { skipErrorToast: true },
      )
      .pipe(toData());
  }

  /** Gateways (priority, names) - cached for the session; a failure yields an empty list. */
  gateways(): Observable<Gateway[]> {
    if (!this.gatewayCache$) {
      this.gatewayCache$ = this.api.get<Gateway[]>('gateways', null, { skipErrorToast: true }).pipe(
        toData(),
        catchError(() => {
          this.gatewayCache$ = null;
          return of<Gateway[]>([]);
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.gatewayCache$;
  }

  // ── List filters ──────────────────────────────────────────────────────────

  /** Filter form value -> API query. Invalid amounts are left out (the form flags them). */
  buildListQuery(
    filters: PaymentFilterValue,
    paging: { page: number; limit: number; sort: string },
  ): PaymentListQuery {
    const amountMin = toMinorUnits(filters.amountMin);
    const amountMax = toMinorUnits(filters.amountMax);
    const query: PaymentListQuery = {
      page: paging.page,
      limit: paging.limit,
      sort: paging.sort,
      q: filters.q.trim() || undefined,
      status: filters.status.length ? (filters.status as PaymentStatus[]) : undefined,
      gatewayCode: filters.gatewayCode.length ? filters.gatewayCode : undefined,
      method: filters.method.length ? (filters.method as PaymentMethod[]) : undefined,
      from: toIsoStartOfDay(filters.from),
      to: toIsoEndOfDayExclusive(filters.to),
      amountMin: amountMin ?? undefined,
      amountMax: amountMax ?? undefined,
    };
    return compact(query) as PaymentListQuery;
  }

  /** Reads filters + paging from the URL (`?status=FAILED&gatewayCode=razorpay&page=2`). */
  filtersFromParams(params: ParamMap): {
    filters: PaymentFilterValue;
    page: number;
    limit: number;
    sort: string;
  } {
    const list = (key: string, allowed: readonly string[]): string[] =>
      (params.get(key) ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => allowed.includes(value));
    const positive = (key: string, fallback: number): number => {
      const value = Number(params.get(key));
      return Number.isInteger(value) && value > 0 ? value : fallback;
    };
    const sort = params.get('sort') ?? '';
    return {
      filters: {
        q: params.get('q') ?? '',
        status: list('status', PAYMENT_STATUSES),
        gatewayCode: list('gatewayCode', GATEWAY_CODES),
        method: list(
          'method',
          PAYMENT_METHOD_OPTIONS.map((option) => option.value),
        ),
        from: params.get('from') ?? '',
        to: params.get('to') ?? '',
        amountMin: params.get('amountMin') ?? '',
        amountMax: params.get('amountMax') ?? '',
      },
      page: positive('page', 1),
      limit: Math.min(positive('limit', 20), 100),
      sort: LIST_SORT_FIELDS.includes(sort.replace(/^-/, '')) ? sort : '-createdAt',
    };
  }

  /** Filters + paging -> URL query params (empty values are dropped). */
  filtersToParams(
    filters: PaymentFilterValue,
    paging: { page: number; limit: number; sort: string },
  ): Params {
    const params: Params = {
      q: filters.q.trim() || null,
      status: filters.status.join(',') || null,
      gatewayCode: filters.gatewayCode.join(',') || null,
      method: filters.method.join(',') || null,
      from: filters.from || null,
      to: filters.to || null,
      amountMin: filters.amountMin || null,
      amountMax: filters.amountMax || null,
      page: paging.page > 1 ? paging.page : null,
      limit: paging.limit !== 20 ? paging.limit : null,
      sort: paging.sort !== '-createdAt' ? paging.sort : null,
    };
    return params;
  }

  activeFilterCount(filters: PaymentFilterValue): number {
    return [
      filters.q.trim(),
      filters.status.length,
      filters.gatewayCode.length,
      filters.method.length,
      filters.from,
      filters.to,
      filters.amountMin,
      filters.amountMax,
    ].filter(Boolean).length;
  }

  // ── Payment state helpers ───────────────────────────────────────────────

  /** Minor units that can still be refunded. */
  refundableAmount(payment: Payment): number {
    return Math.max(
      0,
      payment.amountCaptured - payment.amountRefunded - payment.amountRefundPending,
    );
  }

  canCapture(payment: Payment): boolean {
    return payment.status === 'AUTHORIZED';
  }

  canVoid(payment: Payment): boolean {
    return payment.status === 'AUTHORIZED' || payment.status === 'PENDING';
  }

  canRefund(payment: Payment): boolean {
    return (
      REFUNDABLE_PAYMENT_STATUSES.includes(payment.status) && this.refundableAmount(payment) > 0
    );
  }

  canSync(payment: Payment): boolean {
    return payment.gatewayCode !== null && payment.status === 'PENDING';
  }

  isPending(payment: Payment): boolean {
    return payment.status === 'PENDING';
  }

  /** "Card - Visa **** 4242", "UPI - asha@upi", "Net banking - HDFC". */
  methodLabel(payment: Payment): string {
    const method =
      PAYMENT_METHOD_OPTIONS.find((option) => option.value === payment.method)?.label ??
      humanize(payment.method);
    const details = payment.methodDetails;
    if (!details) {
      return method;
    }
    const extra =
      payment.method === 'card'
        ? [
            details.cardNetwork ? humanize(details.cardNetwork.toUpperCase()) : '',
            details.cardLast4 ? `**** ${details.cardLast4}` : '',
          ]
            .filter(Boolean)
            .join(' ')
        : (details.upiVpa ?? details.bankCode ?? details.walletProvider ?? '');
    return extra ? `${method} - ${extra}` : method;
  }

  /** Label / value rows of the payment detail card. */
  detailItems(payment: Payment, showMerchant: boolean): PfListItem[] {
    const items: PfListItem[] = [
      { label: 'Payment id', value: payment.id, type: 'code', copyable: true },
      { label: 'Order id', value: payment.orderId, type: 'code', copyable: !!payment.orderId },
      { label: 'Method', value: this.methodLabel(payment) },
      { label: 'Capture mode', value: humanize(payment.captureMode.toUpperCase()) },
      {
        label: 'Gateway',
        value: payment.gatewayCode ? gatewayLabel(payment.gatewayCode) : null,
        hint: payment.attemptCount > 1 ? `after ${payment.attemptCount} attempts` : null,
      },
      {
        label: 'Gateway reference',
        value: payment.gatewayRef,
        type: 'code',
        copyable: !!payment.gatewayRef,
      },
      {
        label: 'Customer',
        value: payment.customer?.name ?? null,
        hint: payment.customer?.email ?? null,
      },
      { label: 'Customer phone', value: payment.customer?.phone ?? null },
      {
        label: 'Source',
        value: payment.source === 'panel' ? 'Panel (test payment)' : 'Merchant API',
      },
      {
        label: 'Created by',
        value: `${humanize(payment.createdBy.type.toUpperCase())} ${payment.createdBy.id}`,
      },
      { label: 'Created', value: payment.createdAt, type: 'date' },
      { label: 'Authorized', value: payment.authorizedAt, type: 'date' },
      { label: 'Captured', value: payment.capturedAt, type: 'date' },
    ];
    if (payment.failedAt) {
      items.push({ label: 'Failed', value: payment.failedAt, type: 'date' });
    }
    if (payment.cancelledAt) {
      items.push({ label: 'Cancelled', value: payment.cancelledAt, type: 'date' });
    }
    if (payment.refundedAt) {
      items.push({ label: 'Fully refunded', value: payment.refundedAt, type: 'date' });
    }
    if (showMerchant) {
      items.push({ label: 'Merchant', value: payment.merchantId, type: 'code', copyable: true });
    }
    if (payment.idempotencyKey) {
      items.push({ label: 'Idempotency key', value: payment.idempotencyKey, type: 'code' });
    }
    if (payment.description) {
      items.push({ label: 'Description', value: payment.description, fullWidth: true });
    }
    const metadata = Object.entries(payment.metadata ?? {});
    if (metadata.length) {
      items.push({
        label: 'Metadata',
        value: metadata.map(([key, value]) => `${key}: ${value}`).join(', '),
        fullWidth: true,
      });
    }
    return items;
  }

  /** Money rows of the amounts card. */
  amountItems(payment: Payment): PfListItem[] {
    const currency = payment.currency;
    return [
      { label: 'Amount', value: payment.amount, type: 'money', currency },
      { label: 'Authorized', value: payment.amountAuthorized, type: 'money', currency },
      { label: 'Captured', value: payment.amountCaptured, type: 'money', currency },
      { label: 'Refunded', value: payment.amountRefunded, type: 'money', currency },
      {
        label: 'Refund pending',
        value: payment.amountRefundPending,
        type: 'money',
        currency,
      },
      { label: 'Refundable', value: this.refundableAmount(payment), type: 'money', currency },
      {
        label: 'Gateway fee',
        value: payment.fees?.gatewayFee ?? 0,
        type: 'money',
        currency,
      },
      {
        label: 'Platform fee',
        value: payment.fees?.platformFee ?? 0,
        type: 'money',
        currency,
      },
      {
        label: 'Net to merchant',
        value: Math.max(
          0,
          payment.amountCaptured - (payment.fees?.totalFee ?? 0) - payment.amountRefunded,
        ),
        type: 'money',
        currency,
        hint: 'Captured - fees - refunds',
      },
    ];
  }

  // ── Timeline ────────────────────────────────────────────────────────────

  timelineItems(events: readonly PaymentEvent[]): PfTimelineItem[] {
    return events.map((event) => {
      const style = EVENT_STYLES[event.type] ?? { tone: 'neutral', icon: 'circle' };
      const meta = [
        event.gatewayCode ? gatewayLabel(event.gatewayCode) : '',
        event.fromStatus && event.toStatus && event.fromStatus !== event.toStatus
          ? `${humanize(event.fromStatus)} -> ${humanize(event.toStatus)}`
          : '',
        `by ${event.actor.type.replace('_', ' ')}`,
      ]
        .filter(Boolean)
        .join(' | ');
      const tags: string[] = [];
      const latency = event.data?.['latencyMs'];
      if (typeof latency === 'number') {
        tags.push(`${latency} ms`);
      }
      const errorCode = event.data?.['errorCode'];
      if (typeof errorCode === 'string') {
        tags.push(errorCode);
      }
      return {
        id: event.id,
        title: humanize(event.type),
        description: event.message || null,
        timestamp: event.createdAt,
        tone: style.tone,
        icon: style.icon,
        meta,
        tags,
      };
    });
  }

  // ── Routing decision ────────────────────────────────────────────────────

  /**
   * Builds the routing panel from the decision stored on the payment, the gateways (for
   * priority and names) and the attempts (which candidates were tried, with what outcome).
   */
  routingView(
    decision: RoutingDecision | null,
    context: {
      amount: number;
      currency: Currency;
      gateways: readonly Gateway[];
      attempts: readonly PaymentAttempt[];
      finalGateway: string | null;
    },
  ): RoutingView | null {
    if (!decision) {
      return null;
    }
    const gatewayByCode = new Map(context.gateways.map((gateway) => [gateway.code, gateway]));
    const nameOf = (code: string): string => gatewayByCode.get(code)?.name ?? gatewayLabel(code);
    const lastAttemptOn = (code: string): PaymentAttempt | undefined =>
      [...context.attempts].reverse().find((attempt) => attempt.gatewayCode === code);
    const selected = decision.selected ?? decision.candidates[0]?.gatewayCode ?? null;

    const candidates: RoutingCandidateRow[] = [...decision.candidates]
      .sort((a, b) => a.rank - b.rank)
      .map((candidate) => {
        const attempt = lastAttemptOn(candidate.gatewayCode);
        const costBps =
          candidate.costBps ??
          (context.amount > 0
            ? Math.round((candidate.estimatedFee * 10000) / context.amount)
            : null);
        return {
          id: candidate.gatewayCode,
          gatewayCode: candidate.gatewayCode,
          gatewayName: nameOf(candidate.gatewayCode),
          rank: candidate.rank,
          score: candidate.score,
          successRate: candidate.successRate,
          sampleSize: candidate.sampleSize ?? null,
          avgLatencyMs: candidate.avgLatencyMs ?? null,
          estimatedFee: candidate.estimatedFee,
          costBps,
          priority:
            candidate.priority ?? gatewayByCode.get(candidate.gatewayCode)?.priority ?? null,
          healthStatus: candidate.healthStatus,
          selected: candidate.gatewayCode === selected,
          outcome: attempt ? attempt.status : 'NOT_TRIED',
          attemptSequence: attempt ? attempt.sequence : null,
          reasons: candidate.reasons ?? [],
        };
      });

    const rejected: RoutingRejectedRow[] = decision.rejected.map((item) => ({
      gatewayCode: item.gatewayCode,
      gatewayName: nameOf(item.gatewayCode),
      reasonLabel: ROUTING_REJECTION_LABELS[item.reason] ?? humanize(item.reason),
      detail: item.detail ?? null,
    }));

    const completedOn =
      context.finalGateway && selected && context.finalGateway !== selected
        ? context.finalGateway
        : null;

    return {
      strategy: decision.strategy,
      strategyLabel: ROUTING_STRATEGY_LABELS[decision.strategy] ?? humanize(decision.strategy),
      source: decision.source,
      sourceLabel: SOURCE_LABELS[decision.source] ?? humanize(decision.source),
      ruleId: decision.ruleId,
      ruleName: decision.ruleName,
      selected,
      selectedName: selected ? nameOf(selected) : 'None',
      completedOn,
      decidedAt: decision.decidedAt,
      evaluationMs: decision.evaluationMs ?? null,
      explanation: this.routingExplanation(decision, candidates, rejected, {
        currency: context.currency,
        completedOn: completedOn ? nameOf(completedOn) : null,
      }),
      candidates,
      rejected,
    };
  }

  private routingExplanation(
    decision: RoutingDecision,
    candidates: readonly RoutingCandidateRow[],
    rejected: readonly RoutingRejectedRow[],
    context: { currency: Currency; completedOn: string | null },
  ): string[] {
    const lines: string[] = [];
    const source =
      decision.source === 'RULE'
        ? `matched routing rule "${decision.ruleName ?? decision.ruleId ?? 'unnamed'}"`
        : decision.source === 'REQUEST_OVERRIDE'
          ? 'was requested in the payment itself'
          : decision.source === 'MERCHANT_DEFAULT'
            ? "is the merchant's default"
            : 'is the platform default';
    lines.push(
      `Strategy "${ROUTING_STRATEGY_LABELS[decision.strategy] ?? humanize(decision.strategy)}" was applied because it ${source}.`,
    );

    const first = candidates.find((candidate) => candidate.selected) ?? candidates[0];
    if (!first) {
      lines.push(
        rejected.length
          ? `No gateway could take this payment: all ${rejected.length} gateways were rejected (see below), so the payment failed with "No gateway available".`
          : 'No gateway was eligible for this payment.',
      );
      return lines;
    }
    const facts = [
      `score ${first.score.toFixed(4)}`,
      `success rate ${formatPercent(first.successRate)}`,
      `estimated fee ${formatMoney(first.estimatedFee, context.currency)}`,
    ];
    if (first.priority !== null) {
      facts.push(`priority ${first.priority}`);
    }
    lines.push(
      candidates.length > 1
        ? `${first.gatewayName} ranked first of ${candidates.length} eligible gateways on ${STRATEGY_REASON[decision.strategy] ?? 'the strategy score'} (${facts.join(', ')}).`
        : `${first.gatewayName} was the only eligible gateway (${facts.join(', ')}).`,
    );
    if (candidates.length > 1) {
      const order = candidates.map((candidate) => candidate.gatewayName).join(' -> ');
      lines.push(`Fallback order if a gateway is unavailable or times out: ${order}.`);
    }
    if (rejected.length) {
      lines.push(
        `${rejected.length} gateway${rejected.length > 1 ? 's were' : ' was'} not considered: ${rejected
          .map((row) => `${row.gatewayName} (${row.reasonLabel.toLowerCase()})`)
          .join(', ')}.`,
      );
    }
    if (context.completedOn) {
      lines.push(`The payment was completed on ${context.completedOn} after a fallback.`);
    }
    return lines;
  }

  // ── Attempt chain ───────────────────────────────────────────────────────

  attemptSteps(attempts: readonly PaymentAttempt[], payment: Payment): AttemptStep[] {
    const ordered = [...attempts].sort((a, b) => a.sequence - b.sequence);
    return ordered.map((attempt, index) => {
      const next = ordered[index + 1];
      let nextStep: string;
      if (next) {
        nextStep = `Fell back to ${gatewayLabel(next.gatewayCode)}`;
      } else if (attempt.status === 'SUCCESS') {
        nextStep = attempt.capture ? 'Payment captured' : 'Payment authorized';
      } else if (attempt.status === 'PENDING') {
        nextStep = 'Waiting for the gateway to confirm';
      } else if (attempt.status === 'FAILED' && attempt.error && !attempt.error.retryable) {
        nextStep = 'Declined: not retried on another gateway';
      } else if (attempt.status === 'INITIATED') {
        nextStep = 'In progress';
      } else {
        nextStep = payment.status === 'FAILED' ? 'No gateway left: payment failed' : 'Last attempt';
      }
      return {
        id: attempt.id,
        sequence: attempt.sequence,
        gatewayCode: attempt.gatewayCode,
        gatewayName: gatewayLabel(attempt.gatewayCode),
        status: attempt.status,
        isFallback: attempt.isFallback,
        routingRank: attempt.routingRank,
        routingScore: attempt.routingScore,
        latencyMs: attempt.latencyMs,
        gatewayRef: attempt.gatewayRef,
        errorCode: attempt.error?.code ?? null,
        errorMessage: attempt.error?.message || null,
        retryable: attempt.error?.retryable ?? false,
        resolution: attempt.resolution,
        startedAt: attempt.startedAt,
        completedAt: attempt.completedAt,
        nextStep,
      };
    });
  }

  // ── Test payment ────────────────────────────────────────────────────────

  /** Form value -> body of `POST /payments`; `null` when the amount is not valid. */
  buildCreatePaymentRequest(value: TestPaymentFormValue): CreatePaymentRequest | null {
    const amount = toMinorUnits(value.amount);
    if (amount === null || amount < 1) {
      return null;
    }
    const methodDetails = compact({
      cardNetwork: value.method === 'card' ? (value.cardNetwork ?? undefined) : undefined,
      cardLast4: value.method === 'card' ? value.cardLast4.trim() : undefined,
      upiVpa: value.method === 'upi' ? value.upiVpa.trim() : undefined,
      bankCode: value.method === 'netbanking' ? value.bankCode.trim() : undefined,
      walletProvider: value.method === 'wallet' ? value.walletProvider.trim() : undefined,
    });
    const customer = compact({
      name: value.customerName.trim(),
      email: value.customerEmail.trim(),
    });
    const routing = compact({
      strategy: value.strategy ?? undefined,
      preferredGateway: value.preferredGateway ?? undefined,
      excludeGateways: value.excludeGateways,
    });
    const body: CreatePaymentRequest = {
      amount,
      currency: value.currency,
      method: value.method,
      captureMode: value.captureMode,
    };
    if (Object.keys(methodDetails).length) {
      body.methodDetails = methodDetails;
    }
    if (value.orderId.trim()) {
      body.orderId = value.orderId.trim();
    }
    if (Object.keys(customer).length) {
      body.customer = customer;
    }
    if (value.description.trim()) {
      body.description = value.description.trim();
    }
    if (Object.keys(routing).length) {
      body.routing = routing;
    }
    if (value.returnUrl.trim()) {
      body.returnUrl = value.returnUrl.trim();
    }
    return body;
  }

  // ── Acquirer checkout and configuration ─────────────────────────────────

  /**
   * The hosted checkout link of a PENDING payment (`nextAction.type === 'redirect'`), or null.
   * Only http(s) URLs are offered; anything else is ignored.
   */
  checkoutLink(
    payment: Pick<Payment, 'status' | 'nextAction'>,
    now = Date.now(),
  ): CheckoutLink | null {
    const action = payment.nextAction;
    if (payment.status !== 'PENDING' || !action || action.type !== 'redirect' || !action.url) {
      return null;
    }
    let parsed: URL;
    try {
      parsed = new URL(action.url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const expiresAt = action.expiresAt ?? null;
    const expiry = expiresAt ? new Date(expiresAt).getTime() : Number.NaN;
    return {
      url: parsed.toString(),
      expiresAt,
      expired: Number.isFinite(expiry) && expiry <= now,
    };
  }

  /** `503 GATEWAY_NOT_CONFIGURED`: no acquirer has credentials on the API server. */
  isNotConfiguredError(error: Pick<ApiError, 'code'>): boolean {
    return error.code === GATEWAY_NOT_CONFIGURED;
  }

  /**
   * "<Gateway name>: not configured" lines from `error.details.gateways` of a GATEWAY_NOT_CONFIGURED
   * error (gateway code -> status word; never a secret).
   */
  notConfiguredGateways(details: Record<string, unknown> | null | undefined): string[] {
    const gateways = details?.['gateways'];
    if (!gateways || typeof gateways !== 'object' || Array.isArray(gateways)) {
      return [];
    }
    return Object.entries(gateways as Record<string, unknown>)
      .filter(([, status]) => typeof status === 'string')
      .map(([code, status]) => `${gatewayLabel(code)}: ${String(status)}`);
  }

  /** Enabled gateways whose credentials are configured (the ones a payment can use). */
  usableGateways(gateways: readonly Gateway[]): Gateway[] {
    return gateways.filter(
      (gateway) => gateway.enabled && gateway.configuration?.configured === true,
    );
  }

  /** Options of the test payment's gateway pickers, from the live gateway list. */
  gatewayPickerOptions(gateways: readonly Gateway[]): SelectOption[] {
    return [...gateways]
      .sort((a, b) => a.priority - b.priority)
      .map((gateway) => ({
        value: gateway.code,
        label:
          gateway.configuration?.configured === false
            ? `${gateway.name} (not configured)`
            : gateway.enabled
              ? gateway.name
              : `${gateway.name} (disabled)`,
      }));
  }

  /** Major-unit text of an amount, for pre-filling amount inputs. */
  toAmountInput(minorUnits: number): string {
    return fromMinorUnits(minorUnits);
  }

  /** Short sentence describing the outcome of a created payment. */
  outcomeSummary(payment: Payment): string {
    const amount = formatMoney(payment.amount, payment.currency);
    const gateway = payment.gatewayCode ? gatewayLabel(payment.gatewayCode) : 'no gateway';
    const attempts =
      payment.attemptCount > 1 ? ` after ${payment.attemptCount} attempts (fallback)` : '';
    switch (payment.status) {
      case 'CAPTURED':
        return `${amount} was captured on ${gateway}${attempts}.`;
      case 'AUTHORIZED':
        return `${amount} was authorized on ${gateway}${attempts}; capture it from the payment page.`;
      case 'PENDING':
        return this.checkoutLink(payment)
          ? `${gateway} is waiting for the customer: open the hosted checkout page to pay, then refresh the status.`
          : `${gateway} holds the payment as pending; PayFlow checks it again until it is final.`;
      case 'FAILED':
        return `The payment failed${payment.failure ? `: ${payment.failure.message || humanize(payment.failure.code)}` : ''}.`;
      default:
        return `The payment is ${humanize(payment.status).toLowerCase()}.`;
    }
  }
}

/** Label of a candidate outcome badge. */
export function candidateOutcomeLabel(outcome: CandidateOutcome): string {
  return outcome === 'NOT_TRIED' ? 'Not tried' : humanize(outcome);
}
