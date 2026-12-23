import { Injectable, inject } from '@angular/core';
import { ParamMap } from '@angular/router';
import { EMPTY, Observable, catchError, expand, map, of, reduce, shareReplay } from 'rxjs';

import type { BadgeTone, IconName, PfTimelineItem } from '../shared/components';
import {
  ApiResponse,
  AttemptStatus,
  CARD_NETWORK_OPTIONS,
  CaptureMode,
  CapturePaymentRequest,
  CancelPaymentRequest,
  CardNetwork,
  ChangePaymentStatusRequest,
  Chargeback,
  ChargebackOutcome,
  CreateChargebackRequest,
  CreatePaymentRequest,
  CreateRefundRequest,
  Currency,
  GatewayOption,
  HealthStatus,
  LedgerTransaction,
  ManualCloseStatus,
  PAYMENT_METHOD_OPTIONS,
  PAYMENT_STATUSES,
  PaidMethod,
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
  Refund,
  RefundStatus,
  ResolveChargebackRequest,
  RoutingDecision,
  SelectOption,
  WebhookDelivery,
  WebhookDeliveryStatus,
  routingSourceLabel,
  routingStrategyLabel,
} from '../shared/models';
import {
  ApiError,
  ApiRequestOptions,
  ApiService,
  GatewayOptionsService,
  toData,
} from '../shared/services';
import {
  CsvColumn,
  DatePresetKey,
  compact,
  formatDateTime,
  formatDisplayDateTime,
  formatDisplayDateTimeSeconds,
  formatMoney,
  formatPercent,
  fromMinorUnits,
  gatewayLabel,
  humanize,
  presetRangeValues,
  toApiRange,
  toCsv,
  toMinorUnits,
  validateDateRange,
} from '../shared/utils';
import {
  EXTENDED_SEARCH_LABELS,
  ExtendedSearch,
  ExtendedSearchKey,
  ExtraTransactionFilters,
  SearchChip,
  TransactionSearchRequest,
} from './transactions.models';

// ── List: filters, rows, export ───────────────────────────────────────────

/** Main filter bar of the Transactions list (dates are pf-date-picker values, 'YYYY-MM-DD'). */
export interface TransactionFilters {
  preset: DatePresetKey;
  from: string;
  to: string;
  status: string[];
  gatewayCode: string[];
  method: string[];
}

/** Fields of the 'Advanced Search' modal (text as typed). */
export interface AdvancedSearch {
  transactionId: string;
  orderId: string;
  email: string;
  amount: string;
}

export type AdvancedSearchKey = keyof AdvancedSearch;

/** One removable chip of the 'Advanced search:' row. */
export interface AdvancedChip {
  key: AdvancedSearchKey;
  label: string;
  value: string;
}

export interface ListPaging {
  page: number;
  limit: number;
  sort: string;
}

/** One row of the Transactions table: display text only ('-' when missing). */
export interface TransactionRow {
  id: string;
  status: PaymentStatus;
  transactionId: string;
  orderId: string;
  merchantId: string;
  merchantName: string;
  email: string;
  mobile: string;
  customerName: string;
  amount: string;
  acquirerName: string;
  acquirerOrderId: string;
  paymentType: string;
  orderSource: string;
  cardBrand: string;
  currency: string;
  /** Display date ('dd MMM yyyy, HH:mm'). */
  startDate: string;
  /** Raw ISO creation time (the CSV formats it as TRANSACTION_DATE_FORMAT). */
  createdAt: string;
  failureReason: string;
  failureCode: string;
  firstName: string;
  lastName: string;
  xClientIp: string;
  terminalName: string;
  upi: string;
  cardLast4: string;
  failureSource: string;
}

export const EMPTY_ADVANCED_SEARCH: AdvancedSearch = {
  transactionId: '',
  orderId: '',
  email: '',
  amount: '',
};

export const ADVANCED_SEARCH_LABELS: Record<AdvancedSearchKey, string> = {
  transactionId: 'Transaction ID',
  orderId: 'Order ID',
  email: 'Email',
  amount: 'Amount',
};

export const TRANSACTIONS_PAGE_SIZE = 10;
export const TRANSACTIONS_SORT = '-createdAt';
/** The list re-runs silently this often (page 1, nothing loading, no unapplied changes). */
export const TRANSACTIONS_POLL_MS = 13000;
export const EXPORT_PAGE_SIZE = 100;
export const EXPORT_MAX_ROWS = 5000;

export const AMOUNT_FORMAT_ERROR =
  'Amount must be a number with up to 2 decimals, e.g. 1500 or 1,500.50.';
export const ID_AND_EMAIL_WARNING =
  'Only one of Transaction ID or Email can be searched at a time; Transaction ID was used.';
export const UNAPPLIED_EXPORT_WARNING =
  'You have unapplied filter changes. Click Search first, then Export.';
/**
 * Display label of an event or refund actor type: 'api_key' -> 'API key', 'gateway' -> 'Gateway'
 * (acronyms kept, as everywhere in the UI).
 */
export function actorTypeLabel(type: string): string {
  return humanize(type.toUpperCase()).replace(/^Api\b/, 'API');
}

/** Date format of the 'Transaction Start Date' CSV column only (the UI uses the shared format). */
export const TRANSACTION_DATE_FORMAT = 'dd/MM/yyyy, HH:mm:ss';

const AMOUNT_TEXT = /^-?(\d+\.?\d{0,2}|\.\d{1,2})$/;
const GATEWAY_CODE_TEXT = /^[a-z0-9_]{1,40}$/;
const DATE_VALUE = /^(\d{4}-\d{2}-\d{2})/;

