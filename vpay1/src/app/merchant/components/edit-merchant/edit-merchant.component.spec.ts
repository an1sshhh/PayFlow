import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';

import { environment } from '../../../../environments/environment';
import { Merchant, MerchantSettings } from '../../../shared/models';
import { SimpleAccessService, ToasterService } from '../../../shared/services';
import { EditMerchantComponent } from './edit-merchant.component';

const SETTINGS: MerchantSettings = {
  id: 'mset_1',
  merchantId: 'mer_1',
  defaultCurrency: 'INR',
  captureMode: 'auto',
  allowPayin: true,
  routing: {
    fallbackEnabled: true,
    maxAttempts: 3,
  },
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
  name: 'Acme Stores',
  slug: 'acme-stores',
  legalName: null,
  website: null,
  businessType: null,
  contactEmail: 'ops@acme.test',
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  settings: SETTINGS,
};

describe('EditMerchantComponent', () => {
  let fixture: ComponentFixture<EditMerchantComponent>;
  let http: HttpTestingController;

  const instance = (): Record<string, unknown> =>
    fixture.componentInstance as unknown as Record<string, unknown>;
  const signalValue = <T>(name: string): T => (instance()[name] as () => T)();
  const setTab = (tab: string): void => {
    (instance()['activeTab'] as { set(value: string): void }).set(tab);
    fixture.detectChanges();
  };
  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
  /** Answers every open request (the OTHER SETTINGS tab loads its extended settings). */
  const flushPending = (): void => {
    http.match(() => true).forEach((pending) => pending.flush({ status: true, message: 'ok', data: null, error: null }));
    fixture.detectChanges();
  };

  function create(mode: 'edit' | 'view', canEdit = true): void {
    TestBed.configureTestingModule({
      imports: [EditMerchantComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({ id: 'mer_1' }),
              queryParamMap: convertToParamMap({}),
              data: { mode },
            },
          },
        },
      ],
    });
    vi.spyOn(TestBed.inject(SimpleAccessService), 'can').mockReturnValue(canEdit);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EditMerchantComponent);
    fixture.detectChanges();
    http.expectOne(`${environment.apiUrl}/merchants/mer_1`).flush({
      status: true,
      message: 'ok',
      data: MERCHANT,
      error: null,
    });
    fixture.detectChanges();
    // BASIC loads the key (prefix and last four).
    http.expectOne(`${environment.apiUrl}/merchants/mer_1/credentials`).flush({
      status: true,
      message: 'ok',
      data: {
        mid: 'mer_1',
        prefix: 'pf_sk_ab',
        last4: '9f3c',
        createdAt: MERCHANT.createdAt,
        lastUsedAt: null,
      },
      error: null,
    });
    // BASIC also loads its merchant document.
    http
      .match((req) => !req.url.includes('/merchants/'))
      .forEach((pending) => pending.flush({ status: true, message: 'ok', data: null, error: null }));
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the six merchant tabs and the BASIC tab with the shared Save footer', () => {
    create('edit');
    for (const label of [
      'Basic',
      'Acquirers',
      'Velocity and monitoring',
      'Other settings',
      'Smart routing',
      'Webhooks',
    ]) {
      expect(text()).toContain(label);
    }
    // The reference TDR and MCP ACCESS tabs were dropped.
    expect(text()).not.toContain('TDR');
    expect(text()).not.toContain('MCP access');
    // NOTIFICATIONS was removed: PayFlow sends no email.
    expect(text()).not.toContain('Notifications');
    expect(text()).toContain('Basic details');
    expect(text()).toContain('pf_sk_ab…9f3c');
    expect(signalValue<boolean>('showFooter')).toBe(true);
    expect(text()).toContain('Save');
    expect(text()).toContain('Manage users');
  });

  it('hides the footer on the tabs that save from dialogs', () => {
    create('edit');
    setTab('acquirers');
    expect(signalValue<boolean>('showFooter')).toBe(false);
    http
      .match(() => true)
      .forEach((pending) =>
        pending.flush({
          status: true,
          message: 'ok',
          // The ACQUIRERS tab's own list has an object shape; every other request gets a list.
          data: pending.request.url.endsWith('/acquirers') ? { allowPayin: true, acquirers: [] } : [],
          error: null,
        }),
      );
    setTab('other');
    flushPending();
    expect(signalValue<boolean>('showFooter')).toBe(true);
    expect(text()).toContain('Amount limits');
  });

  it('is read-only on view/:id: no footer', () => {
    create('view');
    expect(signalValue<boolean>('readOnly')).toBe(true);
    expect(signalValue<boolean>('showFooter')).toBe(false);
    expect(text()).toContain('View merchant');
  });

  it('saves the active tab and keeps the refreshed merchant', () => {
    create('edit');
    setTab('other');
    flushPending();
    const result = new Subject<Merchant | null>();
    const tab = (instance()['activeSaveable'] as () => { save(): unknown })();
    vi.spyOn(tab, 'save').mockReturnValue(result);
    (instance()['onSave'] as () => void).call(fixture.componentInstance);
    expect(signalValue<boolean>('saving')).toBe(true);
    result.next({ ...MERCHANT, name: 'Acme Retail' });
    result.complete();
    expect(signalValue<boolean>('saving')).toBe(false);
    expect(signalValue<Merchant>('merchant').name).toBe('Acme Retail');
  });

  it('gives up waiting after 30 seconds', () => {
    create('edit');
    setTab('other');
    flushPending();
    vi.useFakeTimers();
    const error = vi.spyOn(TestBed.inject(ToasterService), 'error');
    const tab = (instance()['activeSaveable'] as () => { save(): unknown })();
    vi.spyOn(tab, 'save').mockReturnValue(new Subject<Merchant | null>());
    (instance()['onSave'] as () => void).call(fixture.componentInstance);
    vi.advanceTimersByTime(30_000);
    expect(error).toHaveBeenCalledWith('Save operation timed out. Please try again.');
    expect(signalValue<boolean>('saving')).toBe(false);
  });

  it('Cancel says so and returns to the list after a second', () => {
    create('edit');
    vi.useFakeTimers();
    const info = vi.spyOn(TestBed.inject(ToasterService), 'info');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    (instance()['onCancel'] as () => void).call(fixture.componentInstance);
    expect(info).toHaveBeenCalledWith('Edit cancelled. Returning to merchant list.');
    expect(navigate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(navigate).toHaveBeenCalledWith(['/merchant-route']);
  });
});
