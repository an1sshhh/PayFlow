import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import {
  Gateway,
  Payment,
  PaymentAttempt,
  PaidMethod,
  PaymentEvent,
  Refund,
  RoutingDecision,
  WebhookDelivery,
} from '../shared/models';
import { ApiError } from '../shared/services';
import {
  AMOUNT_FORMAT_ERROR,
  EMPTY_ADVANCED_SEARCH,
  ID_AND_EMAIL_WARNING,
  TestPaymentFormValue,
  TransactionFilters,
  TransactionsService,
} from './transactions.service';

// Shapes of `GET /core/payments/:id` for a payment that fell back twice. PayFlow ships one acquirer
// (razorpay); the other two codes are neutral placeholders that prove the panel handles N acquirers.
const FALLBACK_DECISION: RoutingDecision = {
  strategy: 'PRIORITY',
  source: 'MERCHANT_PRIORITY',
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
    paidMethod: null,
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
      expect(view!.strategyLabel).toBe('Acquirer priority');
      expect(view!.sourceLabel).toBe('Merchant acquirer priority');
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
      expect(view!.explanation[0]).toBe(
        "No routing rule matched this payment, so the merchant's acquirer priority decided the order.",
      );
      expect(text).toContain('Razorpay ranked first of 3 eligible acquirers in the routing order');
      expect(text).toContain('Razorpay -> Acquirer two -> Acquirer three');
      expect(text).toContain('completed on Acquirer three after a fallback');
    });

    it('explains a decision stored before routing became manual and the rejected gateways', () => {
      const decision: RoutingDecision = {
        ...FALLBACK_DECISION,
        strategy: 'SUCCESS_RATE',
        source: 'PLATFORM_DEFAULT',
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
      expect(view.strategyLabel).toBe('Highest success rate (retired)');
      expect(view.sourceLabel).toBe('Platform default (retired)');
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
      expect(view.explanation[0]).toBe(
        'This payment was routed before routing became manual: strategy "Highest success rate (retired)", source "Platform default (retired)".',
      );
      expect(view.explanation[1]).toMatch(
        /^Acquirer three ranked first of 2 eligible acquirers \(/,
      );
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
      expect(view.sourceLabel).toBe('Routing rule');
      expect(view.explanation[0]).toBe(
        'Routing rule "Block all" matched this payment: its forced, preferred and blocked acquirers were applied first, then the merchant\'s acquirer priority.',
      );
      expect(view.explanation[1]).toContain('all 2 acquirers were rejected');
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
    expect(decline[0].nextStep).toBe('Declined: not retried on another acquirer');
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
          preferredGateway: 'razorpay',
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
        routing: { preferredGateway: 'razorpay', excludeGateways: ['acquirer_two'] },
      });
      expect(body?.routing).not.toHaveProperty('strategy');
    });

    it('rejects amounts that are not valid money', () => {
      expect(service.buildCreatePaymentRequest(formValue({ amount: '10.505' }))).toBeNull();
      expect(service.buildCreatePaymentRequest(formValue({ amount: '0' }))).toBeNull();
      expect(service.buildCreatePaymentRequest(formValue({ amount: 'abc' }))).toBeNull();
    });
  });

  describe('list filters', () => {
    // 16 Dec 2026, 15:30 IST.
    const NOW = new Date('2026-12-16T10:00:00.000Z');
    const filters = (overrides: Partial<TransactionFilters> = {}): TransactionFilters => ({
      preset: 'custom',
      from: '2026-12-01',
      to: '2026-12-16',
      status: [],
      gatewayCode: [],
      method: [],
      ...overrides,
    });

    it('builds the API query from the applied filters and the advanced search', () => {
      const query = service.buildListQuery(
        filters({ status: ['FAILED', 'CAPTURED'], gatewayCode: ['razorpay'], method: ['upi'] }),
        { transactionId: ' pay_abc123 ', orderId: ' order-9 ', email: '', amount: '1,500.50' },
        { page: 2, limit: 10, sort: '-createdAt' },
        NOW,
      );
      expect(query).toEqual({
        page: 2,
        limit: 10,
        sort: '-createdAt',
        // IST day boundaries; the end is exclusive and capped at now.
        from: '2026-11-30T18:30:00.000Z',
        to: '2026-12-16T10:00:00.000Z',
        status: ['FAILED', 'CAPTURED'],
        gatewayCode: ['razorpay'],
        method: ['upi'],
        q: 'pay_abc123',
        orderId: 'order-9',
        amountMin: 150050,
        amountMax: 150050,
      });
      // Email goes to q when there is no Transaction ID; empty filters are left out.
      expect(
        service.buildListQuery(
          filters(),
          { ...EMPTY_ADVANCED_SEARCH, email: 'asha@example.com' },
          { page: 1, limit: 10, sort: '-createdAt' },
          NOW,
        ),
      ).toEqual({
        page: 1,
        limit: 10,
        sort: '-createdAt',
        from: '2026-11-30T18:30:00.000Z',
        to: '2026-12-16T10:00:00.000Z',
        q: 'asha@example.com',
      });
    });

    it('starts on Today and reads deep-link filters from the URL', () => {
      expect(service.filtersFromParams(convertToParamMap({}), NOW)).toEqual({
        preset: 'today',
        from: '2026-12-16',
        to: '2026-12-16',
        status: [],
        gatewayCode: [],
        method: [],
      });
      expect(
        service.filtersFromParams(
          convertToParamMap({
            status: 'FAILED,BOGUS,FAILED',
            method: 'upi,cash',
            gatewayCode: 'razorpay,Bad Code',
            from: '2026-12-01',
            to: '2026-12-10T00:00:00.000Z',
          }),
          NOW,
        ),
      ).toEqual({
        preset: 'custom',
        from: '2026-12-01',
        to: '2026-12-10',
        status: ['FAILED'],
        gatewayCode: ['razorpay'],
        method: ['upi'],
      });
    });

    it('parses the advanced-search amount like the filter popup', () => {
      expect(service.parseAmountMinor('1,500.50')).toBe(150050);
      expect(service.parseAmountMinor(' ₹ 1500 ')).toBe(150000);
      expect(service.parseAmountMinor('.5')).toBe(50);
      expect(service.parseAmountMinor('12.')).toBe(1200);
      expect(service.parseAmountMinor('12.345')).toBeNull();
      expect(service.parseAmountMinor('-5')).toBeNull();
      expect(service.parseAmountMinor('abc')).toBeNull();
    });

    it('validates the dates first, then the amount', () => {
      const search = { ...EMPTY_ADVANCED_SEARCH, amount: '12.345' };
      expect(service.validateSearch({ from: '', to: '2026-12-16' }, search)).toBe(
        'Please select both a From and a To date.',
      );
      expect(service.validateSearch({ from: '2026-12-16', to: '2026-12-01' }, search)).toBe(
        'From date cannot be after To date.',
      );
      expect(service.validateSearch({ from: '2026-12-01', to: '2026-12-16' }, search)).toBe(
        AMOUNT_FORMAT_ERROR,
      );
      expect(
        service.validateSearch({ from: '2026-12-01', to: '2026-12-16' }, EMPTY_ADVANCED_SEARCH),
      ).toBeNull();
    });

    it('searches one of Transaction ID or Email and lists the applied fields as chips', () => {
      const { search, warning } = service.resolveAdvancedSearch({
        transactionId: ' pay_abc123 ',
        orderId: '',
        email: 'asha@example.com',
        amount: ' 250 ',
      });
      expect(warning).toBe(ID_AND_EMAIL_WARNING);
      expect(search).toEqual({
        transactionId: 'pay_abc123',
        orderId: '',
        email: '',
        amount: '250',
      });
      expect(service.advancedChips(search)).toEqual([
        { key: 'transactionId', label: 'Transaction ID', value: 'pay_abc123' },
        { key: 'amount', label: 'Amount', value: '250' },
      ]);
      expect(
        service.resolveAdvancedSearch({ ...EMPTY_ADVANCED_SEARCH, email: 'a@b.co' }).warning,
      ).toBeNull();
    });
  });

  describe('rows and export', () => {
    it('masks the email and the mobile number', () => {
      expect(service.maskEmail('asha@example.com')).toBe('a***@example.com');
      expect(service.maskEmail('no-at-sign')).toBe('no-at-sign');
      expect(service.maskEmail(null)).toBe('-');
      expect(service.maskMobile('9876543210')).toBe('98******10');
      expect(service.maskMobile('1234')).toBe('1234');
      expect(service.maskMobile(null)).toBe('-');
    });

    it('maps a payment to a table row with "-" for missing values', () => {
      const row = service.toRow(
        payment({
          amount: 12345678,
          customer: { name: 'Asha Rao', email: 'asha@example.com', phone: '9876543210' },
          failure: {
            code: 'CARD_DECLINED',
            message: 'Card declined',
            gatewayCode: 'razorpay',
            retryable: false,
          },
          orderId: null,
          gatewayCode: 'razorpay',
        }),
        'Demo Store',
        [{ code: 'razorpay', name: 'Razorpay', enabled: true }],
      );
      expect(row).toMatchObject({
        id: 'pay_1',
        transactionId: 'pay_1',
        orderId: '-',
        merchantId: 'mer_1',
        merchantName: 'Demo Store',
        email: 'a***@example.com',
        mobile: '98******10',
        customerName: 'Asha Rao',
        amount: '1,23,456.78',
        acquirerName: 'Razorpay',
        acquirerOrderId: 'ref_1',
        paymentType: 'Card',
        orderSource: 'Panel',
        cardBrand: 'Visa',
        currency: 'INR',
        failureReason: 'Card declined',
        failureCode: 'CARD_DECLINED',
      });
      expect(row.startDate).toMatch(/^\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/);
    });

    it('writes the CSV with the table columns (MID and Merchant Name for staff only)', () => {
      const row = service.toRow(payment({ amount: 150050 }), 'Demo Store', []);
      const staff = service.toCsv([row], true).split('\r\n');
      expect(staff[0]).toBe(
        'Status,Transaction ID,Order ID,MID,Merchant Name,Email ID,Mobile Number,Customer Name,Amount,Acquirer Name,Acquirer Order ID,Payment Type,Order Source,Card Brand,Currency,Transaction Start Date,Failure Reason,Failure Code',
      );
      expect(
        staff[1].startsWith('PARTIALLY_REFUNDED,pay_1,order-1,mer_1,Demo Store,,,,1500.50,'),
      ).toBe(true);
      // The CSV keeps its own date format; the table shows 'dd MMM yyyy, HH:mm'.
      expect(staff[1]).toMatch(/\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2}/);
      const merchant = service.toCsv([row], false).split('\r\n');
      expect(merchant[0]).not.toContain('MID');
    });

    it('exports every page of the applied filters, 100 rows per request', async () => {
      const result = firstValueFrom(
        service.exportPayments({ page: 3, limit: 10, sort: '-createdAt', status: ['CAPTURED'] }),
      );
      const first = http.expectOne((req) => req.url === `${environment.apiUrl}/payments`);
      expect(first.request.params.get('page')).toBe('1');
      expect(first.request.params.get('limit')).toBe('100');
      expect(first.request.params.get('status')).toBe('CAPTURED');
      first.flush({
        status: true,
        message: 'OK',
        data: [payment({ id: 'pay_a' })],
        error: null,
        pagination: { currentPage: 1, limit: 100, totalPages: 2, totalItems: 101 },
      });
      const second = http.expectOne((req) => req.url === `${environment.apiUrl}/payments`);
      expect(second.request.params.get('page')).toBe('2');
      second.flush({
        status: true,
        message: 'OK',
        data: [payment({ id: 'pay_b' })],
        error: null,
        pagination: { currentPage: 2, limit: 100, totalPages: 2, totalItems: 101 },
      });
      expect((await result).map((row) => row.id)).toEqual(['pay_a', 'pay_b']);
    });
  });

  describe('transaction view', () => {
    const event = (overrides: Partial<PaymentEvent>): PaymentEvent => ({
      id: 'pev_1',
      paymentId: 'pay_1',
      merchantId: 'mer_1',
      type: 'PAYMENT_CREATED',
      fromStatus: null,
      toStatus: 'CREATED',
      gatewayCode: null,
      attemptId: null,
      refundId: null,
      message: 'Payment created',
      data: {},
      actor: { type: 'api_key', id: 'key_1' },
      createdAt: '2026-12-11T20:16:17.000Z',
      ...overrides,
    });

    it('builds the order journey oldest first and marks failed steps', () => {
      const items = service.journeyItems(
        [
          event({
            id: 'pev_2',
            type: 'ATTEMPT_FAILED',
            toStatus: null,
            gatewayCode: 'razorpay',
            message: 'Card declined by the issuer',
            data: { errorCode: 'CARD_DECLINED' },
            createdAt: '2026-12-11T20:16:19.000Z',
          }),
          event({}),
        ],
        [{ code: 'razorpay', name: 'Razorpay', enabled: true }],
      );
      expect(items.map((item) => item.title)).toEqual(['Payment created', 'Attempt failed']);
      expect(items[0].tags).toBeUndefined();
      expect(items[1]).toMatchObject({
        tags: ['Failed', 'CARD_DECLINED'],
        description: 'Card declined by the issuer',
        meta: 'via Razorpay',
        tone: 'navy',
      });
    });

    it('shows the checkout-method warnings in the warning tone', () => {
      const items = service.journeyItems([
        event({ id: 'pev_2', type: 'CHECKOUT_METHODS_UNRESTRICTED', toStatus: null }),
        event({ id: 'pev_3', type: 'PAID_METHOD_MISMATCH', toStatus: null }),
      ]);
      expect(items.map((item) => [item.title, item.tone, item.icon])).toEqual([
        ['Checkout methods unrestricted', 'warning', 'alert-triangle'],
        ['Paid method mismatch', 'warning', 'alert-triangle'],
      ]);
    });

    it('labels the method actually paid', () => {
      const paid = (overrides: Partial<PaidMethod>): PaidMethod => ({
        method: null,
        acquirerMethod: null,
        bankCode: null,
        walletCode: null,
        cardNetwork: null,
        cardType: null,
        ...overrides,
      });
      expect(service.paidMethodLabel(null)).toBe('-');
      expect(service.paidMethodLabel(paid({}))).toBe('-');
      expect(
        service.paidMethodLabel(
          paid({ method: 'card', acquirerMethod: 'card', cardNetwork: 'VISA', cardType: 'CREDIT' }),
        ),
      ).toBe('Card - VISA CREDIT');
      expect(
        service.paidMethodLabel(
          paid({ method: 'netbanking', acquirerMethod: 'netbanking', bankCode: 'ICICI' }),
        ),
      ).toMatch(/ - ICICI$/);
      expect(service.paidMethodLabel(paid({ acquirerMethod: 'emi' }))).toBe('Emi');
    });

    it('lists the audit trail newest first with who executed each step', () => {
      const rows = service.auditRows([
        event({}),
        event({
          id: 'pev_2',
          type: 'PAYMENT_CAPTURED',
          fromStatus: 'CREATED',
          toStatus: 'CAPTURED',
          message: '',
          actor: { type: 'user', id: 'usr_1' },
          createdAt: '2026-12-11T20:16:20.000Z',
        }),
      ]);
      expect(rows[0]).toEqual({
        id: 'pev_2',
        executedAt: '2026-12-11T20:16:20.000Z',
        message: 'Payment captured',
        prevStatus: 'CREATED',
        status: 'CAPTURED',
        executedBy: 'User usr_1',
      });
      expect(rows[1].executedBy).toBe('API key key_1');
    });

    it('computes the remaining amount after each refund (failed refunds do not count)', () => {
      const refund = (id: string, amount: number, status: Refund['status'], createdAt: string) =>
        ({ id, amount, status, createdAt, currency: 'INR', reason: null }) as Refund;
      const rows = service.refundRows(payment({ amountCaptured: 100000 }), [
        refund('ref_2', 30000, 'FAILED', '2026-12-12T10:00:00.000Z'),
        refund('ref_1', 25000, 'PROCESSED', '2026-12-12T09:00:00.000Z'),
        refund('ref_3', 5000, 'PENDING', '2026-12-12T11:00:00.000Z'),
      ]);
      expect(rows.map((row) => [row.id, row.totalAmount, row.remainingAmount, row.reason])).toEqual(
        [
          ['ref_3', 100000, 70000, '-'],
          ['ref_2', 100000, 75000, '-'],
          ['ref_1', 100000, 75000, '-'],
        ],
      );
    });

    it('shows webhook responses cut to 50 characters and replays the newest finished delivery', () => {
      const delivery = (overrides: Partial<WebhookDelivery>) =>
        ({
          id: 'whd_1',
          status: 'SUCCEEDED',
          lastStatusCode: 200,
          lastError: null,
          createdAt: '2026-12-12T09:00:00.000Z',
          ...overrides,
        }) as WebhookDelivery;
      expect(service.webhookResponse(delivery({}))).toBe('HTTP 200');
      expect(service.webhookResponse(delivery({ lastStatusCode: null, lastError: null }))).toBe(
        '-',
      );
      const long = service.webhookResponse(
        delivery({ lastStatusCode: 500, lastError: 'x'.repeat(80) }),
      );
      expect(long).toBe(`HTTP 500 - ${'x'.repeat(39)}...`);
      expect(
        service.latestReplayableDelivery([
          delivery({ id: 'whd_old' }),
          delivery({ id: 'whd_new', status: 'FAILED', createdAt: '2026-12-12T10:00:00.000Z' }),
          delivery({ id: 'whd_busy', status: 'RETRYING', createdAt: '2026-12-12T11:00:00.000Z' }),
        ])?.id,
      ).toBe('whd_new');
      expect(service.latestReplayableDelivery([delivery({ status: 'PENDING' })])).toBeNull();
    });

    it('loads the webhook deliveries of a payment and replays one', async () => {
      const list = firstValueFrom(service.webhookDeliveries('pay_1'));
      const request = http.expectOne(
        (req) => req.url === `${environment.apiUrl}/webhooks/deliveries`,
      );
      expect(request.request.params.get('paymentId')).toBe('pay_1');
      expect(request.request.params.get('sort')).toBe('-createdAt');
      request.flush({ status: true, message: 'OK', data: [], error: null });
      expect(await list).toEqual([]);

      const replay = firstValueFrom(service.replayDelivery('whd_1'));
      const post = http.expectOne(`${environment.apiUrl}/webhooks/deliveries/whd_1/replay`);
      expect(post.request.method).toBe('POST');
      post.flush({
        status: true,
        message: 'Delivery replayed',
        data: { id: 'whd_2' },
        error: null,
      });
      expect((await replay).message).toBe('Delivery replayed');
    });
  });

  describe('refund result', () => {
    const refund = (overrides: Partial<Refund>): Refund =>
      ({
        id: 'ref_1',
        paymentId: 'pay_1',
        amount: 25000,
        currency: 'INR',
        status: 'PROCESSED',
        failure: null,
        createdAt: '2026-12-12T09:00:00.000Z',
        ...overrides,
      }) as Refund;

    it('maps a created refund by status (partial when below what was refundable)', () => {
      expect(service.refundResultFromRefund(refund({}), 25000)).toMatchObject({
        title: 'Refund successful',
        tone: 'success',
        refundId: 'ref_1',
        transactionId: 'pay_1',
      });
      expect(service.refundResultFromRefund(refund({}), 70000).title).toBe(
        'Partial refund successful',
      );
      expect(service.refundResultFromRefund(refund({ status: 'PENDING' }), 70000)).toMatchObject({
        title: 'Refund processing',
        description: 'Your refund request is being processed. You will be notified once completed.',
        tone: 'info',
      });
      expect(
        service.refundResultFromRefund(
          refund({
            status: 'FAILED',
            failure: { code: 'X', message: 'Declined', retryable: false },
          }),
          70000,
        ),
      ).toMatchObject({ title: 'Refund failed', description: 'Declined', tone: 'warning' });
      expect(service.refundAmountLabel({ amount: 25000, currency: 'INR' })).toBe('INR 250.00');
      expect(service.refundAmountLabel({ amount: null, currency: 'INR' })).toBe('INR 0.00');
    });

    it('maps refused refunds (409 / 422 / 503 / anything else)', () => {
      const context = { paymentId: 'pay_1', amount: 25000, currency: 'INR' };
      expect(
        service.refundResultFromError(
          { status: 409, code: 'REFUND_NOT_ALLOWED', message: 'Payment is not refundable' },
          context,
        ),
      ).toMatchObject({
        title: 'Refund failed',
        description:
          'Payment is not refundable. Only transactions with status CAPTURED or PARTIALLY_REFUNDED can be refunded.',
        refundId: null,
        amount: 25000,
      });
      expect(
        service.refundResultFromError(
          {
            status: 409,
            code: 'REFUND_NOT_ALLOWED',
            message: 'Refunds are disabled for this acquirer',
            details: { gatewayCode: 'razorpay', reason: 'ACQUIRER_REFUND_DISABLED' },
          },
          context,
        ).description,
      ).toBe(
        "Refunds are disabled for this acquirer. Refunds are turned off for this merchant's acquirer (Merchant management > Acquirers > Permissions).",
      );
      expect(
        service.refundResultFromError(
          { status: 422, code: 'REFUND_AMOUNT_EXCEEDS_AVAILABLE', message: 'Too much' },
          context,
        ).description,
      ).toBe('Too much');
      expect(
        service.refundResultFromError(
          { status: 503, code: 'GATEWAY_NOT_CONFIGURED', message: 'No keys' },
          context,
        ),
      ).toMatchObject({
        title: 'Refund service unavailable',
        description:
          'Refund service is currently not available. Please try again later or contact support.',
      });
      expect(
        service.refundResultFromError({ status: 500, code: 'INTERNAL', message: 'Boom' }, context),
      ).toMatchObject({ title: 'Refund status', description: 'Boom' });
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

  it('sends refunds with the idempotency key and without a toast (the result popup shows errors)', async () => {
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

  describe('manual status change and chargebacks', () => {
    const CHARGEBACK = {
      id: 'cbk_1',
      paymentId: 'pay_1',
      merchantId: 'mer_1',
      amount: 7500,
      currency: 'INR',
      status: 'OPEN',
      reason: 'Not received',
      resolutionNote: null,
      createdBy: { type: 'user', id: 'usr_1' },
      resolvedBy: null,
      resolvedAt: null,
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:00:00.000Z',
    };

    it('closes a stuck payment through POST /payments/:id/status without a toast', async () => {
      const result = firstValueFrom(
        service.changeStatus('pay_1', {
          status: 'FAILED',
          note: 'Abandoned',
          notifyMerchant: true,
        }),
      );
      const request = http.expectOne(`${environment.apiUrl}/payments/pay_1/status`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({
        status: 'FAILED',
        note: 'Abandoned',
        notifyMerchant: true,
      });
      request.flush({
        status: true,
        message: 'Payment failed',
        data: payment({ status: 'FAILED' }),
        error: null,
      });
      expect((await result).status).toBe('FAILED');
    });

    it('reads a missing chargeback as null and raises / resolves through the payment', async () => {
      const none = firstValueFrom(service.chargeback('pay_1'));
      const get = http.expectOne(`${environment.apiUrl}/payments/pay_1/chargeback`);
      expect(get.request.method).toBe('GET');
      get.flush({
        status: true,
        message: 'The payment has no chargeback',
        data: null,
        error: null,
      });
      expect(await none).toBeNull();

      const raised = firstValueFrom(service.raiseChargeback('pay_1', { reason: 'Not received' }));
      const post = http.expectOne(`${environment.apiUrl}/payments/pay_1/chargeback`);
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({ reason: 'Not received' });
      post.flush({ status: true, message: 'Chargeback opened', data: CHARGEBACK, error: null });
      expect((await raised).id).toBe('cbk_1');

      const resolved = firstValueFrom(
        service.resolveChargeback('pay_1', { status: 'WON', resolutionNote: 'Proof accepted' }),
      );
      const patch = http.expectOne(`${environment.apiUrl}/payments/pay_1/chargeback`);
      expect(patch.request.method).toBe('PATCH');
      expect(patch.request.body).toEqual({ status: 'WON', resolutionNote: 'Proof accepted' });
      patch.flush({
        status: true,
        message: 'Chargeback resolved',
        data: { ...CHARGEBACK, status: 'WON', resolutionNote: 'Proof accepted' },
        error: null,
      });
      expect((await resolved).status).toBe('WON');
    });

    it('offers manual close only for stuck payments, to Failed or Cancelled', () => {
      expect(service.canChangeStatus(payment({ status: 'PENDING' }))).toBe(true);
      expect(service.canChangeStatus(payment({ status: 'CREATED' }))).toBe(true);
      for (const status of ['AUTHORIZED', 'CAPTURED', 'FAILED', 'CANCELLED', 'REFUNDED'] as const) {
        expect(service.canChangeStatus(payment({ status }))).toBe(false);
      }
      expect(service.statusChangeOptions().map((option) => option.value)).toEqual([
        'FAILED',
        'CANCELLED',
      ]);
    });

    it('allows a chargeback while captured money remains and shows the tab for refunded payments', () => {
      const captured = payment({ status: 'CAPTURED', amountCaptured: 10000, amountRefunded: 0 });
      const partly = payment({
        status: 'PARTIALLY_REFUNDED',
        amountCaptured: 10000,
        amountRefunded: 2500,
      });
      const refunded = payment({
        status: 'REFUNDED',
        amountCaptured: 10000,
        amountRefunded: 10000,
      });
      expect(service.isChargebackEligible(captured)).toBe(true);
      expect(service.chargebackAvailable(partly)).toBe(7500);
      expect(service.isChargebackEligible(partly)).toBe(true);
      expect(service.isChargebackEligible(refunded)).toBe(false);
      expect(service.isChargebackEligible(payment({ status: 'PENDING' }))).toBe(false);
      expect(service.showsChargebackTab(refunded)).toBe(true);
      expect(service.showsChargebackTab(payment({ status: 'FAILED' }))).toBe(false);
      expect(service.chargebackOutcomeOptions().map((option) => option.value)).toEqual([
        'WON',
        'LOST',
      ]);
    });
  });
});
