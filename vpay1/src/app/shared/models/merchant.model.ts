/** Merchants, merchant settings, credentials and the activity log (CONTRACT 13.2, 13.4, 13.5). */
import { User } from './auth.model';
import {
  ActorType,
  CaptureMode,
  Currency,
  JsonObject,
  JsonValue,
  PaymentMethod,
} from './common.model';

export type MerchantStatus = 'ACTIVE' | 'SUSPENDED';

export interface Merchant {
  id: string;
  name: string;
  slug: string;
  legalName: string | null;
  website: string | null;
  businessType: string | null;
  contactEmail: string;
  status: MerchantStatus;
  createdAt: string;
  updatedAt: string;
  /** Present on detail and create responses. */
  settings?: MerchantSettings;
}

/** Routing is manual (rules, then the acquirer priority): only the fallback is set here. */
export interface MerchantRoutingSettings {
  /** On failure, try the next acquirer in the decision's order. */
  fallbackEnabled: boolean;
  /** 1-3 */
  maxAttempts: number;
}

export interface MerchantPricingSettings {
  /** Basis points: 25 = 0.25 %. */
  platformFeeBps: number;
  /** Minor units. */
  platformFeeFixed: number;
}

export interface MerchantLimitSettings {
  /** Minor units. */
  minAmount: number;
  /** Minor units. */
  maxAmount: number;
}

/**
 * Merchant-wide permissions (Merchant edit > OTHER SETTINGS), both enforced by the API. Off:
 * `allowRefund` refuses every refund (409 REFUND_NOT_ALLOWED, MERCHANT_REFUND_DISABLED);
 * `allowStatusCheck` refuses the merchant API's payment and refund reads (403
 * STATUS_CHECK_NOT_ALLOWED). The panel's own reads are never affected.
 */
export interface MerchantPermissions {
  allowRefund: boolean;
  allowStatusCheck: boolean;
}

/** An extra contact of the merchant (at most 20). Stored only: nothing sends to it. */
export interface MerchantContact {
  /** 1-120 characters. */
  name: string;
  /** 6-15 digits, optional leading "+"; null when not given. */
  phone: string | null;
  email: string;
}

