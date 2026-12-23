import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../../../environments/environment';
import { Merchant, MerchantContact, MerchantSettings } from '../../../../../shared/models';
import { AddContactComponent } from './add-contact/add-contact.component';
import { OtherSettingsComponent } from './other-settings.component';

const SETTINGS: MerchantSettings = {
  id: 'mset_1',
  merchantId: 'mer_1',
  defaultCurrency: 'INR',
  captureMode: 'auto',
  allowPayin: true,
  routing: { fallbackEnabled: true, maxAttempts: 3 },
  pricing: { platformFeeBps: 25, platformFeeFixed: 0 },
  limits: { minAmount: 100, maxAmount: 50000000 },
  permissions: { allowRefund: true, allowStatusCheck: true },
  contacts: [],
  updatedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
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
  settings: SETTINGS,
};

const API = environment.apiUrl;
const SETTINGS_URL = `${API}/merchants/mer_1/settings`;
const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

/** Protected members the spec drives directly (element access is allowed in specs). */
interface OtherSettingsInternals {
  form: OtherSettingsComponent['form'];
  contactsOpen: { set(value: boolean): void };
}
interface AddContactInternals {
  form: { setValue(value: { name: string; phone: string; email: string }): void };
  add(): void;
  save(): void;
}

describe('OtherSettingsComponent', () => {
  let fixture: ComponentFixture<OtherSettingsComponent>;
  let http: HttpTestingController;

  const text = (): string => fixture.nativeElement.textContent ?? '';
  const internals = (): OtherSettingsInternals => fixture.componentInstance as unknown as OtherSettingsInternals;

  function create(inputs: { readOnly?: boolean; cifOnly?: boolean } = {}): void {
    fixture = TestBed.createComponent(OtherSettingsComponent);
    fixture.componentRef.setInput('merchant', MERCHANT);
    fixture.componentRef.setInput('readOnly', inputs.readOnly ?? false);
    fixture.componentRef.setInput('cifOnly', inputs.cifOnly ?? false);
    fixture.detectChanges();
  }

  function openContacts(): AddContactInternals {
    internals().contactsOpen.set(true);
    fixture.detectChanges();
    const modal = fixture.debugElement.query(By.directive(AddContactComponent));
    return modal.componentInstance as AddContactInternals;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [OtherSettingsComponent],
      providers: [provideRouter([]), provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('shows Payments, Amount limits and Permissions, and no reference sections', () => {
    create();
    for (const label of ['Capture mode', 'Amount limits', 'Allow refund', 'Allow status check API', 'More contacts']) {
      expect(text()).toContain(label);
    }
    for (const gone of ['Pay-Out', 'Hash Configuration', 'OAuth', 'Settlement', 'Status Check Rate Limit']) {
      expect(text()).not.toContain(gone);
    }
    http.expectNone((req) => req.url.includes('merchant/others/byid'));
    http.expectNone((req) => req.url.includes('base/filter'));
  });

  it('saves permissions with capture mode and limits in one PATCH', () => {
    create();
    internals().form.controls.permissions.controls.allowRefund.setValue(false);
    fixture.componentInstance.save().subscribe();

    const req = http.expectOne((r) => r.method === 'PATCH' && r.url === SETTINGS_URL);
    expect(req.request.body).toEqual({
      captureMode: 'auto',
      limits: { minAmount: 100, maxAmount: 50000000 },
      permissions: { allowRefund: false, allowStatusCheck: true },
    });
    req.flush(ok({ ...SETTINGS, permissions: { allowRefund: false, allowStatusCheck: true } }));
  });

  it('reads missing permissions as both on', () => {
    fixture = TestBed.createComponent(OtherSettingsComponent);
    fixture.componentRef.setInput('merchant', {
      ...MERCHANT,
      settings: { ...SETTINGS, permissions: undefined } as unknown as MerchantSettings,
    });
    fixture.detectChanges();
    expect(internals().form.controls.permissions.getRawValue()).toEqual({ allowRefund: true, allowStatusCheck: true });
  });

  it('disables the switches when read only', () => {
    create({ readOnly: true });
    expect(internals().form.controls.permissions.controls.allowRefund.disabled).toBe(true);
    expect(internals().form.controls.permissions.controls.allowStatusCheck.disabled).toBe(true);
  });

  it('reopening More contacts shows the saved list', () => {
    create();
    const saved: MerchantContact[] = [{ name: 'Ops', phone: null, email: 'ops@example.com' }];

    const modal = openContacts();
    modal.form.setValue({ name: 'Ops', phone: '', email: 'ops@example.com' });
    modal.add();
    modal.save();
    const req = http.expectOne((r) => r.method === 'PATCH' && r.url === SETTINGS_URL);
    expect(req.request.body).toEqual({ contacts: saved });
    req.flush(ok({ ...SETTINGS, contacts: saved }));
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(AddContactComponent))).toBeNull();

    openContacts();
    expect(text()).toContain('ops@example.com');
  });

  it('tells the page about saved contacts without wiping unsaved form edits', () => {
    create();
    const emitted: Merchant[] = [];
    fixture.componentInstance.changed.subscribe((merchant) => emitted.push(merchant));
    internals().form.controls.captureMode.setValue('manual');
    const saved: MerchantContact[] = [{ name: 'Ops', phone: null, email: 'ops@example.com' }];

    const modal = openContacts();
    modal.form.setValue({ name: 'Ops', phone: '', email: 'ops@example.com' });
    modal.add();
    modal.save();
    http.expectOne((r) => r.method === 'PATCH' && r.url === SETTINGS_URL).flush(ok({ ...SETTINGS, contacts: saved }));

    expect(emitted).toHaveLength(1);
    expect(emitted[0].settings?.contacts).toEqual(saved);
    expect(emitted[0].settings?.captureMode).toBe('auto');
    // The page feeds the merchant back in; the unsaved capture mode stays.
    fixture.componentRef.setInput('merchant', emitted[0]);
    fixture.detectChanges();
    expect(internals().form.controls.captureMode.value).toBe('manual');
    expect(text()).toContain('1 contact.');
  });

  it('keeps the CIF mode on its own load', () => {
    create({ cifOnly: true });
    const req = http.expectOne((r) => r.url.includes('merchant/others/byid'));
    req.flush(ok({}));
    http.expectNone((r) => r.url.includes('base/filter'));
  });
});
