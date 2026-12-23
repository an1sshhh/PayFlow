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
  MerchantMonitoringRules,
  MerchantSettings,
  MerchantVelocityLimitsData,
} from '../../../../../shared/models';
import { ToasterService } from '../../../../../shared/services';
import { VelocityMonitoringComponent } from './velocity-monitoring.component';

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
  settings: { defaultCurrency: 'INR' } as MerchantSettings,
};

const API = environment.apiUrl;
const RULES_URL = `${API}/merchants/mer_1/monitoring-rules`;
const LIMITS_URL = `${API}/merchants/mer_1/velocity-limits`;
const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });
const zero = { threshold: 0, limit: 0 };
const WINDOW = {
  used: 0,
  limit: 0,
  threshold: 0,
  windowStart: '2026-12-18T18:30:00.000Z',
  windowEnd: '2026-12-19T18:30:00.000Z',
};
const RULES: MerchantMonitoringRules = {
  whitelistIps: [],
  blockedEmails: ['a@b.com'],
  blockedPhones: [],
  blockedVpas: [],
  blockedDomains: [],
  allowedCurrencies: [],
};
const LIMITS: MerchantVelocityLimitsData = {
  velocityLimits: {
    active: false,
    currency: 'INR',
    periods: {
      daily: { threshold: 0, limit: 500000 },
      weekly: zero,
      monthly: zero,
      quarterly: zero,
      halfYearly: zero,
      yearly: zero,
    },
    perTransaction: { card: zero, upi: zero, wallet: zero, netbanking: zero },
  },
  usage: {
    daily: { ...WINDOW, used: 31000, limit: 500000 },
    weekly: WINDOW,
    monthly: WINDOW,
    quarterly: WINDOW,
    halfYearly: WINDOW,
    yearly: WINDOW,
  },
  timezone: 'Asia/Kolkata',
  updatedAt: null,
};

describe('VelocityMonitoringComponent', () => {
  let fixture: ComponentFixture<VelocityMonitoringComponent>;
  let http: HttpTestingController;

  const text = (): string => fixture.nativeElement.textContent ?? '';
  const buttons = (label: string) =>
    fixture.debugElement
      .queryAll(By.directive(PfButtonComponent))
      .filter((button) => (button.componentInstance as PfButtonComponent).label() === label);

  function create(readOnly: boolean): void {
    fixture = TestBed.createComponent(VelocityMonitoringComponent);
    fixture.componentRef.setInput('merchant', MERCHANT);
    fixture.componentRef.setInput('readOnly', readOnly);
    fixture.detectChanges();
  }

  function flushLoad(limitsFail = false): void {
    http.expectOne(RULES_URL).flush(ok({ monitoringRules: RULES, updatedAt: null }));
    const limits = http.expectOne(LIMITS_URL);
    if (limitsFail) {
      limits.flush(
        { status: false, message: 'Server error', data: null, error: { code: 'INTERNAL' } },
        { status: 500, statusText: 'Error' },
      );
    } else {
      limits.flush(ok(LIMITS));
    }
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [VelocityMonitoringComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  it('shows the six rule cards, the limits and the usage, and nothing of the removed parts', () => {
    create(false);
    flushLoad();
    for (const title of [
      'Whitelist IP address',
      'Block email address',
      'Block mobile number',
      'Block UPI / VPA',
      'Block domains',
      'Allowed currencies',
    ]) {
      expect(text()).toContain(title);
    }
    expect(text()).toContain('Every currency');
    expect(text()).toContain('Used ₹310.00 of ₹5,000.00');
    expect(text()).toContain('Card');
    for (const removed of [
      'Pay-Out',
      'Card Scheme',
      'Terminal Refund',
      'Bin Range',
      'Card Number',
      'Country',
      'Debit',
      'Credit Card',
      'MCP',
    ]) {
      expect(text()).not.toContain(removed);
    }
    expect(buttons('Add').length).toBe(6);
    expect(fixture.componentInstance.invalid()).toBe(false);
  });

  it('saves the limits in minor units with the footer', async () => {
    create(false);
    flushLoad();
    const toast = vi.spyOn(TestBed.inject(ToasterService), 'success');
    const saved = firstValueFrom(fixture.componentInstance.save());
    const put = http.expectOne((req) => req.method === 'PUT' && req.url === LIMITS_URL);
    expect(put.request.body.velocityLimits.active).toBe(false);
    expect(put.request.body.velocityLimits.periods.daily).toEqual({ threshold: 0, limit: 500000 });
    expect(put.request.body.velocityLimits.currency).toBeUndefined();
    put.flush(ok(LIMITS));
    expect(await saved).toBeNull();
    expect(toast).toHaveBeenCalledWith('Velocity limits saved');
  });

  it('shows a refused save in its banner and on the field', async () => {
    create(false);
    flushLoad();
    const saved = firstValueFrom(fixture.componentInstance.save());
    http
      .expectOne((req) => req.method === 'PUT')
      .flush(
        {
          status: false,
          message: 'Invalid',
          data: null,
          error: {
            code: 'VALIDATION_ERROR',
            type: 'validation',
            message: 'Invalid',
            details: {
              issues: [
                { path: 'velocityLimits.periods.daily.limit', message: 'daily limit is wrong' },
              ],
            },
          },
        },
        { status: 400, statusText: 'Bad Request' },
      );
    expect(await saved).toBeNull();
    fixture.detectChanges();
    expect(text()).toContain('Velocity limits not saved');
    expect(text()).toContain('daily limit is wrong');
  });

  it('is view only without write access', () => {
    create(true);
    flushLoad();
    expect(buttons('Add').length).toBe(0);
    expect(buttons('View').length).toBe(6);
    const component = fixture.componentInstance as unknown as {
      velocityForm: { disabled: boolean };
    };
    expect(component.velocityForm.disabled).toBe(true);
  });

  it('blocks the footer save while the limits are not loaded', async () => {
    create(false);
    flushLoad(true);
    expect(text()).toContain('Velocity limits not loaded');
    expect(fixture.componentInstance.invalid()).toBe(true);
    expect(await firstValueFrom(fixture.componentInstance.save())).toBeNull();
    http.expectNone((req) => req.method === 'PUT');
  });
});
