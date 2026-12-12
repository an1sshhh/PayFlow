import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map, shareReplay } from 'rxjs/operators';

import {
  ApiResponse,
  CARD_NETWORK_OPTIONS,
  CardNetwork,
  Currency,
  IdOnly,
  PAYMENT_METHOD_OPTIONS,
  PaymentMethod,
  ROUTING_STRATEGIES,
  ROUTING_STRATEGY_LABELS,
  RoutingRule,
  RoutingRuleInput,
  RoutingRuleListQuery,
  RoutingStrategy,
  RoutingStrategyInfo,
  RoutingWeights,
} from '../shared/models';
import { ApiService, toData } from '../shared/services';
import { formatMoney, fromMinorUnits, gatewayLabel, toMinorUnits } from '../shared/utils';

/** Values of the rule form (amounts in major units as typed). */
export interface RoutingRuleFormValue {
  name: string;
  description: string;
  enabled: boolean;
  priority: number | null;
  conditions: {
    amountMin: string;
    amountMax: string;
    methods: PaymentMethod[];
    currencies: Currency[];
    cardNetworks: CardNetwork[];
  };
  strategy: RoutingStrategy;
  /** Ordered: position 1 is the most preferred. */
  preferredGateways: string[];
  forcedGateways: string[];
  blockedGateways: string[];
  weights: RoutingWeights;
}

/** Fallback when `GET /routing/strategies` is unavailable. */
const STRATEGY_DESCRIPTIONS: Record<RoutingStrategy, string> = {
  SUCCESS_RATE: 'Rank gateways by their recent success rate for the payment method.',
  LOWEST_COST: 'Rank gateways by the fee they charge for this amount and method.',
  PRIORITY: 'Follow the configured gateway priority order.',
  WEIGHTED: 'Blend success rate, cost, latency and priority with your own weights.',
};

export const WEIGHT_KEYS: readonly (keyof RoutingWeights)[] = [
  'successRate',
  'cost',
  'latency',
  'priority',
];

export const WEIGHT_LABELS: Record<keyof RoutingWeights, string> = {
  successRate: 'Success rate',
  cost: 'Cost',
  latency: 'Latency',
  priority: 'Priority',
};

/** Routing rules (CONTRACT 13.7). */
@Injectable({ providedIn: 'root' })
export class RoutingRulesService {
  private readonly api = inject(ApiService);
  private strategies$: Observable<RoutingStrategyInfo[]> | null = null;

  list(query: RoutingRuleListQuery): Observable<ApiResponse<RoutingRule[]>> {
    return this.api.get<RoutingRule[]>('routing/rules', query);
  }

  create(body: RoutingRuleInput): Observable<ApiResponse<RoutingRule>> {
    return this.api.post<RoutingRule>('routing/rules', body, { skipErrorToast: true });
  }

  update(id: string, body: Partial<RoutingRuleInput>): Observable<ApiResponse<RoutingRule>> {
    return this.api.patch<RoutingRule>(`routing/rules/${id}`, body, { skipErrorToast: true });
  }

  /** Quiet variant for inline toggles / reordering: the page shows its own toast. */
  patch(id: string, body: Partial<RoutingRuleInput>): Observable<ApiResponse<RoutingRule>> {
    return this.api.patch<RoutingRule>(`routing/rules/${id}`, body);
  }

  remove(id: string): Observable<ApiResponse<IdOnly>> {
    return this.api.delete<IdOnly>(`routing/rules/${id}`);
  }

  /** The four strategies with their descriptions (cached; falls back to built-in text). */
  strategies(): Observable<RoutingStrategyInfo[]> {
    if (!this.strategies$) {
      this.strategies$ = this.api
        .get<RoutingStrategyInfo[]>('routing/strategies', null, { skipErrorToast: true })
        .pipe(
          toData(),
          catchError(() => of(this.defaultStrategies())),
          shareReplay(1),
        );
    }
    return this.strategies$;
  }

  defaultStrategies(): RoutingStrategyInfo[] {
    return ROUTING_STRATEGIES.map((strategy) => ({
      strategy,
      label: ROUTING_STRATEGY_LABELS[strategy],
      description: STRATEGY_DESCRIPTIONS[strategy],
    }));
  }

  strategyLabel(strategy: RoutingStrategy | string | null | undefined): string {
    return strategy ? (ROUTING_STRATEGY_LABELS[strategy as RoutingStrategy] ?? strategy) : '-';
  }

  // ── Form mapping ────────────────────────────────────────────────────────

  emptyForm(nextPriority: number, defaults: RoutingWeights): RoutingRuleFormValue {
    return {
      name: '',
      description: '',
      enabled: true,
      priority: nextPriority,
      conditions: { amountMin: '', amountMax: '', methods: [], currencies: [], cardNetworks: [] },
      strategy: 'SUCCESS_RATE',
      preferredGateways: [],
      forcedGateways: [],
      blockedGateways: [],
      weights: { ...defaults },
    };
  }

  toForm(rule: RoutingRule, defaults: RoutingWeights): RoutingRuleFormValue {
    return {
      name: rule.name,
      description: rule.description ?? '',
      enabled: rule.enabled,
      priority: rule.priority,
      conditions: {
        amountMin:
          rule.conditions.amountMin === null ? '' : fromMinorUnits(rule.conditions.amountMin),
        amountMax:
          rule.conditions.amountMax === null ? '' : fromMinorUnits(rule.conditions.amountMax),
        methods: [...(rule.conditions.methods ?? [])],
        currencies: [...(rule.conditions.currencies ?? [])],
        cardNetworks: [...(rule.conditions.cardNetworks ?? [])],
      },
      strategy: rule.strategy,
      preferredGateways: [...rule.preferredGateways],
      forcedGateways: [...rule.forcedGateways],
      blockedGateways: [...rule.blockedGateways],
      weights: rule.weights ? { ...rule.weights } : { ...defaults },
    };
  }