// ── Transaction view ──────────────────────────────────────────────────────

/** One row of the 'Audit Trail' table (from the payment events). */
export interface AuditRow {
  id: string;
  executedAt: string;
  message: string;
  prevStatus: PaymentStatus | null;
  status: PaymentStatus | null;
  executedBy: string;
}

/** One row of the 'Refund Details' table (amounts in minor units). */
export interface RefundRow {
  id: string;
  createdAt: string;
  amount: number;
  totalAmount: number;
  remainingAmount: number;
  currency: Currency;
  reason: string;
  status: RefundStatus;
}

/** One row of the 'Webhook Details' table. */
export interface WebhookRow {
  id: string;
  createdAt: string;
  event: string;
  endpoint: string;
  response: string;
  attempts: string;
  status: WebhookDeliveryStatus;
}

/** Statuses for which the 'Refund Details' panel is shown. */
export const REFUND_PANEL_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

/** Webhook deliveries the API can replay (CONTRACT 13.11). */
const REPLAYABLE_DELIVERY_STATUSES: readonly WebhookDeliveryStatus[] = ['SUCCEEDED', 'FAILED'];

/** Statuses a payment may carry a chargeback raised in (docs/CONTRACT.md 8.11). */
const CHARGEBACK_PAYMENT_STATUSES: readonly PaymentStatus[] = ['CAPTURED', 'PARTIALLY_REFUNDED'];
const MANUAL_CLOSE_STATUSES: readonly ManualCloseStatus[] = ['FAILED', 'CANCELLED'];
const CHARGEBACK_OUTCOMES: readonly ChargebackOutcome[] = ['WON', 'LOST'];

const FAILED_EVENT_TYPES: ReadonlySet<PaymentEventType> = new Set<PaymentEventType>([
  'ATTEMPT_FAILED',
  'ATTEMPT_TIMEOUT',
  'PAYMENT_FAILED',
  'CAPTURE_FAILED',
  'VOID_FAILED',
  'REFUND_FAILED',
  'PENDING_EXPIRED',
]);

// ── Refund form and result ────────────────────────────────────────────────

/** Live keystroke rule of the refund 'Amount' field (empty, 0, 0.x or a number with 2 decimals). */
export const REFUND_AMOUNT_KEYSTROKE = /^$|^0$|^0\.\d{0,2}$|^[1-9]\d*(\.\d{0,2})?$/;
/** Characters the refund 'Reason' field does not accept. */
export const REFUND_REASON_BLOCKED = /[{}[\]]/g;
export const REFUND_REASON_MAX = 200;

export type RefundResultTone = 'success' | 'info' | 'warning';

/** What the refund result popup shows. */
export interface RefundResult {
  title: string;
  description: string;
  tone: RefundResultTone;
  refundId: string | null;
  transactionId: string;
  /** Minor units; null when unknown. */
  amount: number | null;
  currency: string;
  /** Already formatted. */
  dateTime: string;
}

export const REFUND_TEXT = {
  successTitle: 'Refund successful',
  success: 'Your refund has been processed successfully and will be credited to your account soon.',
  partialTitle: 'Partial refund successful',
  partial:
    'Your partial refund has been processed successfully and will be credited to your account soon.',
  pendingTitle: 'Refund processing',
  pending: 'Your refund request is being processed. You will be notified once completed.',
  failedTitle: 'Refund failed',
  failed:
    'Unable to process your refund at this time. Please contact customer support for assistance.',
  notAllowed: 'Only transactions with status CAPTURED or PARTIALLY_REFUNDED can be refunded.',
  refundDisabled:
    "Refunds are turned off for this merchant's acquirer (Merchant management > Acquirers > Permissions).",
  unavailableTitle: 'Refund service unavailable',
  unavailable:
    'Refund service is currently not available. Please try again later or contact support.',
  unknownTitle: 'Refund status',
  unknown: 'Refund process completed.',
} as const;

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
  /** `PRIORITY`, or a retired strategy on a decision stored before routing became manual. */
  strategy: string;
  strategyLabel: string;
  /** `RULE` / `MERCHANT_PRIORITY`, or a retired source on an older decision. */
  source: string;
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
  CHECKOUT_METHODS_UNRESTRICTED: { tone: 'warning', icon: 'alert-triangle' },
  PAID_METHOD_MISMATCH: { tone: 'warning', icon: 'alert-triangle' },
  RISK_RULE_BLOCKED: { tone: 'navy', icon: 'shield' },
  VELOCITY_LIMIT_EXCEEDED: { tone: 'navy', icon: 'alert-circle' },
  VELOCITY_THRESHOLD_REACHED: { tone: 'warning', icon: 'alert-triangle' },
  CHARGEBACK_OPENED: { tone: 'warning', icon: 'alert-triangle' },
  CHARGEBACK_RESOLVED: { tone: 'neutral', icon: 'check' },
};

/** Statuses a listed payment can have (CREATED is never returned to callers). */
export const PAYMENT_STATUS_OPTIONS: SelectOption[] = PAYMENT_STATUSES.filter(
  (status) => status !== 'CREATED',
).map((status) => ({ value: status, label: humanize(status) }));

export const METHOD_OPTIONS: SelectOption[] = PAYMENT_METHOD_OPTIONS.map((option) => ({
  value: option.value,
  label: option.label,
}));

