import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';

import { environment } from '../../../../environments/environment';
import { Payment } from '../../../shared/models';
import { RefundResult } from '../../transactions.service';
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

const REFUNDS_URL = `${environment.apiUrl}/payments/pay_1/refunds`;

describe('RefundAmountComponent', () => {
  let fixture: ComponentFixture<RefundAmountComponent>;
  let http: HttpTestingController;

  const component = (): RefundAmountComponent => fixture.componentInstance;
  const form = (): FormGroup => component()['form'] as FormGroup;
  const result = (): RefundResult | null => component()['result']();
  const resultOpen = (): boolean => component()['resultOpen']();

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

  it('drops a keystroke that breaks the amount format and strips { } [ ] from the reason', () => {
    const amount = form().controls['amount'];
    amount.setValue('12.3');
    amount.setValue('12.345');
    expect(amount.value).toBe('12.34');
    amount.setValue('12.34a');
    expect(amount.value).toBe('12.34');
    amount.setValue('007');
    expect(amount.value).toBe('12.34');
    form().controls['reason'].setValue('Damaged {item} [box]');
    expect(form().controls['reason'].value).toBe('Damaged item box');
  });

  it('requires an amount above zero up to what is still refundable (captured - refunded - pending)', () => {
    const amount = form().controls['amount'];
    amount.setValue('');
    expect(amount.errors).toEqual({ required: true });
    amount.setValue('0');
    expect(amount.errors).toEqual({ required: true });
    amount.setValue('700.01');
    expect(amount.errors).toEqual({ exceeds: true });
    amount.setValue('700');
    expect(amount.valid).toBe(true);
    form().controls['reason'].setValue('   ');
    expect(form().controls['reason'].hasError('required')).toBe(true);
  });

  it('does not call the API while the form is invalid', () => {
    form().patchValue({ amount: '9999', reason: 'Damaged' });
    component()['submit']();
    http.expectNone(REFUNDS_URL);
  });

  it('sends minor units with an idempotency key and always opens the result popup', () => {
    form().patchValue({ amount: '250.50', reason: ' Damaged ' });
    component()['submit']();
    const request = http.expectOne(REFUNDS_URL);
    expect(request.request.body).toEqual({ amount: 25050, reason: 'Damaged' });
    expect(request.request.headers.get('Idempotency-Key')).toBeTruthy();
    request.flush({
      status: true,
      message: 'Refund processed',
      data: {
        id: 'ref_1',
        paymentId: 'pay_1',
        amount: 25050,
        currency: 'INR',
        status: 'PROCESSED',
        failure: null,
        createdAt: '2026-12-12T09:00:00.000Z',
      },
      error: null,
    });
    expect(resultOpen()).toBe(true);
    expect(result()?.title).toBe('Partial refund successful');
    expect(component().open()).toBe(true);
  });

  it('shows a refused refund in the popup and closes everything on Close', () => {
    let completed = 0;
    component().completed.subscribe(() => (completed += 1));
    form().patchValue({ amount: '100', reason: 'Duplicate' });
    component()['submit']();
    http.expectOne(REFUNDS_URL).flush(
      {
        status: false,
        message: 'Payment is not refundable',
        data: null,
        error: { code: 'REFUND_NOT_ALLOWED', type: 'CONFLICT', details: null },
      },
      { status: 409, statusText: 'Conflict' },
    );
    expect(result()).toMatchObject({ title: 'Refund failed', refundId: null, amount: 10000 });
    component()['onResultClosed']();
    expect(component().open()).toBe(false);
    expect(resultOpen()).toBe(false);
    expect(completed).toBe(1);
  });
});
