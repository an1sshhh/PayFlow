/** Gateways (acquirers), their configuration state, health, metrics and downtimes (CONTRACT 13.6). */
import { Currency, PaymentMethod } from './common.model';

export type HealthStatus = 'UP' | 'DEGRADED' | 'DOWN';
export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';
export type DowntimeSource = 'HEALTH_CHECK' | 'CIRCUIT_BREAKER' | 'MANUAL';
export type GatewayTxnStatus =
  'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'VOIDED' | 'PROCESSED';
export type GatewayTxnKind = 'PAYMENT' | 'REFUND';
export type GatewayOutcome = 'SUCCESS' | 'FAILED' | 'PENDING' | 'TIMEOUT';

export type GatewayErrorCode =
  | 'GATEWAY_UNAVAILABLE'
  | 'GATEWAY_ERROR'
  | 'GATEWAY_TIMEOUT'
  | 'RATE_LIMITED'
  | 'CARD_DECLINED'
  | 'INSUFFICIENT_FUNDS'
  | 'EXPIRED_CARD'
  | 'INVALID_CARD'
  | 'AUTHENTICATION_FAILED'
  | 'FRAUD_SUSPECTED'
  | 'LIMIT_EXCEEDED'
  | 'INVALID_REQUEST'
  | 'INVALID_STATE'
  | 'TRANSACTION_NOT_FOUND'
  | 'AMOUNT_EXCEEDS_AUTHORIZED'
  | 'REFUND_EXCEEDS_CAPTURED';

export const GATEWAY_ERROR_CODES: readonly GatewayErrorCode[] = [
  'GATEWAY_UNAVAILABLE',
  'GATEWAY_ERROR',
  'GATEWAY_TIMEOUT',
  'RATE_LIMITED',
  'CARD_DECLINED',
  'INSUFFICIENT_FUNDS',
  'EXPIRED_CARD',
  'INVALID_CARD',
  'AUTHENTICATION_FAILED',
  'FRAUD_SUSPECTED',
  'LIMIT_EXCEEDED',
  'INVALID_REQUEST',
  'INVALID_STATE',
  'TRANSACTION_NOT_FOUND',
  'AMOUNT_EXCEEDS_AUTHORIZED',
  'REFUND_EXCEEDS_CAPTURED',
];

export interface GatewayFee {
  /** Basis points: 200 = 2.00 %. */
  percentBps: number;
  /** Minor units. */
  fixed: number;
}

/** `null` = the gateway does not offer that method. */
export type GatewayFees = Record<PaymentMethod, GatewayFee | null>;

export interface GatewayLimits {
  /** Minor units. */
  minAmount: number;
  /** Minor units. */
  maxAmount: number;
}

/**
 * Whether the acquirer's client has credentials on the API server (CONTRACT 7.3, 13.6).
 * Never carries a secret: only flags and a reason.
 */
export interface GatewayConfiguration {
  configured: boolean;
  /** 'configured', 'not configured' or 'refused: <why>'. */
  status: string;
  /** 'test' (live mode is refused unless the API explicitly allows it). */
  mode: string | null;
  /** Why it is not configured; null when configured. */
  reason: string | null;
}

