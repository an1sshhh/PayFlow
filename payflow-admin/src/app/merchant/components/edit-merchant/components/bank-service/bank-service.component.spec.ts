import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../../../../environments/environment';
import { PfButtonComponent } from '../../../../../shared/components';
import {
  Merchant,
  MerchantPaymentMethods,
  MerchantSettings,
  PaymentMethodOption,
} from '../../../../../shared/models';
import { ToasterService } from '../../../../../shared/services';
import { BankServiceComponent } from './bank-service.component';

const MERCHANT: Merchant = {
  id: 'mer_1',
  name: 'Sample Merchant',
  slug: 'sample-merchant',
  legalName: null,
  website: null,
  businessType: null,
  contactEmail: 'ops@merchant.test',
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  settings: { paymentsEnabled: true } as MerchantSettings,
};
const BANKS: PaymentMethodOption[] = [{ code: 'BANK_A', name: 'Bank A', popular: true }];
const WALLETS: PaymentMethodOption[] = [{ code: 'WALLET_A', name: 'Wallet A' }];
const METHODS: MerchantPaymentMethods = {
  card: { enabled: true },
  upi: { enabled: true },
  netbanking: { enabled: true, banks: 'all' },
  wallet: { enabled: true, wallets: 'all' },
  updatedAt: null,
};

const API = environment.apiUrl;
const METHODS_URL = `${API}/merchants/mer_1/payment-methods`;
const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

describe('BankServiceComponent', () => {
  let fixture: ComponentFixture<BankServiceComponent>;
  let http: HttpTestingController;
  let toastError: ReturnType<typeof vi.spyOn>;

  const text = (): string => fixture.nativeElement.textContent ?? '';

  function flushLoad(fail: boolean): void {
    const methods = http.expectOne((req) => req.method === 'GET' && req.url === METHODS_URL);
    const banks = http.expectOne(`${API}/payment-methods/banks/options`);
    const wallets = http.expectOne(`${API}/payment-methods/wallets/options`);
    if (fail) {
      methods.flush(
        { status: false, message: 'Server error', data: null, error: { code: 'INTERNAL' } },
        { status: 500, statusText: 'Error' },
      );
    } else {
      methods.flush(ok(METHODS));
    }
    // forkJoin unsubscribes the other reads once one fails.
    if (!banks.cancelled) {
      banks.flush(ok(BANKS));
    }
    if (!wallets.cancelled) {
      wallets.flush(ok(WALLETS));
    }
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [BankServiceComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    toastError = vi.spyOn(TestBed.inject(ToasterService), 'error');
    fixture = TestBed.createComponent(BankServiceComponent);
    fixture.componentRef.setInput('merchant', MERCHANT);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  it('shows a load failure once (banner, no toast), blocks the save, and recovers with Retry', async () => {
    flushLoad(true);
    expect(text()).toContain('Payment methods not loaded');
    expect(toastError).not.toHaveBeenCalled();
    expect(fixture.componentInstance.invalid()).toBe(true);
    // Nothing is replaced before the methods were read.
    expect(await firstValueFrom(fixture.componentInstance.save())).toBeNull();
    http.expectNone((req) => req.method === 'PUT');

    const retry = fixture.debugElement
      .queryAll(By.directive(PfButtonComponent))
      .find((button) => (button.componentInstance as PfButtonComponent).label() === 'Retry');
    expect(retry).toBeTruthy();
    (retry!.componentInstance as PfButtonComponent).clicked.emit(new MouseEvent('click'));
    fixture.detectChanges();
    flushLoad(false);

    expect(text()).not.toContain('Payment methods not loaded');
    expect(fixture.componentInstance.invalid()).toBe(false);
  });

  it('saves the methods once they are loaded', async () => {
    flushLoad(false);
    expect(fixture.componentInstance.invalid()).toBe(false);
    const saved = firstValueFrom(fixture.componentInstance.save());
    const put = http.expectOne((req) => req.method === 'PUT' && req.url === METHODS_URL);
    expect(put.request.body).toMatchObject({
      card: { enabled: true },
      netbanking: { enabled: true, banks: 'all' },
    });
    put.flush(ok(METHODS));
    expect(await saved).toBeNull();
  });
});