  /** Full RoutingRuleInput (used for create and edit; PATCH accepts the full shape too). */
  buildInput(value: RoutingRuleFormValue): RoutingRuleInput {
    const methods = value.conditions.methods;
    const cardAllowed = methods.length === 0 || methods.includes('card');
    return {
      name: value.name.trim(),
      description: value.description.trim(),
      enabled: value.enabled,
      priority: value.priority ?? 1,
      conditions: {
        amountMin: value.conditions.amountMin ? toMinorUnits(value.conditions.amountMin) : null,
        amountMax: value.conditions.amountMax ? toMinorUnits(value.conditions.amountMax) : null,
        methods: [...methods],
        currencies: [...value.conditions.currencies],
        cardNetworks: cardAllowed ? [...value.conditions.cardNetworks] : [],
      },
      strategy: value.strategy,
      preferredGateways: value.preferredGateways.filter(
        (code) => !value.blockedGateways.includes(code),
      ),
      forcedGateways: [...value.forcedGateways],
      blockedGateways: [...value.blockedGateways],
      weights: value.strategy === 'WEIGHTED' ? { ...value.weights } : null,
    };
  }

  /**
   * Client-side mirror of the API's `422 INVALID_ROUTING_RULE` checks, keyed by form path.
   * The API stays the authority; this only avoids a round trip for obvious mistakes.
   */
  validate(value: RoutingRuleFormValue): Record<string, string> {
    const issues: Record<string, string> = {};
    const min = value.conditions.amountMin ? toMinorUnits(value.conditions.amountMin) : null;
    const max = value.conditions.amountMax ? toMinorUnits(value.conditions.amountMax) : null;
    if (min !== null && max !== null && min > max) {
      issues['conditions.amountMax'] = 'The maximum must be at least the minimum.';
    }
    const overlap = value.forcedGateways.filter((code) => value.blockedGateways.includes(code));
    if (overlap.length) {
      issues['blockedGateways'] =
        `${overlap.map(gatewayLabel).join(', ')} cannot be both forced and blocked.`;
    }
    const preferredBlocked = value.preferredGateways.filter((code) =>
      value.blockedGateways.includes(code),
    );
    if (preferredBlocked.length) {
      issues['preferredGateways'] =
        `${preferredBlocked.map(gatewayLabel).join(', ')} is blocked and cannot be preferred.`;
    }
    if (value.strategy === 'WEIGHTED') {
      const sum = WEIGHT_KEYS.reduce((total, key) => total + (value.weights[key] ?? 0), 0);
      if (sum <= 0) {
        issues['weights.successRate'] = 'At least one weight must be greater than 0.';
      }
    }
    const methods = value.conditions.methods;
    if (value.conditions.cardNetworks.length && methods.length && !methods.includes('card')) {
      issues['conditions.cardNetworks'] = 'Card networks need the card method.';
    }
    return issues;
  }

  // ── Display ─────────────────────────────────────────────────────────────

  /** Human readable conditions: ["Amount ₹100.00 - ₹5,000.00", "Methods: UPI"]. */
  describeConditions(rule: RoutingRule): string[] {
    const { amountMin, amountMax, methods, currencies, cardNetworks } = rule.conditions;
    const currency = currencies?.length === 1 ? currencies[0] : 'INR';
    const parts: string[] = [];
    if (amountMin !== null && amountMax !== null) {
      parts.push(`${formatMoney(amountMin, currency)} - ${formatMoney(amountMax, currency)}`);
    } else if (amountMin !== null) {
      parts.push(`From ${formatMoney(amountMin, currency)}`);
    } else if (amountMax !== null) {
      parts.push(`Up to ${formatMoney(amountMax, currency)}`);
    }
    if (methods?.length) {
      parts.push(methods.map((method) => labelOf(PAYMENT_METHOD_OPTIONS, method)).join(', '));
    }
    if (currencies?.length) {
      parts.push(currencies.join(', '));
    }
    if (cardNetworks?.length) {
      parts.push(cardNetworks.map((network) => labelOf(CARD_NETWORK_OPTIONS, network)).join(', '));
    }
    return parts.length ? parts : ['Every payment'];
  }

  /** Human readable gateway constraints of a rule. */
  describeGateways(rule: RoutingRule): { label: string; value: string }[] {
    const lines: { label: string; value: string }[] = [];
    if (rule.forcedGateways.length) {
      lines.push({ label: 'Only', value: rule.forcedGateways.map(gatewayLabel).join(', ') });
    }
    if (rule.preferredGateways.length) {
      lines.push({
        label: 'Prefer',
        value: rule.preferredGateways.map(gatewayLabel).join(' > '),
      });
    }
    if (rule.blockedGateways.length) {
      lines.push({ label: 'Block', value: rule.blockedGateways.map(gatewayLabel).join(', ') });
    }
    return lines;
  }
}

function labelOf<T extends string>(options: { value: T; label: string }[], value: T): string {
  return options.find((option) => option.value === value)?.label ?? value;
}
