import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import { RoutingRule } from '../../../shared/models';
import { EditRoutingRuleComponent } from './edit-routing-rule.component';

const RULE: RoutingRule = {
  id: 'rule_1',
  merchantId: 'mer_1',
  name: 'UPI to acquirer one',
  description: null,
  enabled: true,
  priority: 10,
  conditions: {
    amountMin: null,
    amountMax: null,
    methods: ['upi'],
    currencies: [],
    cardNetworks: [],
  },
  strategy: 'PRIORITY',
  preferredGateways: [],
  forcedGateways: ['acquirer_one'],
  blockedGateways: [],
  matchCount: 0,
  lastMatchedAt: null,
  createdBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('EditRoutingRuleComponent', () => {
  let fixture: ComponentFixture<EditRoutingRuleComponent>;
  let http: HttpTestingController;
  const form = (): FormGroup => fixture.componentInstance['form'] as FormGroup;
  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

  function create(rule: RoutingRule | null): void {
    TestBed.configureTestingModule({
      imports: [EditRoutingRuleComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EditRoutingRuleComponent);
    fixture.componentRef.setInput('rule', rule);
    fixture.componentRef.setInput('nextPriority', 30);
    fixture.componentRef.setInput('newRuleMerchantId', 'mer_1');
    fixture.componentRef.setInput('gatewayOptions', [
      { value: 'acquirer_one', label: 'Acquirer one' },
      { value: 'acquirer_two', label: 'Acquirer two' },
    ]);
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  it('has no strategy or weights in the form or the modal', () => {
    create(null);
    expect(Object.keys(form().controls)).not.toContain('strategy');
    expect(Object.keys(form().controls)).not.toContain('weights');
    expect(text()).not.toContain('Strategy');
    expect(text()).toContain('Only use');
    expect(text()).toContain('Never use');
    expect(text()).toContain('Preferred order');
    expect(form().getRawValue().priority).toBe(30);
  });

  it('creates a rule without strategy or weights', () => {
    create(null);
    form().patchValue({ name: 'Cards', blockedGateways: ['acquirer_two'] });
    fixture.componentInstance['submit']();
    const request = http.expectOne(`${environment.apiUrl}/routing/rules`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toMatchObject({
      name: 'Cards',
      priority: 30,
      blockedGateways: ['acquirer_two'],
    });
    expect(request.request.body).not.toHaveProperty('strategy');
    expect(request.request.body).not.toHaveProperty('weights');
    request.flush({ status: true, message: 'OK', data: RULE, error: null });
  });

  it('updates a rule without strategy or weights', () => {
    create(RULE);
    fixture.componentInstance['submit']();
    const request = http.expectOne(`${environment.apiUrl}/routing/rules/rule_1`);
    expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toMatchObject({ forcedGateways: ['acquirer_one'] });
    expect(request.request.body).not.toHaveProperty('strategy');
    expect(request.request.body).not.toHaveProperty('weights');
    request.flush({ status: true, message: 'OK', data: RULE, error: null });
  });
});
