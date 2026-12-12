import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { RoutingDecision } from '../shared/models';
import { RoutingSimulatorService } from './routing-simulator.service';

/**
 * A WEIGHTED decision in the shape of `POST /core/routing/simulate`. PayFlow ships one acquirer
 * (razorpay); the other two codes are neutral placeholders that prove the page handles N acquirers.
 */
const WEIGHTED: RoutingDecision = {
  strategy: 'WEIGHTED',
  source: 'REQUEST_OVERRIDE',
  ruleId: 'rule_6G14mw0774c5js0NtzQFq0',
  ruleName: 'High-value cards by success rate',
  weights: { successRate: 70, cost: 10, latency: 10, priority: 10 },
  selected: 'razorpay',
  candidates: [
    {
      gatewayCode: 'razorpay',
      rank: 1,
      score: 0.8755,
      successRate: 0.8529,
      sampleSize: 24,
      avgLatencyMs: 456,
      estimatedFee: 50000,
      costBps: 200,
      priority: 1,
      healthStatus: 'UP',
      circuitState: 'CLOSED',
      reasons: [],
    },
    {
      gatewayCode: 'acquirer_three',
      rank: 2,
      score: 0.7658,
      successRate: 0.85,
      sampleSize: 10,
      avgLatencyMs: 574,
      estimatedFee: 43750,
      costBps: 175,
      priority: 5,
      healthStatus: 'UP',
      circuitState: 'CLOSED',
      reasons: [],
    },
    {
      gatewayCode: 'acquirer_two',
      rank: 3,
      score: 0.65,
      successRate: 0.8571,
      sampleSize: 4,
      avgLatencyMs: 860,
      estimatedFee: 72800,
      costBps: 291,
      priority: 2,
      healthStatus: 'UP',
      circuitState: 'CLOSED',
      reasons: [],
    },
  ],
  rejected: [],
  decidedAt: '2026-12-11T20:22:08.529Z',
  evaluationMs: 5,
};

