import { Injectable, inject } from '@angular/core';
import { Observable, forkJoin, of } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';

import {
  ApiResponse,
  CARD_NETWORK_OPTIONS,
  CardNetwork,
  Currency,
  IdOnly,
  PAYMENT_METHOD_OPTIONS,
  PaymentMethod,
  RoutingRule,
  RoutingRuleInput,
  RoutingRuleListQuery,
  RoutingRuleScope,
  SelectOption,
} from '../shared/models';
import { ApiService, GatewayOptionsService } from '../shared/services';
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
  /** Ordered: position 1 is the most preferred. */
  preferredGateways: string[];
  forcedGateways: string[];
  blockedGateways: string[];
}

/** Status of a rule as the list shows it (`enabled` true / false). */
export type RuleStatus = 'ACTIVE' | 'SUSPENDED';

/** List filters sent to the API; "Search Rules" is applied in the browser. */
export interface RoutingRuleFilters {
  scope: RoutingRuleScope;
  status: RuleStatus | null;
}

export const RULES_PAGE_SIZE = 10;
/** Largest page the API serves; the list loads every page of rules. */
const API_PAGE_LIMIT = 100;
/** Safety cap: at most this many pages (1,000 rules) are loaded. */
const MAX_PAGES = 10;

export const RULE_SCOPE_OPTIONS: SelectOption<RoutingRuleScope>[] = [
  { value: 'all', label: 'All' },
  { value: 'global', label: 'Global' },
  { value: 'merchant', label: 'Merchant' },
];

export const RULE_STATUS_OPTIONS: SelectOption<RuleStatus>[] = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
];

/** Status select of the rule form: Active / Suspended map to `enabled`. */
export const RULE_ENABLED_OPTIONS: SelectOption<boolean>[] = [
  { value: true, label: 'Active' },
  { value: false, label: 'Suspended' },
];

/**
 * Routing rules (CONTRACT 13.7). Routing is manual: a matching rule forces, prefers or blocks
 * acquirers; when no rule matches, the merchant's acquirer priority decides the order.
 */
@Injectable({ providedIn: 'root' })
export class RoutingRulesService {
  private readonly api = inject(ApiService);
  private readonly gatewayDirectory = inject(GatewayOptionsService);

  /** Acquirer pickers of the rule form and filters; empty when the list cannot be loaded. */
  acquirerOptions(): Observable<SelectOption[]> {
    return this.gatewayDirectory.loadSelectOptions();
  }

  list(query: RoutingRuleListQuery): Observable<ApiResponse<RoutingRule[]>> {
    return this.api.get<RoutingRule[]>('routing/rules', query);
  }

  /**
   * Every rule matching the filters, by priority (the page searches and paginates them in the
   * browser like the reference panel's rule list). Quiet: the page renders the error itself.
   */
  listAll(filters: RoutingRuleFilters): Observable<RoutingRule[]> {
    const query: RoutingRuleListQuery = {
      page: 1,
      limit: API_PAGE_LIMIT,
      sort: 'priority',
      scope: filters.scope,
      ...(filters.status ? { enabled: filters.status === 'ACTIVE' } : {}),
    };
    const fetch = (page: number) =>
      this.api.get<RoutingRule[]>('routing/rules', { ...query, page }, { skipErrorToast: true });
    return fetch(1).pipe(
      switchMap((first) => {
        const pages = Math.min(first.pagination?.totalPages ?? 1, MAX_PAGES);
        if (pages <= 1) {
          return of(first.data);
        }
        const rest = Array.from({ length: pages - 1 }, (_, index) => fetch(index + 2));
        return forkJoin(rest).pipe(
          map((responses) => [first, ...responses].flatMap((response) => response.data)),
        );
      }),
    );
  }

  create(body: RoutingRuleInput): Observable<ApiResponse<RoutingRule>> {
    return this.api.post<RoutingRule>('routing/rules', body, { skipErrorToast: true });
  }

  update(id: string, body: Partial<RoutingRuleInput>): Observable<ApiResponse<RoutingRule>> {
    return this.api.patch<RoutingRule>(`routing/rules/${id}`, body, { skipErrorToast: true });
  }

  /** Inline toggles / reordering: the interceptor toasts a failure, the page then reloads. */
  patch(id: string, body: Partial<RoutingRuleInput>): Observable<ApiResponse<RoutingRule>> {
    return this.api.patch<RoutingRule>(`routing/rules/${id}`, body);
  }

  /** Quiet: the page toasts 'Failed to delete rule.' or the API message. */
  remove(id: string): Observable<ApiResponse<IdOnly>> {
    return this.api.delete<IdOnly>(`routing/rules/${id}`, null, { skipErrorToast: true });
  }

  // ── Form mapping ────────────────────────────────────────────────────────

  emptyForm(nextPriority: number): RoutingRuleFormValue {
    return {
      name: '',
      description: '',
      enabled: true,
      priority: nextPriority,
      conditions: { amountMin: '', amountMax: '', methods: [], currencies: [], cardNetworks: [] },
      preferredGateways: [],
      forcedGateways: [],
      blockedGateways: [],
    };
  }

  toForm(rule: RoutingRule): RoutingRuleFormValue {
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
      preferredGateways: [...rule.preferredGateways],
      forcedGateways: [...rule.forcedGateways],
      blockedGateways: [...rule.blockedGateways],
    };
  }

  /**
   * Full RoutingRuleInput (used for create and edit; PATCH accepts the full shape too). Never
   * carries `strategy` or `weights`: routing is manual and the API refuses weights.
   */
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
      preferredGateways: value.preferredGateways.filter(
        (code) => !value.blockedGateways.includes(code),
      ),
      forcedGateways: [...value.forcedGateways],
      blockedGateways: [...value.blockedGateways],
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
    const methods = value.conditions.methods;
    if (value.conditions.cardNetworks.length && methods.length && !methods.includes('card')) {
      issues['conditions.cardNetworks'] = 'Card networks need the card method.';
    }
    return issues;
  }

  /**
   * "Rule Name" must be unique within its scope (the merchant's rules, or the global rules),
   * case-insensitive. The API does not enforce it; the panel does, like the reference panel's
   * rule form.
   */
  nameTaken(
    name: string,
    merchantId: string | null,
    rules: readonly RoutingRule[],
    exceptId: string | null = null,
  ): boolean {
    const wanted = name.trim().toLowerCase();
    return (
      !!wanted &&
      rules.some(
        (rule) =>
          rule.id !== exceptId &&
          rule.merchantId === merchantId &&
          rule.name.trim().toLowerCase() === wanted,
      )
    );
  }

  nameTakenMessage(name: string): string {
    return `A rule named "${name.trim()}" already exists. Please use a different Rule Name.`;
  }

  // ── Display ─────────────────────────────────────────────────────────────

  /** "Search Rules": name, description or acquirer code / name (case-insensitive). */
  searchRules(rules: readonly RoutingRule[], term: string): RoutingRule[] {
    const wanted = term.trim().toLowerCase();
    if (!wanted) {
      return [...rules];
    }
    return rules.filter((rule) =>
      [
        rule.name,
        rule.description ?? '',
        ...rule.forcedGateways,
        ...rule.preferredGateways,
        ...rule.blockedGateways,
        ...this.describeGateways(rule).map((line) => line.value),
      ].some((text) => text.toLowerCase().includes(wanted)),
    );
  }

  status(rule: Pick<RoutingRule, 'enabled'>): RuleStatus {
    return rule.enabled ? 'ACTIVE' : 'SUSPENDED';
  }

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