export interface GatewayHealth {
  status: HealthStatus;
  lastCheckedAt: string | null;
  lastUpAt: string | null;
  lastDownAt: string | null;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface GatewayCircuit {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
  nextProbeAt: string | null;
  lastTransitionAt: string | null;
  reason: string | null;
}

export interface Gateway {
  extraCredentialFields?: GatewayCredentialField[];
  id: string;
  code: string;
  name: string;
  description: string;
  enabled: boolean;
  /** 1 = most preferred. */
  priority: number;
  /**
   * true for an acquirer created with `POST /gateways`: it only stores credential fields and
   * merchant values and cannot process payments.
   */
  credentialsOnly?: boolean;
  supportedMethods: PaymentMethod[];
  supportedCurrencies: Currency[];
  fees: GatewayFees;
  limits: GatewayLimits;
  /** Null only for a row whose client is not registered (should not happen). */
  configuration: GatewayConfiguration | null;
  health: GatewayHealth;
  circuit: GatewayCircuit;
  createdAt: string;
  updatedAt: string;
}

/** Body of `PATCH /gateways/:code`; `fees` and `limits` merge per key. */
export interface UpdateGatewayRequest {
  extraCredentialFields?: GatewayCredentialField[];
  name?: string;
  description?: string;
  enabled?: boolean;
  priority?: number;
  supportedMethods?: PaymentMethod[];
  supportedCurrencies?: Currency[];
  fees?: Partial<GatewayFees>;
  limits?: Partial<GatewayLimits>;
}

/** Body of `POST /gateways`: a credentials-only acquirer, created with `enabled` false. */
export interface CreateGatewayRequest {
  code: string;
  name: string;
  description?: string;
  extraCredentialFields?: GatewayCredentialField[];
}

export interface GatewayHealthProbe {
  healthy: boolean;
  latencyMs: number | null;
  error: string | null;
}

/** Response of `POST /gateways/:code/health-check`. */
export interface GatewayHealthCheckResult {
  gateway: Gateway;
  probe: GatewayHealthProbe;
}

export interface GatewayMetricTotals {
  attempts: number;
  success: number;
  declined: number;
  gatewayErrors: number;
  timeouts: number;
  pending: number;
  /** 0-1 */
  successRate: number;
  /** 0-1 */
  smoothedSuccessRate: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  /** Minor units. */
  amountSuccess: number;
}

export interface GatewayMethodMetric {
  method: PaymentMethod;
  attempts: number;
  success: number;
  successRate: number;
  avgLatencyMs: number;
}

export interface GatewayMetricPoint {
  bucketStart: string;
  attempts: number;
  success: number;
  declined: number;
  gatewayErrors: number;
  timeouts: number;
  avgLatencyMs: number;
}

export interface GatewayMetrics {
  gatewayCode: string;
  windowMinutes: number;
  method: PaymentMethod | null;
  totals: GatewayMetricTotals;
  byMethod: GatewayMethodMetric[];
  series: GatewayMetricPoint[];
}

export interface GatewayMetricsQuery {
  /** 5-1440, default 60. */
  windowMinutes?: number;
  method?: PaymentMethod;
}

export interface GatewayDowntime {
  id: string;
  gatewayCode: string;
  isOpen: boolean;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  detectedBy: DowntimeSource;
  reason: string;
  lastError: string | null;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayDowntimeListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  from?: string;
  to?: string;
  isOpen?: boolean;
}

/**
 * The acquirer's own record of a payment or refund (admin only), written only from the
 * acquirer's answers (API, webhook, checkout, sync).
 */
export interface GatewayTransaction {
  id: string;
  gatewayCode: string;
  kind: GatewayTxnKind;
  gatewayRef: string;
  gatewayRefundRef: string | null;
  /** The acquirer's charge id when it differs from `gatewayRef` (order vs payment). */
  gatewayPaymentRef: string | null;
  paymentId: string;
  attemptId: string | null;
  refundId: string | null;
  merchantId: string | null;
  method: PaymentMethod | null;
  currency: Currency;
  amount: number;
  amountCaptured: number;
  amountRefunded: number;
  /** Minor units, tax included. */
  fee: number;
  /** Minor units: the tax part of `fee`. */
  tax: number;
  status: GatewayTxnStatus;
  /** The acquirer's own status word (`captured`, `processed`, ...). */
  gatewayStatus: string | null;
  /** What wrote the row last: API, WEBHOOK, SYNC or CHECKOUT. */
  source: string | null;
  lastSyncedAt: string | null;
  /** Written by the seed's demo history. */
  demo: boolean;
  errorCode: string | null;
  pendingOutcome: string | null;
  pendingResolveAt: string | null;
  captureOnResolve: boolean;
  authorizedAt: string | null;
  capturedAt: string | null;
  voidedAt: string | null;
  processedAt: string | null;
  failedAt: string | null;
  settlementId: string | null;
  settledAt: string | null;
  /** The dev-only injected anomaly type, or null. */
  anomaly: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayTransactionListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  kind?: GatewayTxnKind;
  status?: GatewayTxnStatus;
  paymentId?: string;
  settled?: boolean;
}

/** `GET /gateways/options` (every role): names only, no fees, limits or health. */
export interface GatewayOption {
  code: string;
  name: string;
  enabled: boolean;
}

// ── Acquirer credential fields (`GET /gateways/integrations`, `/merchants/:id/acquirers`) ──

/** One credential an acquirer needs; the credentials dialog is built from these. */
export interface GatewayCredentialField {
  options?: {value: string; label: string}[];
  key: string;
  label: string;
  /** Encrypted at rest; the API returns only a hint (`•••• abcd`) and whether it is stored. */
  secret: boolean;
  required: boolean;
  /** Regular expression source the value must match. */
  pattern?: string;
  /** One line of guidance under the input. */
  help?: string;
}

// ── Integration info and status mapping (CONTRACT 13.6) ──

/** A raw status / error code the acquirer can answer with. */
export interface GatewayAcquirerStatusCode {
  code: string;
  description: string;
}

/** Entry of `GET /gateways/integrations` (staff): one per acquirer client the API knows. */
export interface GatewayIntegration {
  code: string;
  /** The gateway's name, or its code when it has no row. */
  name: string;
  /** The fields of a merchant's acquirer entry for this acquirer; never a value. */
  credentialFields: GatewayCredentialField[];
  usesMerchantCredentials: boolean;
  /** The acquirer codes that can be mapped. */
  statusCodes: GatewayAcquirerStatusCode[];
}

/** One row of a gateway's status mapping: acquirer raw code -> platform status code. */
export interface GatewayStatusMappingRow {
  /** Unique per gateway, compared case-insensitively; 1-64 characters. */
  acquirerCode: string;
  /** Up to 64 characters, '' when unset. */
  transactionCode: string;
  /** A StatusCode `code`; stored upper case. */
  statusCode: string;
  /** Up to 200 characters, '' when unset; refuses { } [ ]. */
  description: string;
}

/** `GET` / `PUT /gateways/:code/status-mapping`. */
export interface GatewayStatusMapping {
  gatewayCode: string;
  mappings: GatewayStatusMappingRow[];
  /** null while nothing was saved. */
  updatedAt: string | null;
}

/** Body of `PUT /gateways/:code/status-mapping` (super admin): replaces the whole list, 0-500 rows. */
export interface ReplaceGatewayStatusMappingRequest {
  mappings: {
    acquirerCode: string;
    transactionCode?: string;
    statusCode: string;
    description?: string;
  }[];
}

/**
 * One bank or wallet of a gateway's services (`GET /gateways/:code/services`): every active
 * master merged with the stored override (a master without one reads selected, acquirerCode '').
 */
export interface GatewayServiceMethod {
  /** The master code (upper case). */
  code: string;
  /** The master name (the code when the master is gone). */
  name: string;
  selected: boolean;
  /** The acquirer's own code; '' = the master code is used. */
  acquirerCode: string;
  description: string;
  /** false: the master is inactive (or gone); the stored row is kept. */
  active: boolean;
}

/** The services of a gateway; each `enabled` flag is the gateway's `supportedMethods`. */
export interface GatewayServices {
  card: { enabled: boolean };
  upi: { enabled: boolean };
  netbanking: { enabled: boolean; banks: GatewayServiceMethod[] };
  wallet: { enabled: boolean; wallets: GatewayServiceMethod[] };
}

/** `GET` / `PUT /gateways/:code/services`. */
export interface GatewayServicesResponse {
  gatewayCode: string;
  services: GatewayServices;
  /** null until the first save. */
  updatedAt: string | null;
}

/** One bank / wallet row of the PUT body. */
export interface GatewayServiceMethodInput {
  code: string;
  selected: boolean;
  /** 0-40 of A-Z a-z 0-9 _ . - */
  acquirerCode?: string;
  /** 0-200, no { } [ ]. */
  description?: string;
}

/**
 * Body of `PUT /gateways/:code/services` (super admin). Partial per service: an omitted
 * service, flag or list is left as it is; a list that is sent replaces that list.
 */
export interface UpdateGatewayServicesRequest {
  services: {
    card?: { enabled: boolean };
    upi?: { enabled: boolean };
    netbanking?: { enabled?: boolean; banks?: GatewayServiceMethodInput[] };
    wallet?: { enabled?: boolean; wallets?: GatewayServiceMethodInput[] };
  };
}
