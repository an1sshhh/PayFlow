/** Routing rules, strategies and the routing decision (CONTRACT 9.2, 13.7). */
import { CardNetwork, Currency, PaymentMethod } from './common.model';
import { CircuitState, HealthStatus } from './gateway.model';

export type RoutingStrategy = 'SUCCESS_RATE' | 'LOWEST_COST' | 'PRIORITY' | 'WEIGHTED';
export type RoutingSource = 'REQUEST_OVERRIDE' | 'RULE' | 'MERCHANT_DEFAULT' | 'PLATFORM_DEFAULT';
export type RoutingRejectionReason =
  | 'EXCLUDED_BY_REQUEST'
  | 'GATEWAY_DISABLED'
  | 'GATEWAY_NOT_CONFIGURED'
  | 'NOT_ENABLED_FOR_MERCHANT'
  | 'BLOCKED_BY_RULE'
  | 'NOT_ALLOWED_BY_RULE'
  | 'METHOD_NOT_SUPPORTED'
  | 'CURRENCY_NOT_SUPPORTED'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'GATEWAY_DOWN'
  | 'CIRCUIT_OPEN';

export const ROUTING_STRATEGIES: readonly RoutingStrategy[] = [
  'SUCCESS_RATE',
  'LOWEST_COST',
  'PRIORITY',
  'WEIGHTED',
];

export const ROUTING_STRATEGY_LABELS: Record<RoutingStrategy, string> = {
  SUCCESS_RATE: 'Highest success rate',
  LOWEST_COST: 'Lowest cost',
  PRIORITY: 'Gateway priority',
  WEIGHTED: 'Weighted score',
};

/** What each strategy does; used wherever `GET /routing/strategies` is not available (merchant users). */
export const STRATEGY_DESCRIPTIONS: Record<RoutingStrategy, string> = {
  SUCCESS_RATE: 'Rank gateways by their recent success rate for the payment method.',
  LOWEST_COST: 'Rank gateways by the fee they charge for this amount and method.',
  PRIORITY: 'Follow the configured gateway priority order.',
  WEIGHTED: 'Blend success rate, cost, latency and priority with your own weights.',
};

export const ROUTING_REJECTION_LABELS: Record<RoutingRejectionReason, string> = {
  EXCLUDED_BY_REQUEST: 'Excluded by the request',
  GATEWAY_DISABLED: 'Gateway disabled',
  GATEWAY_NOT_CONFIGURED: 'Credentials not configured',
  NOT_ENABLED_FOR_MERCHANT: 'Not enabled for this merchant',
  BLOCKED_BY_RULE: 'Blocked by a routing rule',
  NOT_ALLOWED_BY_RULE: 'Not allowed by a routing rule',
  METHOD_NOT_SUPPORTED: 'Payment method not supported',
  CURRENCY_NOT_SUPPORTED: 'Currency not supported',
  AMOUNT_OUT_OF_RANGE: 'Amount outside the gateway limits',
  GATEWAY_DOWN: 'Gateway is down',
  CIRCUIT_OPEN: 'Circuit breaker is open',
};

/** Integers 0-100; the sum must be greater than 0. */
export interface RoutingWeights {
  successRate: number;
  cost: number;
  latency: number;
  priority: number;
}

export const DEFAULT_ROUTING_WEIGHTS: RoutingWeights = {
  successRate: 50,
  cost: 30,
  latency: 10,
  priority: 10,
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
  strategy: RoutingStrategy;
  preferredGateways: string[];
  forcedGateways: string[];
  blockedGateways: string[];
  weights: RoutingWeights | null;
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
  strategy: RoutingStrategy;
  preferredGateways?: string[];
  forcedGateways?: string[];
  blockedGateways?: string[];
  weights?: RoutingWeights | null;
}

export type RoutingRuleScope = 'merchant' | 'global' | 'all';

export interface RoutingRuleListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  enabled?: boolean;
  strategy?: RoutingStrategy;
  scope?: RoutingRuleScope;
}

/** Entry of `GET /routing/strategies`. */
export interface RoutingStrategyInfo {
  strategy: RoutingStrategy;
  label: string;
  description: string;
}

/** Body of `POST /routing/simulate` (a dry run; nothing is stored). */
export interface RoutingSimulationRequest {
  /** Minor units. */
  amount: number;
  currency?: Currency;
  method: PaymentMethod;
  cardNetwork?: CardNetwork;
  strategy?: RoutingStrategy;
  preferredGateway?: string;
  excludeGateways?: string[];
}

export interface RoutingCandidate {
  gatewayCode: string;
  /** 1-based; the fallback order. */
  rank: number;
  /** 0-1, higher is better. */
  score: number;
  /** 0-1 (smoothed). */
  successRate: number;
  sampleSize?: number;
  avgLatencyMs?: number;
  /** Gateway fee in minor units for this amount and method. */
  estimatedFee: number;
  costBps?: number;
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
  strategy: RoutingStrategy;
  source: RoutingSource;
  ruleId: string | null;
  ruleName: string | null;
  weights?: RoutingWeights | null;
  /** Gateway code of the first candidate, `null` when there is none. */
  selected: string | null;
  candidates: RoutingCandidate[];
  rejected: RoutingRejection[];
  decidedAt: string;
  evaluationMs?: number;
}
