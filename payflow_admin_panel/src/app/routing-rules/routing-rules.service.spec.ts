import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { DEFAULT_ROUTING_WEIGHTS, RoutingRule } from '../shared/models';
import { RoutingRuleFormValue, RoutingRulesService } from './routing-rules.service';

const RULE: RoutingRule = {
  id: 'rule_1',
  merchantId: 'mer_1',
  name: 'UPI to the cheapest gateway',
  description: null,
  enabled: true,
  priority: 10,
  conditions: { amountMin: 10000, amountMax: null, methods: ['upi'], currencies: ['INR'], cardNetworks: [] },
  strategy: 'LOWEST_COST',
  preferredGateways: [],
  forcedGateways: [],
  blockedGateways: ['acquirer_two'],
  weights: null,
  matchCount: 3,
  lastMatchedAt: null,
  createdBy: 'usr_1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('RoutingRulesService', () => {
  let service: RoutingRulesService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(RoutingRulesService);
  });

  function form(overrides: Partial<RoutingRuleFormValue> = {}): RoutingRuleFormValue {
    return { ...service.toForm(RULE, DEFAULT_ROUTING_WEIGHTS), ...overrides };
  }

  it('maps a rule to the form and back to the API input', () => {
    const value = form();
    expect(value.conditions.amountMin).toBe('100.00');
    expect(value.weights).toEqual(DEFAULT_ROUTING_WEIGHTS);
    const input = service.buildInput({ ...value, description: '  ' });
    expect(input.conditions).toEqual({
      amountMin: 10000,
      amountMax: null,
      methods: ['upi'],
      currencies: ['INR'],
      cardNetworks: [],
    });
    expect(input.weights).toBeNull();
    expect(input.description).toBe('');
  });

  it('sends weights only for WEIGHTED and drops card networks when card is not a method', () => {
    const input = service.buildInput(
      form({
        strategy: 'WEIGHTED',
        weights: { successRate: 60, cost: 20, latency: 10, priority: 10 },
        conditions: { ...form().conditions, cardNetworks: ['visa'] },
      }),
    );
    expect(input.weights).toEqual({ successRate: 60, cost: 20, latency: 10, priority: 10 });
    expect(input.conditions?.cardNetworks).toEqual([]);
  });

  it('mirrors the API rule checks', () => {
    const issues = service.validate(
      form({
        conditions: { ...form().conditions, amountMin: '500', amountMax: '100' },
        forcedGateways: ['acquirer_two'],
        preferredGateways: ['acquirer_two'],
        strategy: 'WEIGHTED',
        weights: { successRate: 0, cost: 0, latency: 0, priority: 0 },
      }),
    );
    expect(Object.keys(issues).sort()).toEqual([
      'blockedGateways',
      'conditions.amountMax',
      'preferredGateways',
      'weights.successRate',
    ]);
    expect(service.validate(form())).toEqual({});
  });

  it('describes conditions and gateway constraints in words', () => {
    expect(service.describeConditions(RULE)).toEqual(['From ₹100.00', 'UPI', 'INR']);
    expect(
      service.describeConditions({
        ...RULE,
        conditions: { amountMin: null, amountMax: null, methods: [], currencies: [], cardNetworks: [] },
      }),
    ).toEqual(['Every payment']);
    expect(service.describeGateways({ ...RULE, preferredGateways: ['acquirer_three', 'razorpay'] })).toEqual([
      { label: 'Prefer', value: 'Acquirer three > Razorpay' },
      { label: 'Block', value: 'Acquirer two' },
    ]);
  });
});
