import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { Gateway, Payment, PaymentAttempt, RoutingDecision } from '../shared/models';
import { ApiError } from '../shared/services';
import {
  EMPTY_PAYMENT_FILTERS,
  TestPaymentFormValue,
  TransactionsService,
} from './transactions.service';

// Shapes of `GET /core/payments/:id` for a payment that fell back twice. PayFlow ships one acquirer
// (razorpay); the other two codes are neutral placeholders that prove the panel handles N acquirers.
const FALLBACK_DECISION: RoutingDecision = {
  strategy: 'WEIGHTED',
  source: 'MERCHANT_DEFAULT',
  ruleId: null,
  ruleName: null,
  selected: 'razorpay',
  candidates: [
    {
      gatewayCode: 'razorpay',
      rank: 1,
      score: 0.8651,
      successRate: 0.9167,
      estimatedFee: 2000,
      healthStatus: 'UP',
    },
    {
      gatewayCode: 'acquirer_two',
      rank: 2,
      score: 0.78,
      successRate: 0.9,
      estimatedFee: 3200,
      healthStatus: 'UP',
    },
    {
      gatewayCode: 'acquirer_three',
      rank: 3,
      score: 0.73,
      successRate: 0.9,
      estimatedFee: 1750,
      healthStatus: 'UP',
    },
  ],
  rejected: [],
  decidedAt: '2026-12-11T20:16:17.142Z',
};

function attempt(
  sequence: number,
  gatewayCode: string,
  status: PaymentAttempt['status'],
  retryable = true,
): PaymentAttempt {
  return {
    id: `att_${sequence}`,
    paymentId: 'pay_1',
    merchantId: 'mer_1',
    gatewayCode,
    sequence,
    isFallback: sequence > 1,
    routingRank: sequence,
    routingScore: 0.8,
    status,
    amount: 100000,
    currency: 'INR',
    method: 'card',
    capture: true,
    gatewayRef: status === 'SUCCESS' ? 'ref_1' : null,
    error:
      status === 'SUCCESS'
        ? null
        : {
            code: 'GATEWAY_TIMEOUT',
            message: `${gatewayCode} did not answer within 3000 ms`,
            retryable,
          },
    latencyMs: status === 'SUCCESS' ? 202 : 3000,
    resolution: null,
    resolvedAt: null,
    rawResponse: null,
    startedAt: '2026-12-11T20:16:17.200Z',
    completedAt: '2026-12-11T20:16:20.200Z',
    createdAt: '2026-12-11T20:16:17.200Z',
    updatedAt: '2026-12-11T20:16:20.200Z',
  };
}

const ATTEMPTS = [
  attempt(1, 'razorpay', 'TIMEOUT'),
  attempt(2, 'acquirer_two', 'TIMEOUT'),
  attempt(3, 'acquirer_three', 'SUCCESS'),
];

const GATEWAYS = [
  { code: 'razorpay', name: 'Razorpay', priority: 1 },
  { code: 'acquirer_two', name: 'Acquirer two', priority: 2 },
  { code: 'acquirer_three', name: 'Acquirer three', priority: 3 },
] as unknown as Gateway[];

function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'pay_1',
    merchantId: 'mer_1',
    orderId: 'order-1',
    amount: 100000,
    currency: 'INR',
    amountAuthorized: 100000,
    amountCaptured: 100000,
    amountRefunded: 25000,
    amountRefundPending: 5000,
    status: 'PARTIALLY_REFUNDED',
    method: 'card',
    methodDetails: {
      cardNetwork: 'visa',
      cardLast4: '4242',
      upiVpa: null,
      bankCode: null,
      walletProvider: null,
    },
    captureMode: 'auto',
    customer: { name: null, email: null, phone: null },
    description: null,
    metadata: {},
    gatewayCode: 'acquirer_three',
    gatewayRef: 'ref_1',
    nextAction: null,
    returnUrl: null,
    routing: FALLBACK_DECISION,
    attemptCount: 3,
    fees: { gatewayFee: 1750, platformFee: 250, totalFee: 2000 },
    failure: null,
    idempotencyKey: null,
    source: 'panel',
    createdBy: { type: 'user', id: 'usr_1' },
    authorizedAt: null,
    capturedAt: null,
    failedAt: null,
    cancelledAt: null,
    refundedAt: null,
    version: 1,
    createdAt: '2026-12-11T20:16:17.100Z',
    updatedAt: '2026-12-11T20:16:20.300Z',
    ...overrides,
  };
}

