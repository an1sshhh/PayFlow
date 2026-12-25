import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { Router, provideRouter } from '@angular/router';

import { environment } from '../../environments/environment';
import { Merchant } from '../shared/models';
import { SimpleAccessService } from '../shared/services';
import { MerchantComponent } from './merchant.component';
import { MerchantStatusFilter } from './merchant.models';

const MERCHANT: Merchant = {
  id: 'mer_0123456789abcdef01234567',
  name: 'Acme Stores',
  slug: 'acme-stores',
  legalName: null,
  website: null,
  businessType: null,
  contactEmail: 'ops@acme.test',
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('MerchantComponent (Merchant List)', () => {
  let fixture: ComponentFixture<MerchantComponent>;
  let http: HttpTestingController;

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const instance = (): Record<string, unknown> =>
    fixture.componentInstance as unknown as Record<string, unknown>;
  const midFilter = (): FormControl<string> => instance()['midFilter'] as FormControl<string>;
  const nameFilter = (): FormControl<string> => instance()['nameFilter'] as FormControl<string>;
  const call = (name: string, ...args: unknown[]): void =>
    (instance()[name] as (...values: unknown[]) => void).apply(fixture.componentInstance, args);
  const isList = (url: string) => (request: { url: string }) => request.url === url;

  function create(canEdit: boolean): void {
    TestBed.configureTestingModule({
      imports: [MerchantComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    vi.spyOn(TestBed.inject(SimpleAccessService), 'can').mockReturnValue(canEdit);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MerchantComponent);
    fixture.detectChanges();
  }

  function flushList(data: Merchant[]): void {
    const request = http.expectOne(isList(`${environment.apiUrl}/merchants`));
    request.flush({
      status: true,
      message: 'ok',
      data,
      error: null,
      pagination: { currentPage: 1, limit: 10, totalPages: 1, totalItems: data.length },
    });
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  it('shows the heading, loads 10 per page and offers Create merchant with Edit access', () => {
    create(true);
    const request = http.expectOne(isList(`${environment.apiUrl}/merchants`));
    expect(request.request.params.get('limit')).toBe('10');
    expect(request.request.params.get('page')).toBe('1');
    request.flush({ status: true, message: 'ok', data: [MERCHANT], error: null });
    fixture.detectChanges();

    expect(text()).toContain('Merchant list');
    expect(text()).toContain('View, search and manage all merchants');
    expect(text()).toContain('Create merchant');
    expect(text()).toContain('Acme Stores');
    expect(text()).toContain('Reset');
    expect(fixture.nativeElement.querySelector('pf-copy-button')).toBeNull();
  });

  it('hides Create merchant without Edit access and opens the read-only view', () => {
    create(false);
    flushList([MERCHANT]);
    expect(text()).not.toContain('Create merchant');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    call('open', MERCHANT);
    expect(navigate).toHaveBeenCalledWith(['/merchant-route', 'view', MERCHANT.id]);
  });

  it('shows "No merchant found" for an empty list', () => {
    create(true);
    flushList([]);
    expect(text()).toContain('No merchant found');
  });

  it('looks a MID up directly and sends any other text as q, with the status chip', () => {
    create(true);
    flushList([MERCHANT]);

    midFilter().setValue(MERCHANT.id, { emitEvent: false });
    call('load');
    http.expectOne(`${environment.apiUrl}/merchants/${MERCHANT.id}`).flush({
      status: true,
      message: 'ok',
      data: MERCHANT,
      error: null,
    });
    fixture.detectChanges();
    expect(text()).toContain('Acme Stores');

    midFilter().setValue('', { emitEvent: false });
    nameFilter().setValue('acme', { emitEvent: false });
    call('setStatus', 'SUSPENDED' satisfies MerchantStatusFilter);
    const request = http.expectOne(isList(`${environment.apiUrl}/merchants`));
    expect(request.request.params.get('q')).toBe('acme');
    expect(request.request.params.get('status')).toBe('SUSPENDED');
    request.flush({ status: true, message: 'ok', data: [], error: null });
  });

  it('shows no row when the MID does not exist', () => {
    create(true);
    flushList([MERCHANT]);
    midFilter().setValue('mer_missing', { emitEvent: false });
    call('load');
    http
      .expectOne(`${environment.apiUrl}/merchants/mer_missing`)
      .flush(
        {
          status: false,
          message: 'Merchant not found',
          data: null,
          error: { code: 'MERCHANT_NOT_FOUND', type: 'NOT_FOUND', details: null },
        },
        { status: 404, statusText: 'Not Found' },
      );
    fixture.detectChanges();
    expect(text()).toContain('No merchant found');
  });
});
