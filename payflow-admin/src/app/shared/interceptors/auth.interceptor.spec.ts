import { HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import { AuthSession, User } from '../models/auth.model';
import { ApiService } from '../services/api.service';
import { StorageKeys, StorageService } from '../services/storage.service';
import { ToasterService } from '../services/toaster.service';
import { UserService } from '../services/user.service';
import { AuthInterceptor } from './auth.interceptor';

const admin: User = {
  id: 'usr_admin',
  email: 'admin@example.test',
  name: 'Platform Admin',
  role: 'admin',
  merchantId: null,
  status: 'ACTIVE',
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function session(accessToken: string): AuthSession {
  return {
    user: admin,
    merchant: null,
    tokens: {
      tokenType: 'Bearer',
      accessToken,
      refreshToken: 'refresh-2',
      expiresIn: 3600,
      refreshExpiresIn: 604800,
    },
    permissions: [],
  };
}

describe('AuthInterceptor', () => {
  let api: ApiService;
  let http: HttpTestingController;
  let storage: StorageService;
  let users: UserService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: HTTP_INTERCEPTORS, useClass: AuthInterceptor, multi: true },
      ],
    });
    storage = TestBed.inject(StorageService);
    storage.clear();
    storage.set(StorageKeys.ACCESS_TOKEN, 'access-1');
    storage.set(StorageKeys.REFRESH_TOKEN, 'refresh-1');
    users = TestBed.inject(UserService);
    users.setSession({ user: admin, merchant: null, permissions: [] });
    api = TestBed.inject(ApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    storage.clear();
  });

  it('adds the bearer token and the admin merchant scope', () => {
    users.selectMerchant('mer_demo');
    api.get('payments').subscribe();
    const request = http.expectOne(`${environment.apiUrl}/payments`);
    expect(request.request.headers.get('Authorization')).toBe('Bearer access-1');
    expect(request.request.headers.get('X-Merchant-Id')).toBe('mer_demo');
    request.flush({ status: true, message: 'OK', data: [], error: null });
  });

  it('does not scope requests when the admin looks at all merchants', () => {
    users.selectMerchant(null);
    api.get('payments').subscribe();
    const request = http.expectOne(`${environment.apiUrl}/payments`);
    expect(request.request.headers.has('X-Merchant-Id')).toBe(false);
    request.flush({ status: true, message: 'OK', data: [], error: null });
  });

  it('refreshes once on TOKEN_EXPIRED and retries with the new token', async () => {
    const result = firstValueFrom(api.get<string[]>('payments'));
    http.expectOne(`${environment.apiUrl}/payments`).flush(
      {
        status: false,
        message: 'Token expired',
        data: null,
        error: { code: 'TOKEN_EXPIRED', type: 'UNAUTHORIZED', details: null },
      },
      { status: 401, statusText: 'Unauthorized' },
    );
    const refresh = http.expectOne(`${environment.apiUrl}/auth/refresh`);
    expect(refresh.request.body).toEqual({ refreshToken: 'refresh-1' });
    expect(refresh.request.headers.has('Authorization')).toBe(false);
    refresh.flush({ status: true, message: 'OK', data: session('access-2'), error: null });

    const retry = http.expectOne(`${environment.apiUrl}/payments`);
    expect(retry.request.headers.get('Authorization')).toBe('Bearer access-2');
    retry.flush({ status: true, message: 'OK', data: ['ok'], error: null });

    expect((await result).data).toEqual(['ok']);
    expect(storage.get<string>(StorageKeys.ACCESS_TOKEN)).toBe('access-2');
  });

  describe('403 MERCHANT_SUSPENDED', () => {
    const refuse = (code = 'MERCHANT_SUSPENDED') => {
      const message = 'The merchant account is suspended';
      api.get('payments').subscribe({ error: () => undefined });
      http
        .expectOne(`${environment.apiUrl}/payments`)
        .flush(
          { status: false, message, data: null, error: { code, type: 'FORBIDDEN', details: null } },
          { status: 403, statusText: 'Forbidden' },
        );
      return message;
    };

    it('is about the selected merchant for staff: the message, and the session stays', () => {
      const toast = vi.spyOn(TestBed.inject(ToasterService), 'error');
      const message = refuse();
      expect(toast).toHaveBeenCalledWith(message, expect.anything());
      expect(storage.get<string>(StorageKeys.ACCESS_TOKEN)).toBe('access-1');
    });

    it('signs a merchant user out', () => {
      const user: User = { ...admin, role: 'merchant', merchantId: 'mer_demo' };
      users.setSession({ user, merchant: null, permissions: [] });
      refuse();
      expect(storage.get<string>(StorageKeys.ACCESS_TOKEN)).toBeNull();
    });

    it('USER_DISABLED still signs staff out', () => {
      refuse('USER_DISABLED');
      expect(storage.get<string>(StorageKeys.ACCESS_TOKEN)).toBeNull();
    });
  });
});
