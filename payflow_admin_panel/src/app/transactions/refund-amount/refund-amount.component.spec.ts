import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';

import { environment } from '../../../environments/environment';
import { Payment, Refund } from '../../shared/models';
import { RefundAmountComponent } from './refund-amount.component';

const PAYMENT = {
  id: 'pay_1',
  currency: 'INR',
  status: 'PARTIALLY_REFUNDED',
  amount: 100000,
  amountCaptured: 100000,
  amountRefunded: 25000,
  amountRefundPending: 5000,
} as Payment;

describe('RefundAmountComponent', () => {
  let fixture: ComponentFixture<RefundAmountComponent>;
  let http: HttpTestingController;

  const form = (): FormGroup => fixture.componentInstance['form'] as FormGroup;
  const submit = (): void => fixture.componentInstance['submit']();

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [RefundAmountComponent],
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(RefundAmountComponent);
    http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('payment', PAYMENT);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('validates a partial amount against what is still refundable (captured - refunded - pending)', () => {
    form().patchValue({ mode: 'partial', amount: '700.01' });
    expect(form().controls['amount'].errors).toEqual({
      exceeds: 'At most ₹700.00 can be refunded.',
    });
    form().patchValue({ amount: '700' });
    expect(form().controls['amount'].valid).toBe(true);
    form().patchValue({ amount: '0' });
    expect(form().controls['amount'].errors).toEqual({
      exceeds: 'Enter an amount greater than zero.',
    });
    form().patchValue({ amount: '12.345' });
    expect(form().controls['amount'].errors).toEqual({ amount: true });
    // A full refund needs no amount.
    form().patchValue({ mode: 'full', amount: '' });
    expect(form().valid).toBe(true);
  });

  it('does not call the API while the amount is invalid', () => {
    form().patchValue({ mode: 'partial', amount: '9999' });
    submit();
    http.expectNone(`${environment.apiUrl}/payments/pay_1/refunds`);
  });

  it('sends a partial refund in minor units with an idempotency key and emits the refund', () => {
    const emitted: Refund[] = [];
    fixture.componentInstance.refunded.subscribe((refund) => emitted.push(refund));
    form().patchValue({ mode: 'partial', amount: '250.50', reason: ' Damaged ' });
    submit();
    const request = http.expectOne(`${environment.apiUrl}/payments/pay_1/refunds`);
    expect(request.request.body).toEqual({ amount: 25050, reason: 'Damaged' });
    expect(request.request.headers.get('Idempotency-Key')).toBeTruthy();
    request.flush({
      status: true,
      message: 'Refund processed',
      data: { id: 'ref_1', amount: 25050, currency: 'INR', status: 'PROCESSED', failure: null },
      error: null,
    });
    expect(emitted.map((refund) => refund.id)).toEqual(['ref_1']);
    expect(fixture.componentInstance.open()).toBe(false);
  });

  it('omits the amount for a full refund', () => {
    form().patchValue({ mode: 'full' });
    submit();
    const request = http.expectOne(`${environment.apiUrl}/payments/pay_1/refunds`);
    expect(request.request.body).toEqual({});
    request.flush({
      status: true,
      message: 'Refund processed',
      data: { id: 'ref_2', amount: 70000, currency: 'INR', status: 'PROCESSED', failure: null },
      error: null,
    });
  });
});