function formValue(overrides: Partial<TestPaymentFormValue> = {}): TestPaymentFormValue {
  return {
    amount: '1000.00',
    currency: 'INR',
    method: 'card',
    cardNetwork: 'visa',
    cardLast4: '4242',
    upiVpa: '',
    bankCode: '',
    walletProvider: '',
    captureMode: 'auto',
    orderId: '',
    customerName: '',
    customerEmail: '',
    description: '',
    strategy: null,
    preferredGateway: null,
    excludeGateways: [],
    returnUrl: '',
    ...overrides,
  };
}

describe('TransactionsService', () => {
  let service: TransactionsService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(TransactionsService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  describe('routingView', () => {
    it('ranks every candidate with priority, cost and the outcome of its attempt', () => {
      const view = service.routingView(FALLBACK_DECISION, {
        amount: 100000,
        currency: 'INR',
        gateways: GATEWAYS,
        attempts: ATTEMPTS,
        finalGateway: 'acquirer_three',
      });
      expect(view).not.toBeNull();
      expect(view!.strategyLabel).toBe('Weighted score');
      expect(view!.sourceLabel).toBe('Merchant default');
      expect(view!.selected).toBe('razorpay');
      expect(view!.completedOn).toBe('acquirer_three');
      expect(
        view!.candidates.map((row) => [
          row.gatewayCode,
          row.rank,
          row.priority,
          row.costBps,
          row.outcome,
          row.selected,
        ]),
      ).toEqual([
        ['razorpay', 1, 1, 200, 'TIMEOUT', true],
        ['acquirer_two', 2, 2, 320, 'TIMEOUT', false],
        ['acquirer_three', 3, 3, 175, 'SUCCESS', false],
      ]);
      const text = view!.explanation.join(' ');
      expect(text).toContain("it is the merchant's default");
      expect(text).toContain('Razorpay ranked first of 3 eligible gateways');
      expect(text).toContain('Razorpay -> Acquirer two -> Acquirer three');
      expect(text).toContain('completed on Acquirer three after a fallback');
    });

    it('explains a request override and the rejected gateways', () => {
      const decision: RoutingDecision = {
        ...FALLBACK_DECISION,
        strategy: 'LOWEST_COST',
        source: 'REQUEST_OVERRIDE',
        selected: 'acquirer_three',
        candidates: [FALLBACK_DECISION.candidates[2], FALLBACK_DECISION.candidates[0]].map(
          (candidate, index) => ({ ...candidate, rank: index + 1 }),
        ),
        rejected: [{ gatewayCode: 'acquirer_two', reason: 'EXCLUDED_BY_REQUEST' }],
      };
      const view = service.routingView(decision, {
        amount: 100000,
        currency: 'INR',
        gateways: GATEWAYS,
        attempts: [],
        finalGateway: 'acquirer_three',
      })!;
      expect(view.completedOn).toBeNull();
      expect(view.candidates.every((row) => row.outcome === 'NOT_TRIED')).toBe(true);
      expect(view.rejected).toEqual([
        {
          gatewayCode: 'acquirer_two',
          gatewayName: 'Acquirer two',
          reasonLabel: 'Excluded by the request',
          detail: null,
        },
      ]);
      const text = view.explanation.join(' ');
      expect(text).toContain('was requested in the payment itself');
      expect(text).toContain('the lowest estimated gateway fee');
      expect(text).toContain('Acquirer two (excluded by the request)');
    });

    it('explains a payment that no gateway could take', () => {
      const decision: RoutingDecision = {
        ...FALLBACK_DECISION,
        source: 'RULE',
        ruleId: 'rule_1',
        ruleName: 'Block all',
        selected: null,
        candidates: [],
        rejected: [
          { gatewayCode: 'razorpay', reason: 'BLOCKED_BY_RULE' },
          { gatewayCode: 'acquirer_two', reason: 'CIRCUIT_OPEN' },
        ],
      };
      const view = service.routingView(decision, {
        amount: 100000,
        currency: 'INR',
        gateways: [],
        attempts: [],
        finalGateway: null,
      })!;
      expect(view.selectedName).toBe('None');
      expect(view.explanation[0]).toContain('matched routing rule "Block all"');
      expect(view.explanation[1]).toContain('all 2 gateways were rejected');
    });

    it('returns null without a decision', () => {
      expect(
        service.routingView(null, {
          amount: 1,
          currency: 'INR',
          gateways: [],
          attempts: [],
          finalGateway: null,
        }),
      ).toBeNull();
    });
  });

  it('describes the attempt chain step by step', () => {
    const steps = service.attemptSteps([...ATTEMPTS].reverse(), payment({ status: 'CAPTURED' }));
    expect(
      steps.map((step) => [
        step.sequence,
        step.status,
        step.latencyMs,
        step.errorCode,
        step.nextStep,
      ]),
    ).toEqual([
      [1, 'TIMEOUT', 3000, 'GATEWAY_TIMEOUT', 'Fell back to Acquirer two'],
      [2, 'TIMEOUT', 3000, 'GATEWAY_TIMEOUT', 'Fell back to Acquirer three'],
      [3, 'SUCCESS', 202, null, 'Payment captured'],
    ]);
    const decline = service.attemptSteps(
      [{ ...attempt(1, 'razorpay', 'FAILED', false) }],
      payment({ status: 'FAILED' }),
    );
    expect(decline[0].nextStep).toBe('Declined: not retried on another gateway');
  });

  it('computes what is refundable and which actions apply', () => {
    const partiallyRefunded = payment();
    expect(service.refundableAmount(partiallyRefunded)).toBe(70000);
    expect(service.canRefund(partiallyRefunded)).toBe(true);
    expect(
      service.canRefund(
        payment({ status: 'REFUNDED', amountRefunded: 100000, amountRefundPending: 0 }),
      ),
    ).toBe(false);
    expect(service.canRefund(payment({ amountRefunded: 95000, amountRefundPending: 5000 }))).toBe(
      false,
    );
    expect(service.canCapture(payment({ status: 'AUTHORIZED' }))).toBe(true);
    expect(service.canVoid(payment({ status: 'PENDING' }))).toBe(true);
    expect(service.canVoid(payment({ status: 'CAPTURED' }))).toBe(false);
    expect(service.canSync(payment({ status: 'PENDING' }))).toBe(true);
    expect(service.canSync(payment({ status: 'PENDING', gatewayCode: null }))).toBe(false);
  });

  describe('buildCreatePaymentRequest', () => {
    it('builds the body with integer minor units and no simulation hint', () => {
      const body = service.buildCreatePaymentRequest(
        formValue({
          orderId: ' fe1 ',
          returnUrl: ' https://shop.example/orders/fe1 ',
        }),
      );
      expect(body).toEqual({
        amount: 100000,
        currency: 'INR',
        method: 'card',
        captureMode: 'auto',
        methodDetails: { cardNetwork: 'visa', cardLast4: '4242' },
        orderId: 'fe1',
        returnUrl: 'https://shop.example/orders/fe1',
      });
      expect(body).not.toHaveProperty('simulate');
    });

    it('sends only the details of the chosen method and the routing overrides', () => {
      const body = service.buildCreatePaymentRequest(
        formValue({
          amount: '1,250.50',
          method: 'upi',
          upiVpa: 'asha@upi',
          strategy: 'LOWEST_COST',
          excludeGateways: ['acquirer_two'],
          customerEmail: 'asha@example.com',
        }),
      );
      expect(body).toEqual({
        amount: 125050,
        currency: 'INR',
        method: 'upi',
        captureMode: 'auto',
        methodDetails: { upiVpa: 'asha@upi' },
        customer: { email: 'asha@example.com' },
        routing: { strategy: 'LOWEST_COST', excludeGateways: ['acquirer_two'] },
      });
    });

    it('rejects amounts that are not valid money', () => {
      expect(service.buildCreatePaymentRequest(formValue({ amount: '10.505' }))).toBeNull();
      expect(service.buildCreatePaymentRequest(formValue({ amount: '0' }))).toBeNull();
      expect(service.buildCreatePaymentRequest(formValue({ amount: 'abc' }))).toBeNull();
    });
  });

  describe('list filters', () => {
    it('turns the filter form into the API query (minor units, csv arrays, exclusive end)', () => {
      const query = service.buildListQuery(
        {
          ...EMPTY_PAYMENT_FILTERS,
          q: ' order-1 ',
          status: ['FAILED'],
          gatewayCode: ['razorpay'],
          amountMin: '500',
          amountMax: '2000.5',
          from: '2026-01-01',
          to: '2026-01-31',
        },
        { page: 2, limit: 50, sort: '-amount' },
      );
      expect(query.q).toBe('order-1');
      expect(query.status).toEqual(['FAILED']);
      expect(query.gatewayCode).toEqual(['razorpay']);
      expect(query.amountMin).toBe(50000);
      expect(query.amountMax).toBe(200050);
      expect(query.page).toBe(2);
      expect(query.sort).toBe('-amount');
      expect(new Date(query.to!).getTime()).toBeGreaterThan(new Date(query.from!).getTime());
      expect(
        service.buildListQuery(EMPTY_PAYMENT_FILTERS, { page: 1, limit: 20, sort: '-createdAt' }),
      ).toEqual({ page: 1, limit: 20, sort: '-createdAt' });
    });

    it('reads filters from the URL and ignores unknown values', () => {
      const state = service.filtersFromParams(
        convertToParamMap({
          status: 'FAILED,BOGUS',
          gatewayCode: 'razorpay,unknown_acquirer',
          page: '3',
          sort: 'password',
          limit: '500',
        }),
      );
      expect(state.filters.status).toEqual(['FAILED']);
      // Only registered acquirer codes survive.
      expect(state.filters.gatewayCode).toEqual(['razorpay']);
      expect(state.page).toBe(3);
      expect(state.limit).toBe(100);
      expect(state.sort).toBe('-createdAt');
    });
  });

  it('maps the timeline with tones that never depend on colour alone', () => {
    const items = service.timelineItems([
      {
        id: 'pev_1',
        paymentId: 'pay_1',
        merchantId: 'mer_1',
        type: 'ATTEMPT_TIMEOUT',
        fromStatus: null,
        toStatus: null,
        gatewayCode: 'razorpay',
        attemptId: 'att_1',
        refundId: null,
        message: 'razorpay timed out',
        data: { latencyMs: 3000, errorCode: 'GATEWAY_TIMEOUT' },
        actor: { type: 'api_key', id: 'key_1' },
        createdAt: '2026-12-11T20:16:20.000Z',
      },
      {
        id: 'pev_2',
        paymentId: 'pay_1',
        merchantId: 'mer_1',
        type: 'PAYMENT_CAPTURED',
        fromStatus: 'CREATED',
        toStatus: 'CAPTURED',
        gatewayCode: 'acquirer_three',
        attemptId: 'att_3',
        refundId: null,
        message: 'Payment captured on acquirer_three',
        data: {},
        actor: { type: 'user', id: 'usr_1' },
        createdAt: '2026-12-11T20:16:20.300Z',
      },
    ]);
    expect(items[0]).toMatchObject({
      title: 'Attempt timeout',
      tone: 'warning',
      icon: 'clock',
      tags: ['3000 ms', 'GATEWAY_TIMEOUT'],
    });
    expect(items[1]).toMatchObject({
      title: 'Payment captured',
      tone: 'success',
      icon: 'check-circle',
      meta: 'Acquirer three | Created -> Captured | by user',
    });
  });

  describe('hosted checkout', () => {
    const NEXT_ACTION = {
      type: 'redirect' as const,
      url: 'http://localhost:4000/checkout/pay_1?token=1765000000.abc',
      expiresAt: '2026-12-12T10:15:00.000Z',
    };
    const NOW = new Date('2026-12-12T10:00:00.000Z').getTime();

    it('offers the checkout link of a PENDING payment until it expires', () => {
      const pending = payment({ status: 'PENDING', nextAction: NEXT_ACTION });
      expect(service.checkoutLink(pending, NOW)).toEqual({
        url: NEXT_ACTION.url,
        expiresAt: NEXT_ACTION.expiresAt,
        expired: false,
      });
      expect(service.checkoutLink(pending, NOW + 16 * 60 * 1000)?.expired).toBe(true);
      expect(service.outcomeSummary(pending)).toContain('open the hosted checkout page');
    });

    it('never offers a link for other statuses or non-http URLs', () => {
      expect(
        service.checkoutLink(payment({ status: 'CAPTURED', nextAction: NEXT_ACTION })),
      ).toBeNull();
      expect(service.checkoutLink(payment({ status: 'PENDING', nextAction: null }))).toBeNull();
      expect(
        service.checkoutLink(
          payment({
            status: 'PENDING',
            nextAction: { ...NEXT_ACTION, url: 'javascript:alert(1)' },
          }),
        ),
      ).toBeNull();
      expect(
        service.checkoutLink(
          payment({ status: 'PENDING', nextAction: { ...NEXT_ACTION, url: 'not a url' } }),
        ),
      ).toBeNull();
      expect(service.outcomeSummary(payment({ status: 'PENDING', nextAction: null }))).toContain(
        'holds the payment as pending',
      );
    });

    it('creates a payment that answers PENDING with a redirect next action', async () => {
      const result = firstValueFrom(
        service.create({ amount: 100000, currency: 'INR', method: 'card' }, 'idem-1'),
      );
      const request = http.expectOne(`${environment.apiUrl}/payments`);
      expect(request.request.method).toBe('POST');
      expect(request.request.headers.get('Idempotency-Key')).toBe('idem-1');
      expect(request.request.body).not.toHaveProperty('simulate');
      request.flush({
        status: true,
        message: 'Payment created',
        data: payment({ status: 'PENDING', gatewayCode: 'razorpay', nextAction: NEXT_ACTION }),
        error: null,
      });
      const created = (await result).data;
      expect(service.checkoutLink(created, NOW)?.url).toBe(NEXT_ACTION.url);
    });

    it('recognises 503 GATEWAY_NOT_CONFIGURED and lists what the API reported', async () => {
      const result = firstValueFrom(
        service.create({ amount: 100000, method: 'card' }, 'idem-2'),
      ).catch((error: unknown) => error);
      http.expectOne(`${environment.apiUrl}/payments`).flush(
        {
          status: false,
          message: 'No acquirer is configured',
          data: null,
          error: {
            code: 'GATEWAY_NOT_CONFIGURED',
            type: 'SERVICE_UNAVAILABLE',
            details: { gateways: { razorpay: 'not configured' } },
          },
        },
        { status: 503, statusText: 'Service Unavailable' },
      );
      const error = await result;
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.status).toBe(503);
      expect(service.isNotConfiguredError(apiError)).toBe(true);
      expect(service.notConfiguredGateways(apiError.details)).toEqual(['Razorpay: not configured']);
      expect(service.isNotConfiguredError({ code: 'VALIDATION_ERROR' })).toBe(false);
      expect(service.notConfiguredGateways(null)).toEqual([]);
    });

    it('knows which gateways can take a payment and labels the pickers', () => {
      const gateways = [
        { code: 'razorpay', name: 'Razorpay', enabled: false },
        { code: 'acquirer_two', name: 'Acquirer two', enabled: true },
      ];
      expect(service.usableGateways(gateways).map((gateway) => gateway.code)).toEqual([
        'acquirer_two',
      ]);
      expect(service.gatewayPickerOptions(gateways)).toEqual([
        { value: 'razorpay', label: 'Razorpay (disabled)' },
        { value: 'acquirer_two', label: 'Acquirer two' },
      ]);
    });

    it('reads gateway names from gateways/options, never from gateways', async () => {
      const result = firstValueFrom(service.gateways());
      const request = http.expectOne(`${environment.apiUrl}/gateways/options`);
      request.flush({
        status: true,
        message: 'ok',
        data: [{ code: 'razorpay', name: 'Razorpay', enabled: true }],
        error: null,
      });
      expect(await result).toEqual([{ code: 'razorpay', name: 'Razorpay', enabled: true }]);
    });
  });

  it('sends refunds with the idempotency key and without a toast (the drawer shows errors)', async () => {
    const result = firstValueFrom(service.refund('pay_1', { amount: 100 }, 'key-123'));
    const request = http.expectOne(`${environment.apiUrl}/payments/pay_1/refunds`);
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Idempotency-Key')).toBe('key-123');
    expect(request.request.body).toEqual({ amount: 100 });
    request.flush({
      status: true,
      message: 'Refund processed',
      data: { id: 'ref_1' },
      error: null,
    });
    expect((await result).message).toBe('Refund processed');
  });

  it('loads the ledger postings of one payment', async () => {
    const result = firstValueFrom(service.ledgerTransactions('pay_1'));
    const request = http.expectOne(
      (req) => req.url === `${environment.apiUrl}/ledger/transactions`,
    );
    expect(request.request.params.get('paymentId')).toBe('pay_1');
    request.flush({
      status: true,
      message: 'OK',
      data: [],
      error: null,
      pagination: { currentPage: 1, limit: 50, totalPages: 0, totalItems: 0 },
    });
    expect(await result).toEqual([]);
  });
});
