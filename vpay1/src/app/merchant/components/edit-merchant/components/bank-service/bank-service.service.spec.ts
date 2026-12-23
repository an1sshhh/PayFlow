import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../../../../environments/environment';
import { MerchantPaymentMethods, PaymentMethodOption } from '../../../../../shared/models';
import { SKIP_ERROR_TOAST } from '../../../../../shared/services/http-context';
import { BankServiceService } from './bank-service.service';

const BANKS: PaymentMethodOption[] = [
  { code: 'BANK_A', name: 'Bank A', popular: true },
  { code: 'BANK_B', name: 'Bank B', popular: false },
];
const WALLETS: PaymentMethodOption[] = [{ code: 'WALLET_A', name: 'Wallet A' }];
const DEFAULTS: MerchantPaymentMethods = {
  card: { enabled: true },
  upi: { enabled: true },
  netbanking: { enabled: true, banks: 'all' },
  wallet: { enabled: true, wallets: 'all' },
  updatedAt: null,
};
const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

describe('BankServiceService', () => {
  let service: BankServiceService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(BankServiceService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('loads the merchant methods and the bank and wallet options together', async () => {
    const page = firstValueFrom(service.load('mer_1'));
    const methods = http.expectOne(`${environment.apiUrl}/merchants/mer_1/payment-methods`);
    const banks = http.expectOne(`${environment.apiUrl}/payment-methods/banks/options`);
    const wallets = http.expectOne(`${environment.apiUrl}/payment-methods/wallets/options`);
    // The tab renders a load failure itself (banner + Retry): the reads are quiet.
    for (const request of [methods, banks, wallets]) {
      expect(request.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    }
    methods.flush(ok(DEFAULTS));
    banks.flush(ok(BANKS));
    wallets.flush(ok(WALLETS));
    expect(await page).toEqual({ methods: DEFAULTS, banks: BANKS, wallets: WALLETS });
  });

  it('lists active masters, then saved codes that are no longer listed, marked inactive', () => {
    expect(service.choices(BANKS, ['BANK_B', 'GONE', 'GONE'])).toEqual([
      { code: 'BANK_A', label: 'Bank A', description: 'Popular' },
      { code: 'BANK_B', label: 'Bank B', description: '' },
      { code: 'GONE', label: 'GONE', description: 'Inactive' },
    ]);
    expect(service.choices(WALLETS, 'all')).toEqual([
      { code: 'WALLET_A', label: 'Wallet A', description: '' },
    ]);
  });

  it("round-trips 'all' and the defaults", () => {
    const form = service.createForm();
    service.fill(form, DEFAULTS, service.choices(BANKS, 'all'), service.choices(WALLETS, 'all'));
    expect(form.controls.banks.controls.codes.getRawValue()).toEqual({
      BANK_A: true,
      BANK_B: true,
    });
    expect(service.toRequest(form)).toEqual({
      card: { enabled: true },
      upi: { enabled: true },
      netbanking: { enabled: true, banks: 'all' },
      wallet: { enabled: true, wallets: 'all' },
    });
  });

  it('sends the ticked codes once All is off, and [] when none is ticked', () => {
    const form = service.createForm();
    const methods: MerchantPaymentMethods = {
      ...DEFAULTS,
      upi: { enabled: false },
      netbanking: { enabled: true, banks: ['BANK_B', 'GONE'] },
      wallet: { enabled: false, wallets: [] },
    };
    const banks = service.choices(BANKS, methods.netbanking.banks);
    service.fill(form, methods, banks, service.choices(WALLETS, methods.wallet.wallets));
    service.syncList(form.controls.banks, false);
    expect(form.controls.banks.controls.codes.enabled).toBe(true);
    expect(service.toRequest(form)).toEqual({
      card: { enabled: true },
      upi: { enabled: false },
      netbanking: { enabled: true, banks: ['BANK_B', 'GONE'] },
      wallet: { enabled: false, wallets: [] },
    });
  });

  it('All ticks and locks every checkbox; turning it off unlocks them as they are', () => {
    const form = service.createForm();
    service.fill(
      form,
      { ...DEFAULTS, netbanking: { enabled: true, banks: ['BANK_A'] } },
      service.choices(BANKS, ['BANK_A']),
      [],
    );
    const list = form.controls.banks;
    list.controls.all.setValue(true);
    service.syncList(list, false);
    expect(list.controls.codes.disabled).toBe(true);
    expect(list.controls.codes.getRawValue()).toEqual({ BANK_A: true, BANK_B: true });
    list.controls.all.setValue(false);
    service.syncList(list, false);
    expect(list.controls.codes.enabled).toBe(true);
    list.controls.codes.controls['BANK_A'].setValue(false);
    expect(service.toRequest(form).netbanking.banks).toEqual(['BANK_B']);
    // Read-only keeps the list locked.
    service.syncList(list, true);
    list.controls.codes.disable();
    service.syncList(list, true);
    expect(list.controls.codes.disabled).toBe(true);
  });

  it('replaces the methods with a PUT', async () => {
    const body = {
      card: { enabled: true },
      upi: { enabled: true },
      netbanking: { enabled: true, banks: ['BANK_A'] },
      wallet: { enabled: true, wallets: 'all' as const },
    };
    const saved = firstValueFrom(service.save('mer_1', body));
    const put = http.expectOne(`${environment.apiUrl}/merchants/mer_1/payment-methods`);
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual(body);
    put.flush(ok({ ...body, updatedAt: '2026-12-18T00:00:00.000Z' }));
    expect((await saved).netbanking.banks).toEqual(['BANK_A']);
  });
});
