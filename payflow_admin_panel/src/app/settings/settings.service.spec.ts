import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { ApiKeysService } from '../api-keys/api-keys.service';
import { MerchantSettings, PASSWORD_PATTERN } from '../shared/models';
import { UserManagementService } from '../user-management/user-management.service';
import { SettingsService } from './settings.service';

const SETTINGS: MerchantSettings = {
  id: 'mset_1',
  merchantId: 'mer_1',
  defaultCurrency: 'INR',
  captureMode: 'auto',
  routing: {
    defaultStrategy: 'SUCCESS_RATE',
    weights: { successRate: 50, cost: 30, latency: 10, priority: 10 },
    enabledGateways: [],
    fallbackEnabled: true,
    maxAttempts: 3,
  },
  pricing: { platformFeeBps: 25, platformFeeFixed: 0 },
  limits: { minAmount: 100, maxAmount: 50000000 },
  updatedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('FE-2 form services', () => {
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

  it('ApiKeysService derives the display status and the expiry', () => {
    const service = TestBed.inject(ApiKeysService);
    const base = {
      id: 'key_1',
      merchantId: 'mer_1',
      name: 'Server',
      prefix: 'pf_sk_DemoKe',
      last4: '0001',
      status: 'ACTIVE' as const,
      expiresAt: null,
      lastUsedAt: null,
      createdBy: null,
      revokedBy: null,
      revokedAt: null,
      rotatedFromId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(service.displayStatus(base)).toBe('ACTIVE');
    expect(service.displayStatus({ ...base, expiresAt: '2020-01-01T00:00:00.000Z' })).toBe('EXPIRED');
    expect(service.displayStatus({ ...base, status: 'REVOKED' })).toBe('REVOKED');
    expect(service.maskedKey(base)).toBe('pf_sk_DemoKe...0001');
    expect(service.buildCreateRequest(' Server ', null)).toEqual({ name: 'Server' });
    const body = service.buildCreateRequest('Server', '2030-01-31');
    expect(new Date(body.expiresAt ?? '').getTime()).toBe(new Date(2030, 1, 1).getTime());
  });

  it('UserManagementService generates passwords that satisfy the API rule', () => {
    const service = TestBed.inject(UserManagementService);
    for (let index = 0; index < 50; index += 1) {
      expect(service.generatePassword()).toMatch(PASSWORD_PATTERN);
    }
    expect(service.roleOptions(false).map((option) => option.value)).toEqual([
      'owner',
      'developer',
      'analyst',
    ]);
  });
});
