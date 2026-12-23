import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormArray, FormGroup } from '@angular/forms';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../../../../../environments/environment';
import { RoutingRule } from '../../../../../../../shared/models';
import { SimpleAccessService } from '../../../../../../../shared/services';
import { EditSmartRoutingRuleComponent } from './edit-smart-routing-rule.component';

const EXISTING: RoutingRule = {
  id: 'rr_1',
  merchantId: 'mer_1',
  name: 'Big UPI',
  description: null,
  enabled: true,
  priority: 4,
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
};

describe('EditSmartRoutingRuleComponent', () => {
  let fixture: ComponentFixture<EditSmartRoutingRuleComponent>;
  let http: HttpTestingController;

  const instance = (): Record<string, unknown> =>
    fixture.componentInstance as unknown as Record<string, unknown>;
  const form = (): FormGroup => instance()['form'] as FormGroup;
  const conditions = (): FormArray => form().get('conditions') as FormArray;
  const call = (name: string): void =>
    (instance()[name] as () => void).call(fixture.componentInstance);
  const signalValue = <T>(name: string): T => (instance()[name] as () => T)();

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EditSmartRoutingRuleComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    vi.spyOn(TestBed.inject(SimpleAccessService), 'can').mockReturnValue(true);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EditSmartRoutingRuleComponent);
    fixture.componentRef.setInput('embedded', true);
    fixture.componentRef.setInput('merchantId', 'mer_1');
    fixture.componentRef.setInput('rules', [EXISTING]);
    fixture.detectChanges();
    http.expectOne(`${environment.apiUrl}/gateways/options`).flush({
      status: true,
      message: 'ok',
      data: [{ code: 'razorpay', name: 'Razorpay', enabled: true }],
      error: null,
    });
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  it('starts a new rule at the next free priority, Active, without conditions', () => {
    expect(form().get('priority')?.value).toBe(5);
    expect(form().get('enabled')?.value).toBe(true);
    expect(conditions().length).toBe(0);
  });

  it('needs at least one condition and a gateway', () => {
    form().patchValue({ name: 'Cards' });
    call('save');
    expect(signalValue<string | null>('conditionsError')).toBe(
      'Please add at least one rule condition before saving.',
    );
    expect(form().get('gateway')?.hasError('required')).toBe(true);
    http.expectNone(`${environment.apiUrl}/routing/rules`);
  });

  it('refuses a duplicate name and duplicate conditions', () => {
    form().patchValue({ name: 'big upi', gateway: 'razorpay' });
    call('addCondition');
    conditions().at(0).patchValue({ field: 'amountMin', amount: '1000' });
    call('addCondition');
    conditions()
      .at(1)
      .patchValue({ field: 'methods', values: ['upi'] });
    call('save');
    expect(form().get('name')?.errors?.['duplicate']).toBe(
      'A rule named "Big UPI" already exists. Please use a different rule name.',
    );
    expect(signalValue<string | null>('conditionsError')).toBe(
      'A rule with the same conditions already exists ("Big UPI"). Please change the conditions.',
    );
    http.expectNone(`${environment.apiUrl}/routing/rules`);
  });

  it('creates the rule for the merchant with X-Merchant-Id and the forced gateway', () => {
    const saved: RoutingRule[] = [];
    fixture.componentInstance.saved.subscribe((rule) => saved.push(rule));
    form().patchValue({ name: 'Cards over 50', gateway: 'razorpay' });
    call('addCondition');
    conditions().at(0).patchValue({ field: 'amountMin', amount: '50' });
    call('save');
    const request = http.expectOne(`${environment.apiUrl}/routing/rules`);
    expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('X-Merchant-Id')).toBe('mer_1');
    expect(request.request.body).toEqual(
      expect.objectContaining({
        name: 'Cards over 50',
        priority: 5,
        forcedGateways: ['razorpay'],
        conditions: {
          amountMin: 5000,
          amountMax: null,
          methods: [],
          currencies: [],
          cardNetworks: [],
        },
      }),
    );
    request.flush({
      status: true,
      message: 'Rule created',
      data: { ...EXISTING, id: 'rr_2' },
      error: null,
    });
    expect(saved.map((rule) => rule.id)).toEqual(['rr_2']);
  });
});
