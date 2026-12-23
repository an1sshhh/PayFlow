import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { RoutingDecision } from '../shared/models';
import { RoutingSimulatorService } from './routing-simulator.service';

/**
 * A manual decision in the shape of `POST /core/routing/simulate` (no rule matched: the merchant's
 * acquirer priority). PayFlow ships one acquirer (razorpay); the other two codes are neutral
 * placeholders that prove the page handles N acquirers.
 */
const DECISION: RoutingDecision = {
  strategy: 'PRIORITY',
  source: 'MERCHANT_PRIORITY',
  ruleId: null,
  ruleName: null,
  selected: 'razorpay',
  candidates: [
    {
      gatewayCode: 'razorpay',
      rank: 1,
      score: 1,
      successRate: 0.8529,
      sampleSize: 24,
      avgLatencyMs: 456,
      estimatedFee: 50000,
      costBps: 200,
      priority: 1,
      healthStatus: 'UP',
      circuitState: 'CLOSED',
      reasons: [
        'PRIORITY: position 1 of 3',
        'Success rate 85.3% (smoothed over 24 resolved attempts in the last 60 min)',
        'Estimated fee ₹500.00 (200 bps)',
        'Average latency 456 ms',
        'Priority 1 (merchant acquirer "Primary", priority 1)',
      ],
    },
    {
      gatewayCode: 'acquirer_two',
      rank: 2,
      score: 0.5,
      successRate: 0.95,
      sampleSize: 1,
      avgLatencyMs: 860,
      estimatedFee: 72800,
      costBps: 291,
      priority: 2,
      healthStatus: 'DEGRADED',
      circuitState: 'CLOSED',
      reasons: ['PRIORITY: position 2 of 3', 'Priority 2 (merchant acquirer "Second", priority 2)'],
    },
    {
      gatewayCode: 'acquirer_three',
      rank: 3,
      score: 0,
      successRate: 0.85,
      sampleSize: 10,
      estimatedFee: 43750,
      priority: 5,
      healthStatus: 'UP',
      circuitState: 'CLOSED',
      reasons: [],
    },
  ],
  rejected: [],
  decidedAt: '2026-12-20T10:22:08.529Z',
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

  it('builds the simulate body in minor units, without a strategy', () => {
    expect(
      service.buildRequest({
        amount: '25,000.50',
        currency: 'INR',
        method: 'card',
        cardNetwork: 'visa',
        preferredGateway: null,
        excludeGateways: [],
      }),
    ).toEqual({ amount: 2500050, currency: 'INR', method: 'card', cardNetwork: 'visa' });

    const request = service.buildRequest({
      amount: '500',
      currency: 'INR',
      method: 'upi',
      cardNetwork: 'visa',
      preferredGateway: 'acquirer_three',
      excludeGateways: ['acquirer_two'],
    });
    expect(request).toEqual({
      amount: 50000,
      currency: 'INR',
      method: 'upi',
      preferredGateway: 'acquirer_three',
      excludeGateways: ['acquirer_two'],
    });
    expect('strategy' in request).toBe(false);
  });

  it("explains a decision taken by the merchant's acquirer priority", () => {
    const view = service.explain(DECISION, { amount: 2500000, currency: 'INR', method: 'card' });
    expect(view.strategyLabel).toBe('Acquirer priority');
    expect(view.sourceLabel).toBe('Merchant acquirer priority');
    expect(view.ruleMatched).toBe(false);
    expect(view.steps[0].title).toBe('No rule matched');
    expect(view.steps[0].description).toBe(
      "No routing rule matched: the merchant's acquirer priority decides the order.",
    );
    expect(view.steps[1].title).toBe('3 of 3 acquirers eligible');
    expect(view.steps[2].description).toContain("follow the merchant's acquirer priority");
    expect(view.steps[2].description).toContain('never change the order');
    expect(view.steps[3].title).toBe('Razorpay is tried first');
    expect(view.steps[3].description).toContain('Acquirer two, then Acquirer three');
    expect(view.fallbackChain).toEqual(['Razorpay', 'Acquirer two', 'Acquirer three']);
  });

  it('keeps the API order and shows the figures as information only', () => {
    const view = service.explain(DECISION, { amount: 2500000, currency: 'INR', method: 'card' });
    // acquirer_two has the best success rate but stays second: the order is the priority.
    expect(view.candidates.map((item) => item.candidate.gatewayCode)).toEqual([
      'razorpay',
      'acquirer_two',
      'acquirer_three',
    ]);
    const [first, second, third] = view.candidates;
    expect(first.selected).toBe(true);
    expect(first.orderReason).toBe('Priority 1 (merchant acquirer "Primary", priority 1)');
    expect(first.successRateText).toBe('85.3% over 24 attempts');
    expect(first.feeText).toContain('(200 bps)');
    expect(first.latencyText).toBe('456 ms');
    expect(second.degraded).toBe(true);
    expect(second.successRateText).toBe('95.0% over 1 attempt');
    // No engine reasons: fall back to the priority figure.
    expect(third.orderReason).toBe('Priority 5');
    expect(third.latencyText).toBe('-');
    expect(third.feeText).not.toContain('bps');
  });

  it("explains a matched rule: its preferred acquirers, then the merchant's priority", () => {
    const decision: RoutingDecision = {
      ...DECISION,
      source: 'RULE',
      ruleId: 'rule_1',
      ruleName: 'UPI on the second acquirer',
      selected: 'acquirer_two',
      candidates: [
        {
          ...DECISION.candidates[1],
          rank: 1,
          score: 1,
          reasons: [
            'PRIORITY: position 1 of 2',
            'Priority 1 (position 1 in rule "UPI on the second acquirer")',
          ],
        },
        { ...DECISION.candidates[0], rank: 2, score: 0 },
      ],
      rejected: [
        {
          gatewayCode: 'acquirer_three',
          reason: 'METHOD_NOT_SUPPORTED',
          detail: 'Does not support upi',
        },
      ],
    };
    const view = service.explain(decision, { amount: 50000, currency: 'INR', method: 'upi' });
    expect(view.ruleMatched).toBe(true);
    expect(view.sourceLabel).toBe('Rule: UPI on the second acquirer');
    expect(view.steps[0].title).toBe('Rule matched: UPI on the second acquirer');
    expect(view.steps[0].description).toContain('"UPI on the second acquirer" matched first');
    expect(view.steps[2].description).toContain("The rule's preferred acquirers come first");
    expect(view.candidates[0].orderReason).toContain('in rule "UPI on the second acquirer"');
    expect(view.rejected[0].label).toBe('Payment method not supported');
    expect(view.steps[1].title).toBe('2 of 3 acquirers eligible');
  });

  it('notes the acquirer preferred in the request and the circuit probes', () => {
    const decision: RoutingDecision = {
      ...DECISION,
      selected: 'acquirer_three',
      candidates: [
        {
          ...DECISION.candidates[2],
          rank: 1,
          reasons: ['PRIORITY: position 3 of 3', 'Preferred by the request: moved to rank 1'],
        },
        { ...DECISION.candidates[0], rank: 2 },
        { ...DECISION.candidates[1], rank: 3, circuitState: 'HALF_OPEN' },
      ],
    };
    const view = service.explain(decision, { amount: 2500000, currency: 'INR', method: 'card' });
    expect(view.candidates[0].preferredByRequest).toBe(true);
    expect(view.candidates[1].preferredByRequest).toBe(false);
    expect(view.candidates[2].probe).toBe(true);
    expect(view.steps[2].description).toContain('The preferred acquirer in the request goes first.');
    expect(view.steps[2].description).toContain('recovering circuit');
  });

  it('labels a decision stored before routing became manual', () => {
    const view = service.explain(
      { ...DECISION, strategy: 'WEIGHTED', source: 'MERCHANT_DEFAULT' },
      { amount: 2500000, currency: 'INR', method: 'card' },
    );
    expect(view.strategyLabel).toBe('Weighted score (retired)');
    expect(view.sourceLabel).toBe('Merchant default (retired)');
    expect(view.steps[0].description).toContain('before routing became manual');
  });

  it('explains a decision without candidates', () => {
    const view = service.explain(
      { ...DECISION, selected: null, candidates: [], rejected: [] },
      { amount: 100, method: 'card' },
    );
    expect(view.steps[3].title).toBe('No acquirer can process this payment');
    expect(view.fallbackChain).toEqual([]);
  });

  it('reads sensibly with a single acquirer', () => {
    const single: RoutingDecision = {
      ...DECISION,
      candidates: [DECISION.candidates[0]],
      rejected: [],
    };
    const view = service.explain(single, { amount: 2500000, currency: 'INR', method: 'card' });
    expect(view.steps[1].title).toBe('1 of 1 acquirer eligible');
    expect(view.steps[1].description).toContain('The acquirer passed the eligibility checks');
    expect(view.steps[3].title).toBe('Razorpay is tried first');
    expect(view.steps[3].description).toBe('There is no fallback acquirer for this payment.');
    expect(view.fallbackChain).toEqual(['Razorpay']);
    expect(view.notConfigured).toEqual([]);
    expect(view.noMerchantAcquirer).toEqual([]);
    expect(view.noCandidateOutcome).toBe('');
  });

  it('explains an acquirer without credentials', () => {
    const view = service.explain(
      {
        ...DECISION,
        selected: null,
        candidates: [],
        rejected: [{ gatewayCode: 'razorpay', reason: 'GATEWAY_NOT_CONFIGURED' }],
      },
      { amount: 100000, currency: 'INR', method: 'card' },
    );
    expect(view.rejected[0].label).toBe('Credentials not configured');
    expect(view.notConfigured).toEqual(['Razorpay']);
    expect(view.steps[1].title).toBe('0 of 1 acquirer eligible');
    expect(view.noCandidateOutcome).toContain('GATEWAY_NOT_CONFIGURED');
    expect(view.steps[3].description).toContain('GATEWAY_NOT_CONFIGURED');

    const mixed = service.explain(
      {
        ...DECISION,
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

  it("explains an acquirer the merchant has no active acquirer entry for", () => {
    const view = service.explain(
      {
        ...DECISION,
        selected: null,
        candidates: [],
        rejected: [
          {
            gatewayCode: 'razorpay',
            reason: 'NO_MERCHANT_ACQUIRER',
            detail: "The merchant's credentials for this acquirer are not verified",
          },
        ],
      },
      { amount: 100000, currency: 'INR', method: 'card' },
    );
    expect(view.rejected[0].label).toBe('No active acquirer for this merchant');
    expect(view.noMerchantAcquirer).toEqual(['Razorpay']);
    expect(view.notConfigured).toEqual([]);
    expect(view.steps[1].description).toBe(
      'Ruled out: Razorpay (no active acquirer for this merchant).',
    );
  });
});
