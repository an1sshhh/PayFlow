import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { FormControl } from '@angular/forms';

import { MerchantSettings } from '../shared/models';
import { ApiError } from '../shared/services';
import { SETTINGS_MESSAGES, SettingsService } from './settings.service';
import { amountValidator, percentValidator } from '../shared/utils';

const SETTINGS: MerchantSettings = {
  id: 'mset_1',
  merchantId: 'mer_1',
  defaultCurrency: 'INR',
  captureMode: 'auto',
  paymentsEnabled: true,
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

describe('SettingsService', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
  });

  it('SettingsService sends pricing only when allowed', () => {
    const service = TestBed.inject(SettingsService);
    const form = service.toPaymentForm(SETTINGS);
    expect(form.limits).toEqual({ minAmount: '1.00', maxAmount: '500000.00' });
    expect(form.pricing.platformFeePercent).toBe('0.25');

    const withoutPricing = service.buildSettingsUpdate(form, false);
    expect(withoutPricing.pricing).toBeUndefined();
    expect(withoutPricing.limits).toEqual({ minAmount: 100, maxAmount: 50000000 });
    expect(withoutPricing.routing?.maxAttempts).toBe(3);

    const withPricing = service.buildSettingsUpdate(
      { ...form, pricing: { platformFeePercent: '0.5', platformFeeFixed: '2' } },
      true,
    );
    expect(withPricing.pricing).toEqual({ platformFeeBps: 50, platformFeeFixed: 200 });
  });

  it('SettingsService sends null for cleared optional profile fields', () => {
    const service = TestBed.inject(SettingsService);
    expect(
      service.buildProfileUpdate({
        name: ' Demo Store ',
        contactEmail: 'owner@demo.payflow.local',
        legalName: '',
        website: ' ',
        businessType: 'Retail',
      }),
    ).toEqual({
      name: 'Demo Store',
      contactEmail: 'owner@demo.payflow.local',
      legalName: null,
      website: null,
      businessType: 'Retail',
    });
  });

  it('validates amounts and percentages like the API stores them', () => {
    expect(amountValidator(new FormControl(''))).toBeNull();
    expect(amountValidator(new FormControl('12.50'))).toBeNull();
    expect(amountValidator(new FormControl('12.505'))).not.toBeNull();
    expect(percentValidator(new FormControl('0.25'))).toBeNull();
    expect(percentValidator(new FormControl('100'))).toBeNull();
    expect(percentValidator(new FormControl('100.01'))).not.toBeNull();
  });

  it('sends only the fallback settings in routing (routing is manual)', () => {
    const service = TestBed.inject(SettingsService);
    const form = service.toPaymentForm(SETTINGS);
    expect(form.routing).toEqual({ fallbackEnabled: true, maxAttempts: 3 });

    const body = service.buildSettingsUpdate(
      { ...form, routing: { fallbackEnabled: false, maxAttempts: 1 } },
      false,
    );
    expect(body.routing).toEqual({ fallbackEnabled: false, maxAttempts: 1 });
    expect(Object.keys(body.routing ?? {}).sort()).toEqual(['fallbackEnabled', 'maxAttempts']);
    expect(JSON.stringify(body)).not.toMatch(/defaultStrategy|weights/);
  });

  it('maps pricing issues onto the percentage control', () => {
    const service = TestBed.inject(SettingsService);
    expect(
      service.mapSettingsIssues([{ path: 'pricing.platformFeeBps', message: 'Too high' }]),
    ).toEqual([{ path: 'pricing.platformFeePercent', message: 'Too high' }]);
  });

  it('toasts the API message on a failed save, or the default text offline', () => {
    const service = TestBed.inject(SettingsService);
    const forbidden = new ApiError(
      'Only a platform admin can change the pricing',
      403,
      'FORBIDDEN',
      'forbidden',
      null,
      null,
    );
    expect(service.saveErrorMessage(forbidden)).toBe(
      'Only a platform admin can change the pricing',
    );
    const offline = new ApiError('Network error', 0, 'NETWORK_ERROR', 'network', null, null);
    expect(service.saveErrorMessage(offline)).toBe(SETTINGS_MESSAGES.saveFailed);
  });
});
