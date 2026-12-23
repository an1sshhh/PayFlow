import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { Merchant } from '../shared/models';
import {
  MerchantUserManagementService,
  joinName,
  merchantSelectOptions,
  splitName,
} from './merchant-user-management.service';

function merchant(id: string, status: Merchant['status']): Merchant {
  return {
    id,
    name: `Shop ${id}`,
    slug: id,
    legalName: null,
    website: null,
    businessType: null,
    contactEmail: `${id}@example.test`,
    status,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('merchant user names', () => {
  it('splits a name on the first space', () => {
    expect(splitName('Asha Rao Iyer')).toEqual({ firstName: 'Asha', lastName: 'Rao Iyer' });
    expect(splitName('  Asha   Rao ')).toEqual({ firstName: 'Asha', lastName: 'Rao' });
    expect(splitName('Ops')).toEqual({ firstName: 'Ops', lastName: '' });
  });

  it('joins first and last name into the API name', () => {
    expect(joinName(' Asha ', ' Rao  Iyer ')).toBe('Asha Rao Iyer');
    expect(joinName('Asha', '')).toBe('Asha');
  });
});

describe('merchantSelectOptions', () => {
  it('disables suspended merchants when creating', () => {
    const options = merchantSelectOptions(
      [merchant('mer_1', 'ACTIVE'), merchant('mer_2', 'SUSPENDED')],
      true,
    );
    expect(options.map((option) => option.disabled)).toEqual([false, true]);
    expect(options[1].label).toBe('Shop mer_2 (suspended)');
  });
});

describe('MerchantUserManagementService', () => {
  let service: MerchantUserManagementService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(MerchantUserManagementService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists merchant users of the chosen merchant', () => {
    service
      .list({ page: 1, limit: 10, status: 'ACTIVE', search: 'asha', merchantId: 'mer_1' })
      .subscribe();
    const request = http.expectOne((req) => /\/users$/.test(req.url));
    expect(request.request.params.get('role')).toBe('merchant');
    expect(request.request.params.get('merchantId')).toBe('mer_1');
    expect(request.request.params.get('status')).toBe('ACTIVE');
    expect(request.request.params.get('q')).toBe('asha');
    request.flush({ status: true, message: 'Users', data: [], error: null });
  });

  it('creates the user with the merchant role', () => {
    service
      .create({
        name: 'Asha Rao',
        email: 'asha@example.test',
        password: 'Str0ng!Passw0rd',
        merchantId: 'mer_1',
      })
      .subscribe();
    const request = http.expectOne((req) => req.method === 'POST' && /\/users$/.test(req.url));
    expect(request.request.body).toEqual({
      name: 'Asha Rao',
      email: 'asha@example.test',
      password: 'Str0ng!Passw0rd',
      merchantId: 'mer_1',
      role: 'merchant',
    });
    request.flush({ status: true, message: 'User created', data: {}, error: null });
  });
});
