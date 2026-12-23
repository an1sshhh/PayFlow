import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { BinRange, PaymentMethodMaster } from '../shared/models';
import { ApiError } from '../shared/services/api.service';
import { PaymentMethodConfigService } from './payment-method-config.service';
import { EditSaveRequest } from './payment-method.models';
import { BIN_CSV_HEADER_MESSAGE, PaymentMethodService } from './payment-method.service';

const API = environment.apiUrl;

function master(overrides: Partial<PaymentMethodMaster> = {}): PaymentMethodMaster {
  return {
    id: 'pm_1',
    kind: 'banks',
    code: 'HDFC',
    name: 'Sample Bank',
    active: true,
    cardType: null,
    popular: true,
    hasLogo: false,
    createdBy: null,
    updatedBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

function binRange(overrides: Partial<BinRange> = {}): BinRange {
  return {
    id: 'bin_1',
    country: 'IN',
    bankCode: 'HDFC',
    cardType: 'VISADC',
    binFrom: '424670',
    binTo: '424686',
    active: true,
    createdBy: null,
    updatedBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function envelope<T>(data: T) {
  return { status: true, message: 'OK', data, error: null };
}

function errorBody(code: string, details: object | null = null) {
  return {
    status: false,
    message: `${code} message`,
    data: null,
    error: { code, type: 'X', details },
  };
}

describe('PaymentMethodService', () => {
  let service: PaymentMethodService;
  let config: PaymentMethodConfigService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(PaymentMethodService);
    config = TestBed.inject(PaymentMethodConfigService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function request(overrides: Partial<EditSaveRequest>): EditSaveRequest {
    return {
      config: config.getBanksConfig(),
      value: { code: 'hdfc', name: 'Sample Bank', active: true, popular: false },
      initial: null,
      logo: null,
      removeLogo: false,
      id: null,
      cardType: null,
      ...overrides,
    };
  }

  // ── Masters ──────────────────────────────────────────────────────────

  it('lists a kind with search, status, card type, sort and pagination', async () => {
    const result = firstValueFrom(
      service.list('cards', { search: ' visa ', status: 'false' }, 2, 10, '-code', 'CREDIT'),
    );
    const call = http.expectOne((req) => req.url === `${API}/payment-methods/cards`);
    expect(call.request.method).toBe('GET');
    expect(call.request.params.toString()).toBe(
      'page=2&limit=10&sort=-code&search=visa&active=false&cardType=CREDIT',
    );
    call.flush({
      ...envelope([
        master({
          kind: 'cards',
          code: 'VISA',
          cardType: 'CREDIT',
          popular: false,
          active: false,
          hasLogo: true,
        }),
      ]),
      pagination: { currentPage: 2, limit: 10, totalPages: 2, totalItems: 11 },
    });
    const { rows, pagination } = await result;
    expect(rows[0]).toMatchObject({
      id: 'pm_1',
      code: 'VISA',
      active: false,
      statusLabel: 'Inactive',
      hasLogo: true,
      cardType: 'CREDIT',
    });
    expect(pagination?.totalItems).toBe(11);
  });

  it('falls back to the name sort and drops the card type outside cards', () => {
    expect(service.listQuery({ search: '', status: null }, 1, 10, 'status', null)).toEqual({
      page: 1,
      limit: 10,
      sort: 'name',
    });
    service.list('upi', { search: '', status: null }, 1, 10, 'name', 'DEBIT').subscribe();
    const call = http.expectOne((req) => req.url === `${API}/payment-methods/upi`);
    expect(call.request.params.has('cardType')).toBe(false);
    call.flush({ ...envelope([]), pagination: null });
  });

  it('cuts the search to the API limits (masters 100, BIN ranges 40 characters)', () => {
    const long = `  ${'a'.repeat(150)}  `;
    expect(service.listQuery({ search: long, status: null }, 1, 10, 'name', null).search).toBe(
      'a'.repeat(100),
    );
    expect(
      service.binQuery({ search: long, country: null, status: null }, 1, 10, '-createdAt').search,
    ).toBe('a'.repeat(40));
    expect(
      service.binQuery({ search: ' 411111 ', country: null, status: null }, 1, 10, '-createdAt')
        .search,
    ).toBe('411111');
  });

  it('loads the active options of a kind', async () => {
    const result = firstValueFrom(service.options('banks'));
    http
      .expectOne(`${API}/payment-methods/banks/options`)
      .flush(envelope([{ code: 'HDFC', name: 'Sample Bank', popular: true }]));
    expect(await result).toEqual([{ code: 'HDFC', name: 'Sample Bank', popular: true }]);
  });

  it('activates and deactivates with PATCH { active }', async () => {
    const result = firstValueFrom(service.setActive('wallets', 'pm_9', false));
    const call = http.expectOne(`${API}/payment-methods/wallets/pm_9`);
    expect(call.request.method).toBe('PATCH');
    expect(call.request.body).toEqual({ active: false });
    call.flush(envelope(master({ id: 'pm_9', active: false })));
    expect((await result).active).toBe(false);
  });

  it('fetches a logo as a blob', async () => {
    const result = firstValueFrom(service.logo('banks', 'pm_1'));
    const call = http.expectOne(`${API}/payment-methods/banks/pm_1/logo`);
    expect(call.request.method).toBe('GET');
    expect(call.request.responseType).toBe('blob');
    call.flush(new Blob(['png'], { type: 'image/png' }));
    expect((await result).type).toBe('image/png');
  });

  it('checks the logo type and size before upload', () => {
    const types = ['image/png', 'image/jpeg', 'image/webp'];
    const svg = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    const big = new File([new Uint8Array(300 * 1024)], 'logo.png', { type: 'image/png' });
    const ok = new File([new Uint8Array(10)], 'logo.webp', { type: 'image/webp' });
    expect(service.checkLogo(svg, types, 200 * 1024)).toContain('PNG, JPEG or WebP');
    expect(service.checkLogo(big, types, 200 * 1024)).toContain('200 KB');
    expect(service.checkLogo(ok, types, 200 * 1024)).toBeNull();
  });

  it('creates a master (code upper-cased, popular for banks) then uploads the logo', async () => {
    const logo = new File([new Uint8Array(4)], 'logo.png', { type: 'image/png' });
    const result = firstValueFrom(service.save(request({ logo })));
    const create = http.expectOne(`${API}/payment-methods/banks`);
    expect(create.request.method).toBe('POST');
    expect(create.request.body).toEqual({
      code: 'HDFC',
      name: 'Sample Bank',
      active: true,
      popular: false,
    });
    create.flush(envelope(master({ id: 'pm_new' })));
    const upload = http.expectOne(`${API}/payment-methods/banks/pm_new/logo`);
    expect(upload.request.method).toBe('PUT');
    const body = upload.request.body;
    expect(body instanceof FormData && body.get('logo')).toBeTruthy();
    upload.flush(envelope(master({ id: 'pm_new', hasLogo: true })));
    expect(await result).toEqual({ id: 'pm_new', unchanged: false, logoError: null });
  });

  it('creates a card with the tab card type', () => {
    service
      .save(
        request({
          config: config.getCardsConfig('Credit Card'),
          value: { code: 'visa', name: 'Visa', active: true },
          cardType: 'CREDIT',
        }),
      )
      .subscribe();
    const create = http.expectOne(`${API}/payment-methods/cards`);
    expect(create.request.body).toEqual({
      code: 'VISA',
      name: 'Visa',
      active: true,
      cardType: 'CREDIT',
    });
    create.flush(envelope(master({ kind: 'cards' })));
  });

  it('reports a failed logo upload after the record was saved', async () => {
    const logo = new File([new Uint8Array(4)], 'logo.png', { type: 'image/png' });
    const result = firstValueFrom(service.save(request({ logo })));
    http.expectOne(`${API}/payment-methods/banks`).flush(envelope(master({ id: 'pm_new' })));
    http
      .expectOne(`${API}/payment-methods/banks/pm_new/logo`)
      .flush(errorBody('PAYLOAD_TOO_LARGE'), { status: 413, statusText: 'Too Large' });
    expect(await result).toEqual({
      id: 'pm_new',
      unchanged: false,
      logoError: 'PAYLOAD_TOO_LARGE message',
    });
  });

  it('PATCHes only the changed fields and removes the logo', async () => {
    const initial = { code: 'HDFC', name: 'Sample Bank', active: true, popular: true };
    const result = firstValueFrom(
      service.save(
        request({
          id: 'pm_1',
          initial,
          value: { code: ' hdfc ', name: 'Renamed Bank', active: true, popular: false },
          removeLogo: true,
        }),
      ),
    );
    const patch = http.expectOne(`${API}/payment-methods/banks/pm_1`);
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ name: 'Renamed Bank', popular: false });
    patch.flush(envelope(master()));
    const remove = http.expectOne(`${API}/payment-methods/banks/pm_1/logo`);
    expect(remove.request.method).toBe('DELETE');
    remove.flush(envelope(master({ hasLogo: false })));
    expect((await result).unchanged).toBe(false);
  });

  it('sends nothing when no field and no logo changed', async () => {
    const initial = { code: 'HDFC', name: 'Sample Bank', active: true, popular: true };
    const result = await firstValueFrom(
      service.save(request({ id: 'pm_1', initial, value: { ...initial } })),
    );
    expect(result).toEqual({ id: 'pm_1', unchanged: true, logoError: null });
  });

  it('uploads only the logo when only the logo changed', () => {
    const initial = { code: 'HDFC', name: 'Sample Bank', active: true, popular: true };
    const logo = new File([new Uint8Array(4)], 'logo.jpg', { type: 'image/jpeg' });
    service.save(request({ id: 'pm_1', initial, value: { ...initial }, logo })).subscribe();
    const upload = http.expectOne(`${API}/payment-methods/banks/pm_1/logo`);
    expect(upload.request.method).toBe('PUT');
    upload.flush(envelope(master({ hasLogo: true })));
  });

  it('maps 409 conflicts to the field they belong to', () => {
    const exists = new ApiError(
      'Code already exists',
      409,
      'PAYMENT_METHOD_ALREADY_EXISTS',
      'CONFLICT',
      null,
      null,
    );
    const inUse = new ApiError('Code in use', 409, 'PAYMENT_METHOD_IN_USE', 'CONFLICT', null, null);
    const overlap = new ApiError(
      'Overlap',
      409,
      'BIN_RANGE_OVERLAP',
      'CONFLICT',
      {
        conflictingId: 'bin_2',
        binFrom: '424600',
        binTo: '424699',
      },
      null,
    );
    const locked = new ApiError('Busy', 409, 'RESOURCE_LOCKED', 'CONFLICT', null, null);
    expect(service.conflictMessage(exists)).toEqual({
      field: 'code',
      message: 'Code already exists',
    });
    expect(service.conflictMessage(inUse)).toEqual({ field: 'code', message: 'Code in use' });
    expect(service.conflictMessage(overlap)).toEqual({
      field: 'binFrom',
      message: 'Overlaps the active BIN range 424600 - 424699',
    });
    expect(service.conflictMessage(locked)).toBeNull();
  });

  // ── BIN ranges ───────────────────────────────────────────────────────

  it('lists BIN ranges with search, country, status and sort', async () => {
    const result = firstValueFrom(
      service.listBins({ search: '4246', country: 'IN', status: 'true' }, 1, 10, 'binFrom'),
    );
    const call = http.expectOne((req) => req.url === `${API}/payment-methods/bins`);
    expect(call.request.params.toString()).toBe(
      'page=1&limit=10&sort=binFrom&search=4246&country=IN&active=true',
    );
    call.flush({
      ...envelope([binRange()]),
      pagination: { currentPage: 1, limit: 10, totalPages: 1, totalItems: 1 },
    });
    expect((await result).rows[0].id).toBe('bin_1');
  });

  it('maps a BIN range to a row with the country and bank names', () => {
    const row = service.toBinRow(
      binRange({ bankCode: 'hdfc' }),
      service.bankNameMap([{ code: 'HDFC', name: 'Sample Bank' }]),
    );
    expect(row).toMatchObject({
      countryName: 'India',
      bankName: 'Sample Bank',
      bankCode: 'hdfc',
      statusLabel: 'Active',
    });
    expect(service.toBinRow(binRange({ bankCode: 'OTHER' }), new Map()).bankName).toBe('OTHER');
  });

  it('creates a BIN range and PATCHes only changed fields', () => {
    const binConfig = config.getBinNumbersConfig();
    const value = {
      country: 'in',
      binFrom: '424670',
      binTo: '424686',
      bankCode: ' HDFC ',
      cardType: 'VISADC',
      active: true,
    };
    service.save(request({ config: binConfig, value })).subscribe();
    const create = http.expectOne(`${API}/payment-methods/bins`);
    expect(create.request.method).toBe('POST');
    expect(create.request.body).toEqual({
      country: 'IN',
      bankCode: 'HDFC',
      cardType: 'VISADC',
      binFrom: '424670',
      binTo: '424686',
      active: true,
    });
    create.flush(envelope(binRange()));

    service
      .save(
        request({
          config: binConfig,
          id: 'bin_1',
          initial: value,
          value: { ...value, binTo: '424699', active: false },
        }),
      )
      .subscribe();
    const patch = http.expectOne(`${API}/payment-methods/bins/bin_1`);
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ binTo: '424699', active: false });
    patch.flush(envelope(binRange()));
  });

  it('activates, deactivates and deletes a BIN range', () => {
    service.setBinActive('bin_1', true).subscribe();
    const patch = http.expectOne(`${API}/payment-methods/bins/bin_1`);
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ active: true });
    patch.flush(envelope(binRange()));

    service.deleteBin('bin_1').subscribe();
    const remove = http.expectOne(`${API}/payment-methods/bins/bin_1`);
    expect(remove.request.method).toBe('DELETE');
    remove.flush(envelope(binRange()));
  });

  it('uploads a BIN CSV as multipart "file"', async () => {
    const file = new File(['country,bank,type,bin_from,bin_to\n'], 'bins.csv', {
      type: 'text/csv',
    });
    const result = firstValueFrom(service.uploadBins(file));
    const call = http.expectOne(`${API}/payment-methods/bins/upload`);
    expect(call.request.method).toBe('POST');
    const body = call.request.body;
    expect(body instanceof FormData && body.get('file')).toBeTruthy();
    call.flush(envelope({ created: 3, total: 3 }), { status: 201, statusText: 'Created' });
    expect(await result).toEqual({ created: 3, total: 3 });
  });

  it('turns the issues of a rejected upload into rows', async () => {
    const file = new File(['x'], 'bins.csv', { type: 'text/csv' });
    const result = firstValueFrom(service.uploadBins(file)).catch((error: unknown) => error);
    http.expectOne(`${API}/payment-methods/bins/upload`).flush(
      errorBody('VALIDATION_ERROR', {
        issues: [
          { path: 'rows.3.bin_from', message: 'Overlaps row 1' },
          { path: 'rows.7', message: 'Expected 5 fields' },
          { path: 'file', message: 'Too many rows' },
        ],
      }),
      { status: 400, statusText: 'Bad Request' },
    );
    expect(service.binUploadIssues(await result)).toEqual([
      { id: '0', where: 'Row 3', column: 'bin_from', message: 'Overlaps row 1' },
      { id: '1', where: 'Row 7', column: '', message: 'Expected 5 fields' },
      { id: '2', where: 'File', column: '', message: 'Too many rows' },
    ]);
  });

  it('accepts the upload header in any order and case, and refuses others', async () => {
    const csv = (text: string, name = 'bins.csv') => new File([text], name, { type: 'text/csv' });
    expect(
      await service.checkBinCsv(
        csv('﻿BIN_FROM,Bank,type,"country",bin_to\r\nIN,A,B,424670,424686'),
      ),
    ).toBeNull();
    expect(await service.checkBinCsv(csv('country,from,to,bank,type,status'))).toBe(
      BIN_CSV_HEADER_MESSAGE,
    );
    expect(await service.checkBinCsv(csv('country,bank,type,bin_from,bin_to', 'bins.txt'))).toBe(
      'Please select a CSV file',
    );
  });
});
