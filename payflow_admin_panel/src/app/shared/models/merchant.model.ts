/** Merchants, merchant settings, credentials and the activity log (CONTRACT 13.2, 13.4, 13.5). */
import { User } from './auth.model';
import { ActorType, CaptureMode, Currency, JsonObject, JsonValue } from './common.model';
import { RoutingStrategy, RoutingWeights } from './routing.model';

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

export interface MerchantRoutingSettings {
  defaultStrategy: RoutingStrategy;
  weights: RoutingWeights;
  /** Gateway codes; an empty array means every gateway. */
  enabledGateways: string[];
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

export interface MerchantSettings {
  id: string;
  merchantId: string;
  defaultCurrency: Currency;
  captureMode: CaptureMode;
  routing: MerchantRoutingSettings;
  pricing: MerchantPricingSettings;
  limits: MerchantLimitSettings;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Body of `PATCH /merchants/:id/settings`; nested objects are merged field by field. */
export interface UpdateMerchantSettingsRequest {
  defaultCurrency?: Currency;
  captureMode?: CaptureMode;
  routing?: Partial<Omit<MerchantRoutingSettings, 'weights'>> & {
    weights?: Partial<RoutingWeights>;
  };
  /** Admin only. */
  pricing?: Partial<MerchantPricingSettings>;
  limits?: Partial<MerchantLimitSettings>;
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

// ── Activity log ───────────────────────────────────────────────────────────

export type ActivityResourceType =
  | 'User'
  | 'Merchant'
  | 'MerchantSettings'
  | 'ApiKey'
  | 'Gateway'
  | 'RoutingRule'
  | 'Payment'
  | 'Refund'
  | 'WebhookEndpoint'
  | 'WebhookDelivery'
  | 'Settlement'
  | 'ReconciliationReport'
  | 'Discrepancy';

export const ACTIVITY_RESOURCE_TYPES: readonly ActivityResourceType[] = [
  'User',
  'Merchant',
  'MerchantSettings',
  'ApiKey',
  'Gateway',
  'RoutingRule',
  'Payment',
  'Refund',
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