/**
 * Payments of the panel (CONTRACT 13.8): the Transactions list (filters, rows, polling rules,
 * CSV export), the transaction view (journey, audit, refunds, webhooks, routing, ledger),
 * capture / void / refund / sync, test payments and the refund result popup.
 */
@Injectable({ providedIn: 'root' })
export class TransactionsService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);
  private gatewayCache$: Observable<GatewayOption[]> | null = null;

  // ── HTTP ──────────────────────────────────────────────────────────────────

  list(
    query: PaymentListQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<Payment[]>> {
    return this.api.get<Payment[]>('payments', query, options);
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

  /** The refund result popup renders every outcome, so errors are not toasted. */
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

  /** Merchant webhook deliveries of one payment (newest first). */
  webhookDeliveries(paymentId: string): Observable<WebhookDelivery[]> {
    return this.api
      .get<WebhookDelivery[]>(
        'webhooks/deliveries',
        { paymentId, limit: 50, sort: '-createdAt' },
        { skipErrorToast: true },
      )
      .pipe(toData());
  }

  /** Sends a delivery again (a new delivery of the same event). */
  replayDelivery(deliveryId: string): Observable<ApiResponse<WebhookDelivery>> {
    return this.api.post<WebhookDelivery>(
      `webhooks/deliveries/${encodeURIComponent(deliveryId)}/replay`,
    );
  }

  /** Gateway names - cached for the session; a failure yields an empty list. Open to every role. */
  gateways(): Observable<GatewayOption[]> {
    if (!this.gatewayCache$) {
      this.gatewayCache$ = this.gatewayDirectory.list().pipe(
        catchError(() => {
          this.gatewayCache$ = null;
          return of<GatewayOption[]>([]);
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.gatewayCache$;
  }

  // ── List filters ──────────────────────────────────────────────────────────

  /** Filters on entry: Today, unless the URL carries filters (deep links from the dashboard). */
  filtersFromParams(params: ParamMap, now: Date = new Date()): TransactionFilters {
    const list = (key: string, accept: (value: string) => boolean): string[] =>
      (params.get(key) ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(
          (value, index, all) => value !== '' && accept(value) && all.indexOf(value) === index,
        );
    const methods = PAYMENT_METHOD_OPTIONS.map((option) => option.value as string);
    const date = (key: string): string | null =>
      DATE_VALUE.exec(params.get(key) ?? '')?.[1] ?? null;
    const today = presetRangeValues('today', now);
    const from = date('from');
    const to = date('to');
    return {
      preset: from || to ? 'custom' : 'today',
      from: from ?? to ?? today.from,
      to: to ?? today.to,
      status: list('status', (value) => (PAYMENT_STATUSES as readonly string[]).includes(value)),
      gatewayCode: list('gatewayCode', (value) => GATEWAY_CODE_TEXT.test(value)),
      method: list('method', (value) => methods.includes(value)),
    };
  }

  /** Default filters (Reset): Today, nothing else. */
  todayFilters(now: Date = new Date()): TransactionFilters {
    const today = presetRangeValues('today', now);
    return { preset: 'today', ...today, status: [], gatewayCode: [], method: [] };
  }

  /**
   * Advanced-search amount -> minor units. Spaces, commas and currency symbols are ignored; up to
   * 2 decimals. Null when it is not a valid amount (negative amounts never match a payment).
   */
  parseAmountMinor(raw: string): number | null {
    const cleaned = (raw ?? '').replace(/[\s,₹$€£]/g, '');
    if (!AMOUNT_TEXT.test(cleaned) || cleaned.startsWith('-')) {
      return null;
    }
    const normalised = (cleaned.startsWith('.') ? `0${cleaned}` : cleaned).replace(/\.$/, '');
    return toMinorUnits(normalised);
  }

  /** Why the filters cannot be searched, or null (date range first, then the amount). */
  validateSearch(
    filters: Pick<TransactionFilters, 'from' | 'to'>,
    search: AdvancedSearch,
  ): string | null {
    const range = validateDateRange(filters.from, filters.to);
    if (range) {
      return range;
    }
    return search.amount.trim() && this.parseAmountMinor(search.amount) === null
      ? AMOUNT_FORMAT_ERROR
      : null;
  }

  /**
   * Trims the advanced search. The API has one free-text field (`q`), so Transaction ID wins over
   * Email when both are typed (`warning` says so).
   */
  resolveAdvancedSearch(draft: AdvancedSearch): { search: AdvancedSearch; warning: string | null } {
    const search: AdvancedSearch = {
      transactionId: draft.transactionId.trim(),
      orderId: draft.orderId.trim(),
      email: draft.email.trim(),
      amount: draft.amount.trim(),
    };
    if (search.transactionId && search.email) {
      return { search: { ...search, email: '' }, warning: ID_AND_EMAIL_WARNING };
    }
    return { search, warning: null };
  }

  /** Chips of the applied advanced search, in the order the modal lists the fields. */
  advancedChips(search: AdvancedSearch): AdvancedChip[] {
    return (Object.keys(ADVANCED_SEARCH_LABELS) as AdvancedSearchKey[])
      .map((key) => ({ key, label: ADVANCED_SEARCH_LABELS[key], value: search[key].trim() }))
      .filter((chip) => chip.value !== '');
  }

  /** Applied filters + advanced search + paging -> `GET /payments` query. */
  buildListQuery(
    filters: TransactionFilters,
    search: AdvancedSearch,
    paging: ListPaging,
    now: Date = new Date(),
  ): PaymentListQuery {
    const range = toApiRange(filters.from, filters.to, now);
    const amount = search.amount.trim() ? this.parseAmountMinor(search.amount) : null;
    const query: PaymentListQuery = {
      page: paging.page,
      limit: paging.limit,
      sort: paging.sort,
      from: range?.from,
      to: range?.to,
      status: filters.status.length ? (filters.status as PaymentStatus[]) : undefined,
      gatewayCode: filters.gatewayCode.length ? [...filters.gatewayCode] : undefined,
      method: filters.method.length ? (filters.method as PaymentMethod[]) : undefined,
      q: search.transactionId.trim() || search.email.trim() || undefined,
      orderId: search.orderId.trim() || undefined,
      amountMin: amount ?? undefined,
      amountMax: amount ?? undefined,
    };
    return compact(query) as PaymentListQuery;
  }

  // ── Rows and export ───────────────────────────────────────────────────────

  /** "a***@example.com" */
  maskEmail(email: string | null | undefined): string {
    if (!email) {
      return '-';
    }
    const at = email.indexOf('@');
    if (at < 0) {
      return email;
    }
    return `${email.substring(0, 1)}***${email.substring(at)}`;
  }

  /** "98******10" */
  maskMobile(mobile: string | null | undefined): string {
    if (!mobile) {
      return '-';
    }
    const text = String(mobile);
    if (text.length <= 4) {
      return text;
    }
    return `${text.substring(0, 2)}${'*'.repeat(text.length - 4)}${text.substring(text.length - 2)}`;
  }

  /** Minor units -> "1,500.00" (major units, Indian digit grouping, no currency). */
  formatMajor(minorUnits: number | null | undefined): string {
    const text = fromMinorUnits(minorUnits);
    if (!text) {
      return '-';
    }
    const [whole, fraction] = text.split('.');
    const negative = whole.startsWith('-');
    const digits = negative ? whole.slice(1) : whole;
    const grouped = new Intl.NumberFormat('en-IN').format(Number(digits));
    return `${negative ? '-' : ''}${grouped}.${fraction}`;
  }

  /** Acquirer display name: the gateways/options name, else a readable code. */
  acquirerName(code: string | null | undefined, gateways: readonly GatewayOption[]): string {
    if (!code) {
      return '-';
    }
    return gateways.find((gateway) => gateway.code === code)?.name ?? gatewayLabel(code);
  }

  paymentTypeLabel(method: PaymentMethod): string {
    return (
      PAYMENT_METHOD_OPTIONS.find((option) => option.value === method)?.label ?? humanize(method)
    );
  }

  orderSourceLabel(payment: Pick<Payment, 'source'>): string {
    return payment.source === 'panel' ? 'Panel' : 'API';
  }

  /** Payment -> table row ('-' for anything missing). */
  toRow(
    payment: Payment,
    merchantName: string | null,
    gateways: readonly GatewayOption[],
  ): TransactionRow {
    const dash = (value: string | null | undefined): string =>
      value === null || value === undefined || value === '' ? '-' : value;
    const network = payment.methodDetails?.cardNetwork ?? null;
    return {
      id: payment.id,
      status: payment.status,
      transactionId: payment.id,
      orderId: dash(payment.orderId),
      merchantId: dash(payment.merchantId),
      merchantName: dash(merchantName),
      email: this.maskEmail(payment.customer?.email),
      mobile: this.maskMobile(payment.customer?.phone),
      customerName: dash(payment.customer?.name),
      amount: this.formatMajor(payment.amount),
      acquirerName: this.acquirerName(payment.gatewayCode, gateways),
      acquirerOrderId: dash(payment.gatewayRef),
      paymentType: this.paymentTypeLabel(payment.method),
      orderSource: this.orderSourceLabel(payment),
      cardBrand: network
        ? (CARD_NETWORK_OPTIONS.find((option) => option.value === network)?.label ??
          humanize(network))
        : '-',
      currency: dash(payment.currency),
      startDate: formatDisplayDateTime(payment.createdAt),
      createdAt: payment.createdAt,
      failureReason: dash(payment.failure?.message),
      failureCode: dash(payment.failure?.code),
      ...this.extraRowFields(payment, gateways),
    };
  }

  /** Reference-panel columns PayFlow can fill (customer name parts, metadata, failure source). */
  private extraRowFields(
    payment: Payment,
    gateways: readonly GatewayOption[],
  ): Pick<
    TransactionRow,
    'firstName' | 'lastName' | 'xClientIp' | 'terminalName' | 'upi' | 'cardLast4' | 'failureSource'
  > {
    const name = (payment.customer?.name ?? '').trim();
    const space = name.indexOf(' ');
    const metadata = payment.metadata ?? {};
    const meta = (...keys: string[]): string =>
      keys.map((key) => metadata[key]).find((value) => !!value) ?? '-';
    return {
      firstName: name ? (space < 0 ? name : name.slice(0, space)) : '-',
      lastName: space < 0 ? '-' : name.slice(space + 1).trim() || '-',
      xClientIp: meta('xClientIp', 'clientIp', 'x_client_ip_address'),
      terminalName: meta('terminalName', 'terminal'),
      upi: payment.methodDetails?.upiVpa || '-',
      cardLast4: payment.methodDetails?.cardLast4 ? `**** ${payment.methodDetails.cardLast4}` : '-',
      failureSource: payment.failure?.gatewayCode
        ? this.acquirerName(payment.failure.gatewayCode, gateways)
        : '-',
    };
  }

  /** Columns of transactions_<date>.csv: the table's columns, with MID / Merchant Name for staff. */
  csvColumns(includeMerchant: boolean): CsvColumn<TransactionRow>[] {
    const columns: CsvColumn<TransactionRow>[] = [
      { key: 'status', label: 'Status' },
      { key: 'transactionId', label: 'Transaction ID' },
      { key: 'orderId', label: 'Order ID' },
    ];
    if (includeMerchant) {
      columns.push(
        { key: 'merchantId', label: 'MID' },
        { key: 'merchantName', label: 'Merchant Name' },
      );
    }
    columns.push(
      { key: 'email', label: 'Email ID' },
      { key: 'mobile', label: 'Mobile Number' },
      { key: 'customerName', label: 'Customer Name' },
      { key: 'amount', label: 'Amount', format: (row) => row.amount.replace(/,/g, '') },
      { key: 'acquirerName', label: 'Acquirer Name' },
      { key: 'acquirerOrderId', label: 'Acquirer Order ID' },
      { key: 'paymentType', label: 'Payment Type' },
      { key: 'orderSource', label: 'Order Source' },
      { key: 'cardBrand', label: 'Card Brand' },
      { key: 'currency', label: 'Currency' },
      {
        key: 'startDate',
        label: 'Transaction Start Date',
        format: (row) => formatDateTime(row.createdAt, TRANSACTION_DATE_FORMAT),
      },
      { key: 'failureReason', label: 'Failure Reason' },
      { key: 'failureCode', label: 'Failure Code' },
    );
    return columns;
  }

  /** CSV text; missing values ('-' on screen) are empty cells. */
  toCsv(rows: readonly TransactionRow[], includeMerchant: boolean): string {
    const columns = this.csvColumns(includeMerchant).map((column) => ({
      ...column,
      format: (row: TransactionRow): unknown => {
        const value = column.format
          ? column.format(row)
          : (row as unknown as Record<string, unknown>)[column.key];
        return value === '-' ? '' : value;
      },
    }));
    return toCsv(rows, columns);
  }

  /**
   * Every payment of the applied filters, page by page (100 per request), at most
   * EXPORT_MAX_ROWS. Errors are not toasted: the page shows its own export message.
   */
  exportPayments(query: PaymentListQuery): Observable<Payment[]> {
    const page = (number: number): Observable<ApiResponse<Payment[]>> =>
      this.list(
        { ...query, page: number, limit: EXPORT_PAGE_SIZE, sort: query.sort ?? TRANSACTIONS_SORT },
        { skipErrorToast: true },
      );
    return page(1).pipe(
      expand((response) => {
        const pagination = response.pagination;
        if (!pagination) {
          return EMPTY;
        }
        const loaded = pagination.currentPage * EXPORT_PAGE_SIZE;
        return pagination.currentPage < pagination.totalPages && loaded < EXPORT_MAX_ROWS
          ? page(pagination.currentPage + 1)
          : EMPTY;
      }),
      reduce<ApiResponse<Payment[]>, Payment[]>(
        (rows, response) => rows.concat(response.data ?? []),
        [],
      ),
      map((rows) => rows.slice(0, EXPORT_MAX_ROWS)),
    );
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

  /** "Card - <network> **** 4242", "UPI - name@bank", "Net banking - <bank code>". */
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

  /**
   * The method actually paid: "Card - VISA CREDIT", "Net banking - ICICI", "Wallet - PHONEPE";
   * the acquirer's method name when PayFlow has none for it; '-' while unknown.
   */
  paidMethodLabel(paid: PaidMethod | null | undefined): string {
    if (!paid || (!paid.method && !paid.acquirerMethod)) {
      return '-';
    }
    const method = paid.method
      ? (PAYMENT_METHOD_OPTIONS.find((option) => option.value === paid.method)?.label ??
        humanize(paid.method))
      : humanize((paid.acquirerMethod ?? '').toUpperCase());
    const extra =
      paid.method === 'card'
        ? [paid.cardNetwork, paid.cardType].filter(Boolean).join(' ')
        : (paid.bankCode ?? paid.walletCode ?? '');
    return extra ? `${method} - ${extra}` : method;
  }

  // ── Transaction view ────────────────────────────────────────────────────

  /**
   * 'Order Journey': the payment events, oldest first. A failed step carries the 'Failed' tag,
   * its code, its message and 'via <acquirer>'.
   */
  journeyItems(
    events: readonly PaymentEvent[],
    gateways: readonly GatewayOption[] = [],
  ): PfTimelineItem[] {
    return [...events]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((event) => {
        const style = EVENT_STYLES[event.type] ?? {
          tone: 'neutral' as BadgeTone,
          icon: 'circle' as IconName,
        };
        const title = humanize(event.type) || humanize(event.toStatus);
        const timestamp = event.createdAt;
        if (!FAILED_EVENT_TYPES.has(event.type)) {
          return { id: event.id, title, timestamp, tone: style.tone, icon: style.icon };
        }
        const code = event.data?.['errorCode'] ?? event.data?.['code'];
        return {
          id: event.id,
          title,
          timestamp,
          tone: style.tone,
          icon: style.icon,
          description: event.message || null,
          meta: event.gatewayCode ? `via ${this.acquirerName(event.gatewayCode, gateways)}` : null,
          tags: typeof code === 'string' && code ? ['Failed', code] : ['Failed'],
        };
      });
  }

  /** 'Audit Trail': one row per payment event, newest first. */
  auditRows(events: readonly PaymentEvent[]): AuditRow[] {
    return [...events]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((event) => ({
        id: event.id,
        executedAt: event.createdAt,
        message: event.message || humanize(event.type),
        prevStatus: event.fromStatus,
        status: event.toStatus,
        executedBy: `${actorTypeLabel(event.actor.type)} ${event.actor.id}`.trim(),
      }));
  }

  /**
   * 'Refund Details', newest first. Total Amount = the captured amount; Remaining Amount = what
   * was left after that refund (running total, oldest first; failed refunds do not count).
   */
  refundRows(
    payment: Pick<Payment, 'amount' | 'amountCaptured'>,
    refunds: readonly Refund[],
  ): RefundRow[] {
    const total = payment.amountCaptured || payment.amount;
    let refunded = 0;
    const rows = [...refunds]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((refund) => {
        if (refund.status !== 'FAILED') {
          refunded += refund.amount;
        }
        return {
          id: refund.id,
          createdAt: refund.createdAt,
          amount: refund.amount,
          totalAmount: total,
          remainingAmount: Math.max(0, total - refunded),
          currency: refund.currency,
          reason: refund.reason || '-',
          status: refund.status,
        };
      });
    return rows.reverse();
  }

  /** 'Webhook Details' rows; the response is cut to 50 characters. */
  webhookRows(deliveries: readonly WebhookDelivery[]): WebhookRow[] {
    return deliveries.map((delivery) => ({
      id: delivery.id,
      createdAt: delivery.createdAt,
      event: delivery.eventType,
      endpoint: delivery.url,
      response: this.webhookResponse(delivery),
      attempts: `${delivery.attemptCount}/${delivery.maxAttempts}`,
      status: delivery.status,
    }));
  }

  /** "HTTP 200", "HTTP 500 - Internal error ..." or '-' (cut to 50 characters plus '...'). */
  webhookResponse(delivery: Pick<WebhookDelivery, 'lastStatusCode' | 'lastError'>): string {
    const text = [
      delivery.lastStatusCode !== null ? `HTTP ${delivery.lastStatusCode}` : '',
      delivery.lastError ?? '',
    ]
      .filter(Boolean)
      .join(' - ');
    if (!text) {
      return '-';
    }
    return text.length > 50 ? `${text.substring(0, 50)}...` : text;
  }

  /** The newest delivery the API can replay (succeeded or failed), or null. */
  latestReplayableDelivery(deliveries: readonly WebhookDelivery[]): WebhookDelivery | null {
    return (
      [...deliveries]
        .filter((delivery) => REPLAYABLE_DELIVERY_STATUSES.includes(delivery.status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
    );
  }

  /** Is the 'Refund Details' panel shown for this payment? */
  showsRefundPanel(payment: Pick<Payment, 'status'>): boolean {
    return REFUND_PANEL_STATUSES.includes(payment.status);
  }

  // ── Refund result ───────────────────────────────────────────────────────

  /**
   * Result popup of a created refund. `refundableBefore` = what could be refunded when the form
   * was submitted: a processed refund below it is a partial refund.
   */
  refundResultFromRefund(refund: Refund, refundableBefore: number): RefundResult {
    const base = {
      refundId: refund.id,
      transactionId: refund.paymentId,
      amount: refund.amount,
      currency: refund.currency,
      dateTime: formatDisplayDateTimeSeconds(refund.createdAt),
    };
    switch (refund.status) {
      case 'PROCESSED':
        return refund.amount < refundableBefore
          ? {
              ...base,
              title: REFUND_TEXT.partialTitle,
              description: REFUND_TEXT.partial,
              tone: 'success',
            }
          : {
              ...base,
              title: REFUND_TEXT.successTitle,
              description: REFUND_TEXT.success,
              tone: 'success',
            };
      case 'PENDING':
        return {
          ...base,
          title: REFUND_TEXT.pendingTitle,
          description: REFUND_TEXT.pending,
          tone: 'info',
        };
      case 'FAILED':
        return {
          ...base,
          title: REFUND_TEXT.failedTitle,
          description: refund.failure?.message || REFUND_TEXT.failed,
          tone: 'warning',
        };
      default:
        return {
          ...base,
          title: REFUND_TEXT.unknownTitle,
          description: REFUND_TEXT.unknown,
          tone: 'info',
        };
    }
  }

  /** Result popup of a refund the API refused (409 / 422 / 503 / anything else). */
  refundResultFromError(
    error: Pick<ApiError, 'status' | 'code' | 'message'> & Partial<Pick<ApiError, 'details'>>,
    context: { paymentId: string; amount: number | null; currency: string },
    now: Date = new Date(),
  ): RefundResult {
    const base = {
      refundId: null,
      transactionId: context.paymentId,
      amount: context.amount,
      currency: context.currency,
      dateTime: formatDisplayDateTimeSeconds(now),
    };
    if (error.status === 503 || error.code === GATEWAY_NOT_CONFIGURED) {
      return {
        ...base,
        title: REFUND_TEXT.unavailableTitle,
        description: REFUND_TEXT.unavailable,
        tone: 'warning',
      };
    }
    if (error.status === 409 || error.status === 422) {
      const message = error.message || REFUND_TEXT.failed;
      return {
        ...base,
        title: REFUND_TEXT.failedTitle,
        description:
          error.code === 'REFUND_NOT_ALLOWED'
            ? `${message.replace(/\.?$/, '.')} ${
                error.details?.['reason'] === 'ACQUIRER_REFUND_DISABLED'
                  ? REFUND_TEXT.refundDisabled
                  : REFUND_TEXT.notAllowed
              }`
            : message,
        tone: 'warning',
      };
    }
    return {
      ...base,
      title: REFUND_TEXT.unknownTitle,
      description: error.message || REFUND_TEXT.unknown,
      tone: 'warning',
    };
  }

  /** "INR 250.00" ('<CUR> 0.00' when the amount is unknown). */
  refundAmountLabel(result: Pick<RefundResult, 'amount' | 'currency'>): string {
    return `${result.currency} ${result.amount !== null ? fromMinorUnits(result.amount) : '0.00'}`;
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
      gateways: ReadonlyArray<GatewayOption & { priority?: number }>;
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
      strategyLabel: routingStrategyLabel(decision.strategy),
      source: decision.source,
      sourceLabel: routingSourceLabel(decision.source),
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
    const manual = decision.strategy === 'PRIORITY';
    if (manual && decision.source === 'RULE') {
      lines.push(
        `Routing rule "${decision.ruleName ?? decision.ruleId ?? 'unnamed'}" matched this payment: its forced, preferred and blocked acquirers were applied first, then the merchant's acquirer priority.`,
      );
    } else if (manual && decision.source === 'MERCHANT_PRIORITY') {
      lines.push(
        "No routing rule matched this payment, so the merchant's acquirer priority decided the order.",
      );
    } else {
      // Decided before routing became manual: describe it with the stored values only.
      const rule = decision.ruleName ?? decision.ruleId;
      lines.push(
        `This payment was routed before routing became manual: strategy "${routingStrategyLabel(decision.strategy)}", source "${routingSourceLabel(decision.source)}"${rule ? `, routing rule "${rule}"` : ''}.`,
      );
    }

    const first = candidates.find((candidate) => candidate.selected) ?? candidates[0];
    if (!first) {
      lines.push(
        rejected.length
          ? `No acquirer could take this payment: all ${rejected.length} acquirers were rejected (see below), so the payment failed with "No gateway available".`
          : 'No acquirer was eligible for this payment.',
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
        ? `${first.gatewayName} ranked first of ${candidates.length} eligible acquirers${manual ? ' in the routing order' : ''} (${facts.join(', ')}).`
        : `${first.gatewayName} was the only eligible acquirer (${facts.join(', ')}).`,
    );
    if (candidates.length > 1) {
      const order = candidates.map((candidate) => candidate.gatewayName).join(' -> ');
      lines.push(`Fallback order if an acquirer is unavailable or times out: ${order}.`);
    }
    if (rejected.length) {
      lines.push(
        `${rejected.length} acquirer${rejected.length > 1 ? 's were' : ' was'} not considered: ${rejected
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
        nextStep = 'Waiting for the acquirer to confirm';
      } else if (attempt.status === 'FAILED' && attempt.error && !attempt.error.retryable) {
        nextStep = 'Declined: not retried on another acquirer';
      } else if (attempt.status === 'INITIATED') {
        nextStep = 'In progress';
      } else {
        nextStep =
          payment.status === 'FAILED' ? 'No acquirer left: payment failed' : 'Last attempt';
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

  /** Enabled gateways (the ones a payment can use). */
  usableGateways(gateways: readonly GatewayOption[]): GatewayOption[] {
    return gateways.filter((gateway) => gateway.enabled);
  }

  /** Options of the test payment's gateway pickers, from the gateway options list. */
  gatewayPickerOptions(gateways: readonly GatewayOption[]): SelectOption[] {
    return gateways.map((gateway) => ({
      value: gateway.code,
      label: gateway.enabled ? gateway.name : `${gateway.name} (disabled)`,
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

  // ── Reference-panel parts without a PayFlow API yet (planned endpoints) ──────

  /** True when a filter or search field needs the planned search endpoint. */
  hasExtendedCriteria(extra: ExtraTransactionFilters, extended: ExtendedSearch): boolean {
    return (
      extra.terminal.length > 0 ||
      extra.merchantId.length > 0 ||
      (Object.keys(extended) as ExtendedSearchKey[]).some((key) => extended[key].trim() !== '')
    );
  }

  /** Trims the extra 'Advanced Search' fields. */
  resolveExtendedSearch(draft: ExtendedSearch): ExtendedSearch {
    return {
      upi: draft.upi.trim(),
      phone: draft.phone.trim(),
      name: draft.name.trim(),
      paymentMethod: draft.paymentMethod.trim(),
      xClientIp: draft.xClientIp.trim(),
    };
  }

  /** Chips of the extra search fields, in the order the modal lists them. */
  extendedChips(search: ExtendedSearch): SearchChip[] {
    return (Object.keys(EXTENDED_SEARCH_LABELS) as ExtendedSearchKey[])
      .map((key) => ({
        group: 'extended' as const,
        key,
        label: EXTENDED_SEARCH_LABELS[key],
        value: search[key].trim(),
      }))
      .filter((chip) => chip.value !== '');
  }

  /** `GET /payments` query + the extra criteria -> body of the planned search. */
  buildSearchRequest(
    query: PaymentListQuery,
    extra: ExtraTransactionFilters,
    extended: ExtendedSearch,
  ): TransactionSearchRequest {
    const body: TransactionSearchRequest = {
      model: 'payments',
      ...query,
      terminal: extra.terminal.length ? [...extra.terminal] : undefined,
      merchantId: extra.merchantId.length ? [...extra.merchantId] : undefined,
      upi: extended.upi.trim() || undefined,
      phone: extended.phone.trim() || undefined,
      customerName: extended.name.trim() || undefined,
      paymentMethod: extended.paymentMethod.trim() || undefined,
      xClientIp: extended.xClientIp.trim() || undefined,
    };
    return compact(body) as TransactionSearchRequest;
  }

  /** Planned: the list with the reference panel's extra criteria (errors are the page's). */
  search(body: TransactionSearchRequest): Observable<ApiResponse<Payment[]>> {
    return this.api.post<Payment[]>('base/filter', body, { skipErrorToast: true });
  }

  /** Planned: every payment of the extra criteria, page by page, at most EXPORT_MAX_ROWS. */
  exportSearch(body: TransactionSearchRequest): Observable<Payment[]> {
    const page = (number: number): Observable<ApiResponse<Payment[]>> =>
      this.search({ ...body, page: number, limit: EXPORT_PAGE_SIZE });
    return page(1).pipe(
      expand((response) => {
        const pagination = response.pagination;
        if (!pagination) {
          return EMPTY;
        }
        const loaded = pagination.currentPage * EXPORT_PAGE_SIZE;
        return pagination.currentPage < pagination.totalPages && loaded < EXPORT_MAX_ROWS
          ? page(pagination.currentPage + 1)
          : EMPTY;
      }),
      reduce<ApiResponse<Payment[]>, Payment[]>(
        (rows, response) => rows.concat(response.data ?? []),
        [],
      ),
      map((rows) => rows.slice(0, EXPORT_MAX_ROWS)),
    );
  }

  /** Planned: Terminal filter options (one entry per terminal name). */
  terminalOptions(): Observable<SelectOption[]> {
    return this.api
      .post<unknown>('base/filter/terminal/options', {}, { skipErrorToast: true })
      .pipe(map((response) => namedOptions(response.data, ['name', 'terminalName', 'label'])));
  }

  // ── Manual status change and chargebacks ─────────────────────────────────

  /** Staff close a stuck payment by hand (`POST /payments/:id/status`, docs/CONTRACT.md 8.10). */
  changeStatus(paymentId: string, body: ChangePaymentStatusRequest): Observable<Payment> {
    return this.api
      .post<Payment>(`payments/${encodeURIComponent(paymentId)}/status`, body, {
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  /** The payment's chargeback, or null when it has none. */
  chargeback(paymentId: string): Observable<Chargeback | null> {
    return this.api
      .get<Chargeback | null>(`payments/${encodeURIComponent(paymentId)}/chargeback`, undefined, {
        skipErrorToast: true,
      })
      .pipe(map((response) => response.data ?? null));
  }

  raiseChargeback(paymentId: string, body: CreateChargebackRequest): Observable<Chargeback> {
    return this.api
      .post<Chargeback>(`payments/${encodeURIComponent(paymentId)}/chargeback`, body, {
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  resolveChargeback(paymentId: string, body: ResolveChargebackRequest): Observable<Chargeback> {
    return this.api
      .patch<Chargeback>(`payments/${encodeURIComponent(paymentId)}/chargeback`, body, {
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  /** A chargeback can be raised while money is still captured (captured minus refunded > 0). */
  isChargebackEligible(payment: Payment | null): boolean {
    return (
      !!payment &&
      CHARGEBACK_PAYMENT_STATUSES.includes(payment.status) &&
      this.chargebackAvailable(payment) > 0
    );
  }

  /** The Chargeback tab also shows a refunded payment, which may carry an earlier chargeback. */
  showsChargebackTab(payment: Payment | null): boolean {
    return !!payment && [...CHARGEBACK_PAYMENT_STATUSES, 'REFUNDED'].includes(payment.status);
  }

  /** Minor units a chargeback may dispute: captured minus refunded (the API default). */
  chargebackAvailable(payment: Payment): number {
    return Math.max(0, payment.amountCaptured - payment.amountRefunded);
  }

  /** A stuck payment staff may close by hand: PENDING, or CREATED (the API checks its age). */
  canChangeStatus(payment: Payment): boolean {
    return payment.status === 'PENDING' || payment.status === 'CREATED';
  }

  /** Status options of the 'Update Status' form (a stuck payment is failed or cancelled). */
  statusChangeOptions(): SelectOption[] {
    return MANUAL_CLOSE_STATUSES.map((status) => ({ value: status, label: humanize(status) }));
  }

  /** Outcome options of resolving a chargeback. */
  chargebackOutcomeOptions(): SelectOption[] {
    return CHARGEBACK_OUTCOMES.map((status) => ({ value: status, label: humanize(status) }));
  }
}

/** Label of a candidate outcome badge. */
export function candidateOutcomeLabel(outcome: CandidateOutcome): string {
  return outcome === 'NOT_TRIED' ? 'Not tried' : humanize(outcome);
}

// ── Narrowing helpers for planned endpoints (free-form JSON) ────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

/** The rows of a list response: an array, or `{ items: [] }`. */
function listOf(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  const items = asRecord(data)?.['items'];
  return Array.isArray(items) ? items : [];
}

/** Distinct, sorted options from strings or records (first non-empty of `keys`). */
function namedOptions(data: unknown, keys: readonly string[]): SelectOption[] {
  const names = new Map<string, string>();
  for (const entry of listOf(data)) {
    const record = asRecord(entry);
    const name = (
      record ? (keys.map((key) => text(record[key])).find((value) => value) ?? '') : text(entry)
    ).trim();
    if (name && !names.has(name.toUpperCase())) {
      names.set(name.toUpperCase(), name);
    }
  }
  return [...names.values()]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ value: name, label: name }));
}