export interface MerchantSettings {
  id: string;
  merchantId: string;
  defaultCurrency: Currency;
  captureMode: CaptureMode;
  /**
   * PAY-IN on or off for the merchant (off: every payment is refused). Read only here; written
   * with `PUT /merchants/:id/acquirers`.
   */
  allowPayin: boolean;
  /** Read only here; written with `PUT /merchants/:id/payment-methods`. */
  paymentMethods?: MerchantPaymentMethods;
  routing: MerchantRoutingSettings;
  pricing: MerchantPricingSettings;
  limits: MerchantLimitSettings;
  permissions: MerchantPermissions;
  contacts: MerchantContact[];
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Banks / wallets a merchant offers: every one (`'all'`) or the listed master codes. */
export type MerchantMethodSelection = 'all' | string[];

/**
 * `GET` / `PUT /merchants/:id/payment-methods` (staff; Merchant edit > BANK SERVICES). Stored
 * only: it narrows what the hosted checkout shows and never refuses a payment. Defaults: every
 * method enabled, `'all'`.
 */
export interface MerchantPaymentMethods {
  card: { enabled: boolean };
  upi: { enabled: boolean };
  netbanking: { enabled: boolean; banks: MerchantMethodSelection };
  wallet: { enabled: boolean; wallets: MerchantMethodSelection };
  /** null until the first save. */
  updatedAt: string | null;
}

/** Body of `PUT /merchants/:id/payment-methods`: full replace (codes unique, max 500 each). */
export type ReplaceMerchantPaymentMethodsRequest = Omit<MerchantPaymentMethods, 'updatedAt'>;

/** Body of `PATCH /merchants/:id/settings`; nested objects are merged field by field. */
export interface UpdateMerchantSettingsRequest {
  defaultCurrency?: Currency;
  captureMode?: CaptureMode;
  routing?: Partial<MerchantRoutingSettings>;
  /** Admin only. */
  pricing?: Partial<MerchantPricingSettings>;
  limits?: Partial<MerchantLimitSettings>;
  permissions?: Partial<MerchantPermissions>;
  /** Replaces the whole list. */
  contacts?: MerchantContact[];
}

/**
 * Entry of `GET` / `PUT /merchants/:id/acquirers` (staff): one acquirer the merchant uses, at most
 * one per `gatewayCode`. Routing uses only active entries with verified credentials, in priority
 * order.
 */
export interface MerchantAcquirer {
  /** 1-100 characters: the entry's name. */
  title: string;
  gatewayCode: string;
  gatewayName: string;
  /** Integer 1-999, unique within the merchant; 1 is tried first. */
  priority: number;
  /** ACTIVE (true) or DISABLED (false). */
  active: boolean;
  allowRefund: boolean;
  /** Minutes 0-1440 the checkout link and a pending payment stay open; 0 = PayFlow's default (15). */
  sessionTimeout: number;
  /** Public credential fields only, in plain text. */
  credentials: Record<string, string | null>;
  /** Every secret field key -> `•••• abcd` (last four), or null (not stored or too short). */
  hints: Record<string, string | null>;
  /** Secret field keys that have a stored value. */
  secretsStored: string[];
  /** Last time the acquirer accepted the credentials. */
  verifiedAt: string | null;
  updatedAt: string | null;
  /**
   * Where the acquirer must send this merchant's webhooks (entered in the acquirer's dashboard);
   * verified with this entry's webhook secret. Built from the API's public base URL.
   */
  webhookUrl: string;
}

/** `GET` / `PUT /merchants/:id/acquirers`: entries sorted by priority. */
export interface MerchantAcquirers {
  allowPayin: boolean;
  acquirers: MerchantAcquirer[];
}

/** One entry of `PUT /merchants/:id/acquirers`. */
export interface MerchantAcquirerInput {
  title: string;
  gatewayCode: string;
  priority: number;
  /** Default true. */
  active?: boolean;
  /** Default true. */
  allowRefund?: boolean;
  /** Default 0. */
  sessionTimeout?: number;
  /** Public values as they should be stored; a secret only when it changes (blank keeps it). */
  credentials?: Record<string, string>;
}

/**
 * Body of `PUT /merchants/:id/acquirers`: replaces the whole list (entries left out are deleted),
 * at most 50. New or changed credentials are verified with the acquirer first; nothing is saved
 * on any error.
 */
export interface ReplaceMerchantAcquirersRequest {
  allowPayin?: boolean;
  acquirers: MerchantAcquirerInput[];
}

export interface CreateMerchantRequest {
  name: string;
  contactEmail: string;
  legalName?: string;
  website?: string;
  businessType?: string;
  /** The merchant's first login (role `merchant`); always required. */
  firstUser: { email: string; name: string; password: string };
}

/** The merchant secret as returned by create / regenerate; `secret` is shown exactly once. */
export interface MerchantSecretCredentials {
  mid: string;
  secret: string;
  prefix: string;
  last4: string;
}

/** `data` of `POST /merchants`. */
export interface CreateMerchantResult {
  merchant: Merchant;
  settings: MerchantSettings;
  user: User;
  credentials: MerchantSecretCredentials;
}

/** `GET /merchants/:id/credentials`: never contains the secret. */
export interface MerchantCredentials {
  mid: string;
  prefix: string;
  last4: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** `POST /merchants/:id/credentials/regenerate`. */
export interface RegeneratedCredentials extends MerchantSecretCredentials {
  createdAt: string;
}

export interface UpdateMerchantRequest {
  name?: string;
  legalName?: string | null;
  website?: string | null;
  businessType?: string | null;
  contactEmail?: string;
}

export interface UpdateMerchantStatusRequest {
  status: MerchantStatus;
  reason?: string;
}

export interface MerchantListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  status?: MerchantStatus;
  q?: string;
}

// ── Risk controls (Merchant edit > VELOCITY & MONITORING; CONTRACT 8.9, 13.2) ──

/** A caller address allowed to create payments with the API key: one IPv4 address or a range. */
export interface WhitelistIpEntry {
  /** Canonical dotted IPv4. */
  value: string;
  /** Last address of a range (>= value); null = the single address. */
  rangeEnd: string | null;
  /** Only active entries count; with none active there is no IP check. */
  active: boolean;
}

/**
 * The merchant's monitoring rules (Pay-In), checked when a payment is created; a payment that
 * breaks one is FAILED with `RISK_RULE_BLOCKED`. Values come back normalised: phones as digits,
 * domains as the bare host, emails and UPI IDs in lower case. At most 500 entries per list.
 */
export interface MerchantMonitoringRules {
  whitelistIps: WhitelistIpEntry[];
  blockedEmails: string[];
  blockedPhones: string[];
  blockedVpas: string[];
  blockedDomains: string[];
  /** Empty = every currency. */
  allowedCurrencies: Currency[];
}

export type MonitoringRuleList = keyof MerchantMonitoringRules;

/** `data` of `GET` / `PUT /merchants/:id/monitoring-rules` (staff). */
export interface MerchantMonitoringRulesData {
  monitoringRules: MerchantMonitoringRules;
  /** null until the first save. */
  updatedAt: string | null;
}

/** Body of `PUT /merchants/:id/monitoring-rules`: replaces every list (velocity limits untouched). */
export interface ReplaceMonitoringRulesRequest {
  monitoringRules: MerchantMonitoringRules;
}

/** Period windows of the velocity limits, in Asia/Kolkata time. */
export type VelocityPeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'halfYearly' | 'yearly';
/** Per-transaction limits: one per payment method (card covers debit and credit). */
export type VelocityMethod = PaymentMethod;

export const VELOCITY_PERIODS: readonly VelocityPeriod[] = [
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'halfYearly',
  'yearly',
];
export const VELOCITY_METHODS: readonly VelocityMethod[] = ['card', 'upi', 'wallet', 'netbanking'];

/** Minor units; 0 = none. `threshold` only records a warning, `limit` refuses the payment. */
export interface VelocityThresholdLimit {
  threshold: number;
  limit: number;
}

export interface MerchantVelocityLimits {
  /** Off = no limit is checked. */
  active: boolean;
  /**
   * Read only: the merchant's default currency at the last save (before any save: the current
   * one). Only payments in this currency are checked and counted.
   */
  currency: Currency;
  periods: Record<VelocityPeriod, VelocityThresholdLimit>;
  perTransaction: Record<VelocityMethod, VelocityThresholdLimit>;
}

/**
 * Pending, authorized and captured payments (refunds do not reduce it) of the current window, in
 * `velocityLimits.currency`. `windowEnd` is exclusive.
 */
export interface VelocityPeriodUsage {
  used: number;
  limit: number;
  threshold: number;
  windowStart: string;
  windowEnd: string;
}

/** `data` of `GET` / `PUT /merchants/:id/velocity-limits` (staff). */
export interface MerchantVelocityLimitsData {
  velocityLimits: MerchantVelocityLimits;
  usage: Record<VelocityPeriod, VelocityPeriodUsage>;
  /** `Asia/Kolkata`. */
  timezone: string;
  /** null until the first save. */
  updatedAt: string | null;
}

/**
 * Body of `PUT /merchants/:id/velocity-limits`: replaces the limits (monitoring rules untouched).
 * `currency` must not be sent; entries left out count as 0.
 */
export interface ReplaceVelocityLimitsRequest {
  velocityLimits: Omit<MerchantVelocityLimits, 'currency'>;
}

// ── Activity log ───────────────────────────────────────────────────────────

export type ActivityResourceType =
  | 'User'
  | 'Merchant'
  | 'MerchantSettings'
  | 'MerchantRiskSettings'
  | 'MerchantGatewayCredential'
  | 'ApiKey'
  | 'Gateway'
  | 'RoutingRule'
  | 'Payment'
  | 'Refund'
  | 'Chargeback'
  | 'WebhookEndpoint'
  | 'WebhookDelivery'
  | 'Settlement'
  | 'ReconciliationReport'
  | 'Discrepancy';

export const ACTIVITY_RESOURCE_TYPES: readonly ActivityResourceType[] = [
  'User',
  'Merchant',
  'MerchantSettings',
  'MerchantRiskSettings',
  'MerchantGatewayCredential',
  'ApiKey',
  'Gateway',
  'RoutingRule',
  'Payment',
  'Refund',
  'Chargeback',
  'WebhookEndpoint',
  'WebhookDelivery',
  'Settlement',
  'ReconciliationReport',
  'Discrepancy',
];

export interface ActivityActor {
  type: ActorType;
  id: string;
  /** Masked by the API (`ow***@example.com`). */
  email: string | null;
  role: string | null;
}

export interface ActivityLog {
  id: string;
  merchantId: string | null;
  actor: ActivityActor;
  /** Dotted lowercase, e.g. `api_key.created`. */
  action: string;
  resourceType: ActivityResourceType | string;
  resourceId: string | null;
  description: string;
  changes: { before: JsonValue; after: JsonValue } | null;
  metadata: JsonObject;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface ActivityLogListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  from?: string;
  to?: string;
  /** Comma separated on the wire; pass an array. */
  action?: string[];
  resourceType?: string;
  resourceId?: string;
  actorId?: string;
  q?: string;
}
