import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../environments/environment';
import { ApiResponse } from '../models/common.model';
import { ApiError, ApiService } from './api.service';

interface Thing {
  id: string;
}

describe('ApiService', () => {
  let api: ApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    api = TestBed.inject(ApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('builds query params: skips empties, joins arrays with commas', () => {
    const params = ApiService.buildParams({
      page: 2,
      status: ['CAPTURED', 'REFUNDED'],
      method: [],
      q: '',
      gatewayCode: null,
      settled: false,
      from: new Date('2026-01-31T00:00:00.000Z'),
    });
    expect(params.toString()).toBe(
      'page=2&status=CAPTURED,REFUNDED&settled=false&from=2026-01-31T00:00:00.000Z',
    );
  });

  it('returns the typed envelope with pagination and tracks loading', async () => {
    const result = firstValueFrom(api.get<Thing[]>('payments', { limit: 20 }));
    expect(api.loading()).toBe(true);
    const request = http.expectOne(`${environment.apiUrl}/payments?limit=20`);
    const body: ApiResponse<Thing[]> = {
      status: true,
      message: 'OK',
      data: [{ id: 'pay_1' }],
      error: null,
      pagination: { currentPage: 1, limit: 20, totalPages: 1, totalItems: 1 },
    };
    request.flush(body);
    const response = await result;
    expect(response.data[0].id).toBe('pay_1');
    expect(response.pagination?.totalItems).toBe(1);
    expect(api.loading()).toBe(false);
  });

  it('sends the idempotency key header', () => {
    api.post('payments', { amount: 100 }, { idempotencyKey: 'key-1' }).subscribe();
    const request = http.expectOne(`${environment.apiUrl}/payments`);
    expect(request.request.headers.get('Idempotency-Key')).toBe('key-1');
    request.flush({ status: true, message: 'Created', data: null, error: null });
  });

  it('fails with an ApiError carrying code, details and request id', async () => {
    const result = firstValueFrom(api.post('payments', {}, { skipErrorToast: true })).catch(
      (error: unknown) => error,
    );
    http.expectOne(`${environment.apiUrl}/payments`).flush(
      {
        status: false,
        message: 'Validation failed',
        data: null,
        error: {
          code: 'VALIDATION_ERROR',
          type: 'BAD_REQUEST',
          details: { issues: [{ path: 'amount', message: 'required' }] },
        },
      },
      { status: 400, statusText: 'Bad Request', headers: { 'X-Request-Id': 'req_abc' } },
    );
    const error = (await result) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.isValidation).toBe(true);
    expect(error.issues).toEqual([{ path: 'amount', message: 'required' }]);
    expect(error.requestId).toBe('req_abc');
  });

  it('fetches raw bytes as a blob and fails with an ApiError', async () => {
    const result = firstValueFrom(api.getBlob('payment-methods/banks/pm_1/logo'));
    expect(api.loading()).toBe(true);
    const request = http.expectOne(`${environment.apiUrl}/payment-methods/banks/pm_1/logo`);
    expect(request.request.responseType).toBe('blob');
    request.flush(new Blob(['png'], { type: 'image/png' }));
    expect((await result).type).toBe('image/png');
    expect(api.loading()).toBe(false);

    const missing = firstValueFrom(api.getBlob('payment-methods/banks/pm_2/logo')).catch(
      (error: unknown) => error,
    );
    http
      .expectOne(`${environment.apiUrl}/payment-methods/banks/pm_2/logo`)
      .flush(new Blob(['{}']), { status: 404, statusText: 'Not Found' });
    const error = await missing;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
  });
});
