import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, Validators } from '@angular/forms';

import { environment } from '../../environments/environment';
import { PASSWORD_PATTERN, Merchant, RoutingRule } from '../shared/models';
import { MerchantService, WEBSITE_PATTERN } from './merchant.service';

const MERCHANT: Merchant = {
  id: 'mer_1',
  name: 'Acme Stores',
  slug: 'acme-stores',
  legalName: 'Acme Stores Pvt',
  website: null,
  businessType: 'Retail',
  contactEmail: 'ops@acme.test',
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function rule(overrides: Partial<RoutingRule>): RoutingRule {
  return {
    id: 'rr_1',
    merchantId: 'mer_1',
    name: 'Big UPI',
    description: null,
    enabled: true,
    priority: 1,
    conditions: {
      amountMin: 100000,
      amountMax: null,
      methods: ['upi'],
      currencies: [],
      cardNetworks: [],
    },
    strategy: 'PRIORITY',
    preferredGateways: [],
    forcedGateways: ['razorpay'],
    blockedGateways: [],
    matchCount: 0,
    lastMatchedAt: null,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('MerchantService', () => {
  let service: MerchantService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(MerchantService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('builds the create request: trimmed values, first user, empty optionals left out', () => {
    expect(
      service.buildCreateRequest({
        name: ' Acme ',
        contactEmail: 'ops@acme.test ',
        legalName: '',
        website: 'https://acme.test',
        businessType: ' ',
        contactName: 'Asha Rao',
        contactEmailId: 'asha@acme.test',
        contactPassword: 'Str0ng!Passw0rd',
      }),
    ).toEqual({
      name: 'Acme',
      contactEmail: 'ops@acme.test',
      website: 'https://acme.test',
      firstUser: { name: 'Asha Rao', email: 'asha@acme.test', password: 'Str0ng!Passw0rd' },
    });
  });

  it('reports the first invalid create field tab by tab, with the dialog message', () => {
    const form = new FormGroup({
      name: new FormControl('Acme', [Validators.required]),
      contactEmail: new FormControl('not-an-email', [Validators.required, Validators.email]),
      legalName: new FormControl(''),
      website: new FormControl('acme', [Validators.pattern(WEBSITE_PATTERN)]),
      businessType: new FormControl(''),
      contactName: new FormControl('', [Validators.required]),
      contactEmailId: new FormControl(''),
      contactPassword: new FormControl('weak', [Validators.pattern(PASSWORD_PATTERN)]),
    });
    expect(service.firstCreateFailure(form)).toEqual({
      control: 'contactEmail',
      tab: 'profile',
      message: 'Validation failed for field: Email (invalid format)',
    });
    form.controls.contactEmail.setValue('ops@acme.test');
    expect(service.firstCreateFailure(form)?.message).toBe(
      'Validation failed for field: Website (invalid URL format)',
    );
    form.controls.website.setValue('https://acme.test');
    expect(service.firstCreateFailure(form)).toEqual({
      control: 'contactName',
      tab: 'contact',
      message: 'Validation failed for field: Contact name',
    });
    expect(service.createControlOf('firstUser.email')).toBe('contactEmailId');
  });

  it('sends only the changed profile fields and clears emptied optional texts', () => {
    const value = service.toBasicForm(MERCHANT);
    expect(service.buildProfilePatch(MERCHANT, value)).toEqual({});
    expect(
      service.buildProfilePatch(MERCHANT, {
        ...value,
        name: 'Acme Retail ',
        legalName: '',
        website: 'https://acme.test',
      }),
    ).toEqual({ name: 'Acme Retail', legalName: null, website: 'https://acme.test' });
  });

  it('maps rule conditions both ways and finds problems and duplicates', () => {
    const rows = service.rowsFromConditions(rule({}).conditions);
    expect(rows).toEqual([
      { field: 'amountMin', amount: '1000.00', values: [] },
      { field: 'methods', amount: '', values: ['upi'] },
    ]);
    expect(service.conditionsFromRows(rows)).toEqual(rule({}).conditions);
    expect(service.conditionsProblem([])).toBe(
      'Please add at least one rule condition before saving.',
    );
    expect(
      service.conditionsProblem([
        { field: 'amountMin', amount: '500', values: [] },
        { field: 'amountMax', amount: '100', values: [] },
      ]),
    ).toBe('The minimum amount must not be greater than the maximum amount.');
    expect(
      service.sameConditionsRule(service.conditionsFromRows(rows), [rule({})], null)?.name,
    ).toBe('Big UPI');
    expect(
      service.sameConditionsRule(service.conditionsFromRows(rows), [rule({})], 'rr_1'),
    ).toBeNull();
    expect(service.sameNameRule(' big upi ', [rule({})], null)?.id).toBe('rr_1');
    expect(service.nextFreePriority([rule({ priority: 4 }), rule({ priority: 2 })])).toBe(5);
    expect(service.nextFreePriority([])).toBe(1);
  });

  it('builds a rule body that forces the target gateway', () => {
    expect(
      service.buildRuleInput({
        name: ' Big UPI ',
        enabled: false,
        priority: 3,
        conditions: [{ field: 'currencies', amount: '', values: ['INR'] }],
        gateway: 'razorpay',
      }),
    ).toEqual({
      name: 'Big UPI',
      enabled: false,
      priority: 3,
      conditions: {
        amountMin: null,
        amountMax: null,
        methods: [],
        currencies: ['INR'],
        cardNetworks: [],
      },
      forcedGateways: ['razorpay'],
      preferredGateways: [],
      blockedGateways: [],
    });
  });

  it('scopes routing rules and webhooks to the merchant with X-Merchant-Id', () => {
    service.listRules('mer_9').subscribe();
    const rules = http.expectOne(
      (request) => request.url === `${environment.apiUrl}/routing/rules`,
    );
    expect(rules.request.headers.get('X-Merchant-Id')).toBe('mer_9');
    expect(rules.request.params.get('scope')).toBe('merchant');
    rules.flush({ status: true, message: 'ok', data: [], error: null });

    service.listWebhooks('mer_9').subscribe();
    const hooks = http.expectOne(
      (request) => request.url === `${environment.apiUrl}/webhooks/endpoints`,
    );
    expect(hooks.request.headers.get('X-Merchant-Id')).toBe('mer_9');
    hooks.flush({ status: true, message: 'ok', data: [], error: null });
  });

  it('lists the default priority: active entries with verified credentials, by priority', () => {
    const entry = (gatewayCode: string, priority: number, active = true, verified = true) => ({
      title: gatewayCode,
      gatewayCode,
      gatewayName: gatewayCode,
      priority,
      active,
      allowRefund: true,
      sessionTimeout: 0,
      credentials: {},
      hints: {},
      secretsStored: [],
      verifiedAt: verified ? '2026-12-01T00:00:00.000Z' : null,
      updatedAt: null,
      webhookUrl: null,
    });
    const acquirers = [
      entry('sim_c', 3),
      entry('sim_a', 1),
      entry('sim_off', 2, false),
      entry('sim_unverified', 4, true, false),
      entry('sim_b', 2),
    ];
    expect(
      service.defaultPriorityOrder({ paymentsEnabled: true, acquirers }).map((row) => row.gatewayCode),
    ).toEqual(['sim_a', 'sim_b', 'sim_c']);
    expect(service.defaultPriorityOrder({ paymentsEnabled: false, acquirers })).toEqual([]);

    service.acquirers('mer_9').subscribe();
    const request = http.expectOne(`${environment.apiUrl}/merchants/mer_9/acquirers`);
    expect(request.request.method).toBe('GET');
    expect(request.request.headers.has('X-Merchant-Id')).toBe(false);
    request.flush({ status: true, message: 'ok', data: { paymentsEnabled: true, acquirers: [] }, error: null });
  });

  it('normalizes webhook events: "*" wins', () => {
    expect(service.normalizeEvents(['payment.captured', '*'])).toEqual(['*']);
    expect(service.eventsLabel(['*'])).toBe('All events');
    expect(service.eventsLabel(['payment.captured', 'refund.processed'])).toBe(
      'payment.captured, refund.processed',
    );
  });
});