describe('RoutingSimulatorService', () => {
  let service: RoutingSimulatorService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(RoutingSimulatorService);
  });

  it('builds the simulate body in minor units and drops the card network for other methods', () => {
    expect(
      service.buildRequest({
        amount: '25,000.50',
        currency: 'INR',
        method: 'card',
        cardNetwork: 'visa',
        strategy: null,
        preferredGateway: null,
        excludeGateways: [],
      }),
    ).toEqual({ amount: 2500050, currency: 'INR', method: 'card', cardNetwork: 'visa' });

    expect(
      service.buildRequest({
        amount: '500',
        currency: 'INR',
        method: 'upi',
        cardNetwork: 'visa',
        strategy: 'LOWEST_COST',
        preferredGateway: 'acquirer_three',
        excludeGateways: ['acquirer_two'],
      }),
    ).toEqual({
      amount: 50000,
      currency: 'INR',
      method: 'upi',
      strategy: 'LOWEST_COST',
      preferredGateway: 'acquirer_three',
      excludeGateways: ['acquirer_two'],
    });
  });

  it('recomputes the weighted contributions so that they add up to the API score', () => {
    const view = service.explain(WEIGHTED, { amount: 2500000, currency: 'INR', method: 'card' });
    for (const candidate of view.candidates) {
      const sum = candidate.factors.reduce(
        (total, factor) => total + (factor.contribution ?? 0),
        0,
      );
      expect(sum).toBeCloseTo(candidate.candidate.score, 3);
    }
    const razorpay = view.candidates[0];
    expect(razorpay.selected).toBe(true);
    expect(razorpay.factors.find((factor) => factor.key === 'cost')?.score).toBeCloseTo(0.7849, 4);
    expect(razorpay.factors.find((factor) => factor.key === 'priority')?.score).toBe(1);
    expect(view.chartStacked).toBe(true);
    expect(view.chartSeries).toHaveLength(4);
    expect(view.fallbackChain).toEqual(['Razorpay', 'Acquirer three', 'Acquirer two']);
  });

  it('explains where the strategy came from and the fallback order', () => {
    const view = service.explain(WEIGHTED, { amount: 2500000, currency: 'INR', method: 'card' });
    expect(view.sourceLabel).toBe('Chosen in the request');
    expect(view.steps[0].description).toContain('High-value cards by success rate');
    expect(view.steps[1].title).toBe('3 of 3 gateways eligible');
    expect(view.steps[3].title).toBe('Razorpay is tried first');
    expect(view.steps[3].description).toContain('Acquirer three, then Acquirer two');
  });

  it('marks the decisive factor of a single-factor strategy and lists rejections', () => {
    const decision: RoutingDecision = {
      ...WEIGHTED,
      strategy: 'LOWEST_COST',
      source: 'RULE',
      ruleName: 'UPI at the lowest cost',
      weights: null,
      selected: 'acquirer_three',
      candidates: [
        { ...WEIGHTED.candidates[1], rank: 1, score: 1 },
        { ...WEIGHTED.candidates[0], rank: 2, score: 0 },
      ],
      rejected: [
        {
          gatewayCode: 'acquirer_two',
          reason: 'METHOD_NOT_SUPPORTED',
          detail: 'Does not support upi',
        },
      ],
    };
    const view = service.explain(decision, { amount: 50000, currency: 'INR', method: 'upi' });
    expect(view.chartStacked).toBe(false);
    expect(view.sourceLabel).toBe('Rule: UPI at the lowest cost');
    const decisive = view.candidates[0].factors.filter((factor) => factor.decisive);
    expect(decisive.map((factor) => factor.key)).toEqual(['cost']);
    expect(view.candidates[0].factors.find((factor) => factor.key === 'cost')?.score).toBe(1);
    expect(view.rejected[0].label).toBe('Payment method not supported');
    expect(view.steps[1].title).toBe('2 of 3 gateways eligible');
  });

  it('explains a decision without candidates', () => {
    const view = service.explain(
      { ...WEIGHTED, selected: null, candidates: [], rejected: [] },
      { amount: 100, method: 'card' },
    );
    expect(view.steps[3].title).toBe('No gateway can process this payment');
    expect(view.fallbackChain).toEqual([]);
  });

  it('reads sensibly with a single acquirer', () => {
    const single: RoutingDecision = {
      ...WEIGHTED,
      candidates: [WEIGHTED.candidates[0]],
      rejected: [],
    };
    const view = service.explain(single, { amount: 2500000, currency: 'INR', method: 'card' });
    expect(view.steps[1].title).toBe('1 of 1 gateway eligible');
    expect(view.steps[1].description).toContain('The gateway passed the eligibility checks');
    expect(view.steps[3].title).toBe('Razorpay is tried first');
    expect(view.steps[3].description).toBe('There is no fallback gateway for this payment.');
    expect(view.fallbackChain).toEqual(['Razorpay']);
    expect(view.notConfigured).toEqual([]);
    expect(view.noCandidateOutcome).toBe('');
  });

  it('explains an acquirer without credentials', () => {
    const view = service.explain(
      {
        ...WEIGHTED,
        selected: null,
        candidates: [],
        rejected: [{ gatewayCode: 'razorpay', reason: 'GATEWAY_NOT_CONFIGURED' }],
      },
      { amount: 100000, currency: 'INR', method: 'card' },
    );
    expect(view.rejected[0].label).toBe('Credentials not configured');
    expect(view.notConfigured).toEqual(['Razorpay']);
    expect(view.steps[1].title).toBe('0 of 1 gateway eligible');
    expect(view.noCandidateOutcome).toContain('GATEWAY_NOT_CONFIGURED');
    expect(view.steps[3].description).toContain('GATEWAY_NOT_CONFIGURED');

    const mixed = service.explain(
      {
        ...WEIGHTED,
        selected: null,
        candidates: [],
        rejected: [
          { gatewayCode: 'razorpay', reason: 'GATEWAY_NOT_CONFIGURED' },
          { gatewayCode: 'acquirer_two', reason: 'CIRCUIT_OPEN' },
        ],
      },
      { amount: 100000, currency: 'INR', method: 'card' },
    );
    expect(mixed.noCandidateOutcome).toContain('NO_GATEWAY_AVAILABLE');
  });
});
