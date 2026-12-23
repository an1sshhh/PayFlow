import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { RoutingRule } from '../shared/models';
import { RoutingRuleFormValue, RoutingRulesService } from './routing-rules.service';

const RULE: RoutingRule = {
  id: 'rule_1',
  merchantId: 'mer_1',
  name: 'UPI away from acquirer two',
  description: null,
  enabled: true,
  priority: 10,
  conditions: {
    amountMin: 10000,
    amountMax: null,
    methods: ['upi'],
    currencies: ['INR'],
    cardNetworks: [],
  },
  strategy: 'PRIORITY',
  preferredGateways: [],
  forcedGateways: [],
  blockedGateways: ['acquirer_two'],
  matchCount: 3,
  lastMatchedAt: null,
  createdBy: 'usr_1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('RoutingRulesService', () => {
  let service: RoutingRulesService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(RoutingRulesService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function form(overrides: Partial<RoutingRuleFormValue> = {}): RoutingRuleFormValue {
    return { ...service.toForm(RULE), ...overrides };
  }

  it('maps a rule to the form and back to the API input', () => {
    const value = form();
    expect(value.conditions.amountMin).toBe('100.00');
    expect('strategy' in value).toBe(false);
    expect('weights' in value).toBe(false);
    const input = service.buildInput({ ...value, description: '  ' });
    expect(input.conditions).toEqual({
      amountMin: 10000,
      amountMax: null,
      methods: ['upi'],
      currencies: ['INR'],
      cardNetworks: [],
    });
    expect(input.description).toBe('');
    expect(input.blockedGateways).toEqual(['acquirer_two']);
  });

  it('never sends strategy or weights, and drops card networks when card is not a method', () => {
    const input = service.buildInput(
      form({
        forcedGateways: ['acquirer_one', 'acquirer_three'],
        preferredGateways: ['acquirer_three', 'acquirer_two'],
        conditions: { ...form().conditions, cardNetworks: ['visa'] },
      }),
    );
    expect(Object.keys(input)).not.toContain('strategy');
    expect(Object.keys(input)).not.toContain('weights');
    expect(input.forcedGateways).toEqual(['acquirer_one', 'acquirer_three']);
    // A blocked acquirer is dropped from the preferred order.
    expect(input.preferredGateways).toEqual(['acquirer_three']);
    expect(input.conditions?.cardNetworks).toEqual([]);
    expect(service.emptyForm(20)).toEqual({
      name: '',
      description: '',
      enabled: true,
      priority: 20,
      conditions: { amountMin: '', amountMax: '', methods: [], currencies: [], cardNetworks: [] },
      preferredGateways: [],
      forcedGateways: [],
      blockedGateways: [],
    });
  });

  it('creates and updates rules without strategy or weights in the body', () => {
    const body = service.buildInput(form());
    service.create(body).subscribe();
    const created = http.expectOne(`${environment.apiUrl}/routing/rules`);
    expect(created.request.method).toBe('POST');
    expect(created.request.body).not.toHaveProperty('strategy');
    expect(created.request.body).not.toHaveProperty('weights');
    created.flush({ status: true, message: 'OK', data: RULE, error: null });

    service.update('rule_1', body).subscribe();
    const updated = http.expectOne(`${environment.apiUrl}/routing/rules/rule_1`);
    expect(updated.request.method).toBe('PATCH');
    expect(updated.request.body).not.toHaveProperty('strategy');
    expect(updated.request.body).not.toHaveProperty('weights');
    updated.flush({ status: true, message: 'OK', data: RULE, error: null });
  });

  it('mirrors the API rule checks', () => {
    const issues = service.validate(
      form({
        conditions: { ...form().conditions, amountMin: '500', amountMax: '100' },
        forcedGateways: ['acquirer_two'],
        preferredGateways: ['acquirer_two'],
      }),
    );
    expect(Object.keys(issues).sort()).toEqual([
      'blockedGateways',
      'conditions.amountMax',
      'preferredGateways',
    ]);
    expect(service.validate(form())).toEqual({});
  });

  it('describes conditions and gateway constraints in words', () => {
    expect(service.describeConditions(RULE)).toEqual(['From ₹100.00', 'UPI', 'INR']);
    expect(
      service.describeConditions({
        ...RULE,
        conditions: {
          amountMin: null,
          amountMax: null,
          methods: [],
          currencies: [],
          cardNetworks: [],
        },
      }),
    ).toEqual(['Every payment']);
    expect(
      service.describeGateways({ ...RULE, preferredGateways: ['acquirer_three', 'razorpay'] }),
    ).toEqual([
      { label: 'Prefer', value: 'Acquirer three > Razorpay' },
      { label: 'Block', value: 'Acquirer two' },
    ]);
  });

  it('checks that a Rule Name is unique within its scope, case-insensitive', () => {
    const global: RoutingRule = { ...RULE, id: 'rule_2', merchantId: null, name: 'Cards first' };
    const rules = [RULE, global];
    expect(service.nameTaken(' upi AWAY from acquirer two ', 'mer_1', rules)).toBe(true);
    expect(service.nameTaken('UPI away from acquirer two', null, rules)).toBe(false);
    expect(service.nameTaken('UPI away from acquirer two', 'mer_1', rules, 'rule_1')).toBe(false);
    expect(service.nameTaken('cards first', null, rules)).toBe(true);
    expect(service.nameTakenMessage(' Cards first ')).toBe(
      'A rule named "Cards first" already exists. Please use a different Rule Name.',
    );
  });

  it('searches rules by name and acquirer code or name, and maps the status', () => {
    const other: RoutingRule = {
      ...RULE,
      id: 'rule_2',
      name: 'Cards',
      blockedGateways: [],
      enabled: false,
    };
    expect(service.searchRules([RULE, other], '').length).toBe(2);
    expect(service.searchRules([RULE, other], 'away').map((rule) => rule.id)).toEqual(['rule_1']);
    expect(service.searchRules([other], 'acquirer two')).toEqual([]);
    expect(
      service.searchRules([RULE, { ...other, name: 'Plain' }], 'acquirer two').map((r) => r.id),
    ).toEqual(['rule_1']);
    expect(service.searchRules([RULE, other], 'acquirer_two').map((rule) => rule.id)).toEqual([
      'rule_1',
    ]);
    expect(service.status(RULE)).toBe('ACTIVE');
    expect(service.status(other)).toBe('SUSPENDED');
  });

  it('loads every page of rules with the filters (no strategy filter)', async () => {
    const pending = firstValueFrom(service.listAll({ scope: 'global', status: 'SUSPENDED' }));
    const first = http.expectOne(
      (request) =>
        request.url === `${environment.apiUrl}/routing/rules` && request.params.get('page') === '1',
    );
    expect(first.request.params.get('limit')).toBe('100');
    expect(first.request.params.get('scope')).toBe('global');
    expect(first.request.params.has('strategy')).toBe(false);
    expect(first.request.params.get('enabled')).toBe('false');
    expect(first.request.params.get('sort')).toBe('priority');
    first.flush({
      status: true,
      message: 'OK',
      data: [RULE],
      error: null,
      pagination: { currentPage: 1, limit: 100, totalPages: 2, totalItems: 101 },
    });
    http
      .expectOne(
        (request) =>
          request.url === `${environment.apiUrl}/routing/rules` &&
          request.params.get('page') === '2',
      )
      .flush({
        status: true,
        message: 'OK',
        data: [{ ...RULE, id: 'rule_2' }],
        error: null,
        pagination: { currentPage: 2, limit: 100, totalPages: 2, totalItems: 101 },
      });
    expect((await pending).map((rule) => rule.id)).toEqual(['rule_1', 'rule_2']);
  });
});
