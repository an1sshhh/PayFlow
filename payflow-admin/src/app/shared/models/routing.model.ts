/**
 * Routing rules and the routing decision (CONTRACT 9.2, 12.2, 13.7). Routing is manual: a matching
 * rule forces, prefers or blocks acquirers; otherwise the merchant's acquirer priority decides.
 */
import { CardNetwork, Currency, PaymentMethod } from './common.model';
import { CircuitState, HealthStatus } from './gateway.model';

/** The only strategy since routing became manual. */
export type RoutingStrategy = 'PRIORITY';
/** RULE = a rule matched; MERCHANT_PRIORITY = no rule matched. */
export type RoutingSource = 'RULE' | 'MERCHANT_PRIORITY';
export type RoutingRejectionReason =
  | 'EXCLUDED_BY_REQUEST'
  | 'GATEWAY_DISABLED'
  | 'GATEWAY_NOT_CONFIGURED'
  | 'NO_MERCHANT_ACQUIRER'
  | 'BLOCKED_BY_RULE'
  | 'NOT_ALLOWED_BY_RULE'
  | 'METHOD_NOT_SUPPORTED'
  | 'CURRENCY_NOT_SUPPORTED'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'GATEWAY_DOWN'
  | 'CIRCUIT_OPEN';

/**
 * Labels of the strategy and source of a decision. Decisions stored before routing became manual
 * may still carry the retired values, so they keep a label.
 */
const STRATEGY_LABELS: Readonly<Record<string, string>> = {
  PRIORITY: 'Acquirer priority',
  SUCCESS_RATE: 'Highest success rate (retired)',
  LOWEST_COST: 'Lowest cost (retired)',
  WEIGHTED: 'Weighted score (retired)',
};

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  RULE: 'Routing rule',
  MERCHANT_PRIORITY: 'Merchant acquirer priority',
  REQUEST_OVERRIDE: 'Requested in the payment (retired)',
  MERCHANT_DEFAULT: 'Merchant default (retired)',
  PLATFORM_DEFAULT: 'Platform default (retired)',
};

/** Display label of a decision's `strategy` (unknown values are shown as they are). */
export function routingStrategyLabel(strategy: string | null | undefined): string {
  return strategy ? (STRATEGY_LABELS[strategy] ?? strategy) : '-';
}

/** Display label of a decision's `source` (unknown values are shown as they are). */
export function routingSourceLabel(source: string | null | undefined): string {
  return source ? (SOURCE_LABELS[source] ?? source) : '-';
}

export const ROUTING_REJECTION_LABELS: Record<RoutingRejectionReason, string> = {
  EXCLUDED_BY_REQUEST: 'Excluded by the request',
  GATEWAY_DISABLED: 'Acquirer disabled',
  GATEWAY_NOT_CONFIGURED: 'Credentials not configured',
  NO_MERCHANT_ACQUIRER: 'No active acquirer for this merchant',
  BLOCKED_BY_RULE: 'Blocked by a routing rule',
  NOT_ALLOWED_BY_RULE: 'Not allowed by a routing rule',
  METHOD_NOT_SUPPORTED: 'Payment method not supported',
  CURRENCY_NOT_SUPPORTED: 'Currency not supported',
  AMOUNT_OUT_OF_RANGE: 'Amount outside the acquirer limits',
  GATEWAY_DOWN: 'Acquirer is down',
  CIRCUIT_OPEN: 'Circuit breaker is open',
};

export interface RoutingRuleConditions {
  /** Minor units. */
  amountMin: number | null;
  /** Minor units. */
  amountMax: number | null;
  methods: PaymentMethod[];
  currencies: Currency[];
  cardNetworks: CardNetwork[];
}

export interface RoutingRule {
  id: string;
  /** `null` = global rule (created by an admin with no merchant selected). */
  merchantId: string | null;
  name: string;
  description: string | null;
  enabled: boolean;
  /** Lower = evaluated first. */
  priority: number;
  conditions: RoutingRuleConditions;
  /** Always `PRIORITY`. */
  strategy: RoutingStrategy;
  /** Tried first, in this order; then the merchant's acquirer priority. */
  preferredGateways: string[];
  /** When not empty, only these are used. */
  forcedGateways: string[];
  /** Never used. */
  blockedGateways: string[];
  matchCount: number;
  lastMatchedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Body of `POST /routing/rules`; every field is optional on `PATCH`. */
export interface RoutingRuleInput {
  name: string;
  description?: string;
  enabled?: boolean;
  /** Integer 1-1000. */
  priority: number;
  conditions?: Partial<RoutingRuleConditions>;
  preferredGateways?: string[];
  forcedGateways?: string[];
  blockedGateways?: string[];
}

export type RoutingRuleScope = 'merchant' | 'global' | 'all';

export interface RoutingRuleListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  enabled?: boolean;
  scope?: RoutingRuleScope;
}

/** Body of `POST /routing/simulate` (a dry run; nothing is stored). */
export interface RoutingSimulationRequest {
  /** Minor units. */
  amount: number;
  currency?: Currency;
  method: PaymentMethod;
  cardNetwork?: CardNetwork;
  preferredGateway?: string;
  excludeGateways?: string[];
}

export interface RoutingCandidate {
  gatewayCode: string;
  /** 1-based; the fallback order. */
  rank: number;
  /** The priority position normalized: 1 = first, 0 = last. */
  score: number;
  /** 0-1 (smoothed). */
  successRate: number;
  sampleSize?: number;
  avgLatencyMs?: number;
  /** Gateway fee in minor units for this amount and method. */
  estimatedFee: number;
  costBps?: number;
  /** The merchant's acquirer priority (1 = first). */
  priority?: number;
  healthStatus: HealthStatus;
  circuitState?: CircuitState;
  reasons?: string[];
}

export interface RoutingRejection {
  gatewayCode: string;
  reason: RoutingRejectionReason;
  detail?: string;
}

/** Result of the simulate endpoint; a trimmed copy is stored on `Payment.routing`. */
export interface RoutingDecision {
  /** `PRIORITY`; older stored decisions may carry a retired strategy (see `routingStrategyLabel`). */
  strategy: string;
  /** A `RoutingSource`; older stored decisions may carry a retired source (see `routingSourceLabel`). */
  source: string;
  ruleId: string | null;
  ruleName: string | null;
  /** Gateway code of the first candidate, `null` when there is none. */
  selected: string | null;
  candidates: RoutingCandidate[];
  rejected: RoutingRejection[];
  decidedAt: string;
  evaluationMs?: number;
}
