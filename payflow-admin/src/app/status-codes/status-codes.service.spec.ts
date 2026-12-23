import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { StatusCode } from '../shared/models';
import { ApiError } from '../shared/services/api.service';
import { SKIP_ERROR_TOAST } from '../shared/services/http-context';
import { applyServerIssues } from '../shared/utils';
import { StatusCodesService } from './status-codes.service';

const RECORD: StatusCode = {
  id: 'sc_0123456789abcdefghijkl',
  code: 'TXN_SUCCESS',
  description: 'Transaction successful',
  abbreviation: 'SUCCESS',
  message: 'Your payment was successful',
  active: true,
  createdBy: 'usr_1',
  updatedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const url = (path: string): string => `${environment.apiUrl}/${path}`;

describe('StatusCodesService', () => {
  let service: StatusCodesService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(StatusCodesService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('builds the list query: trimmed contains filters, active as a boolean, newest first', () => {
    expect(service.listQuery({ code: '  txn ', description: ' paid ', status: 'false' }, 2, 10)).toEqual({
      page: 2,
      limit: 10,
      code: 'txn',
      description: 'paid',
      active: false,
      sort: '-createdAt',
    });
    expect(service.listQuery({ code: '', description: ' ', status: null }, 1, 10)).toEqual({
      page: 1,
      limit: 10,
      sort: '-createdAt',
    });
  });

  it('lists status codes with GET status-codes and maps them to rows with the API pagination', async () => {
    const pending = firstValueFrom(
      service.list({ code: 'a.b', description: '', status: 'true' }, 1, 10),
    );
    const request = http.expectOne((req) => req.url === url('status-codes'));
    expect(request.request.method).toBe('GET');
    expect(request.request.params.get('code')).toBe('a.b');
    expect(request.request.params.get('active')).toBe('true');
    expect(request.request.params.get('sort')).toBe('-createdAt');
    expect(request.request.params.has('description')).toBe(false);
    const pagination = { currentPage: 1, limit: 10, totalPages: 1, totalItems: 2 };
    request.flush({
      status: true,
      message: 'Status codes',
      data: [RECORD, { ...RECORD, id: 'sc_2', code: 'TXN_FAILED', active: false }],
      error: null,
      pagination,
    });
    const result = await pending;
    expect(result.rows).toEqual([
      { id: RECORD.id, code: 'TXN_SUCCESS', description: 'Transaction successful', status: 'Active' },
      { id: 'sc_2', code: 'TXN_FAILED', description: 'Transaction successful', status: 'Suspended' },
    ]);
    expect(result.pagination).toEqual(pagination);
  });

  it('reads one status code and fills the form from it', async () => {
    const pending = firstValueFrom(service.byId(RECORD.id));
    const request = http.expectOne(url(`status-codes/${RECORD.id}`));
    expect(request.request.method).toBe('GET');
    request.flush({ status: true, message: 'Status code', data: RECORD, error: null });
    const record = await pending;
    const form = service.form();
    form.reset(service.formValue(record));
    expect(form.getRawValue()).toEqual({
      code: 'TXN_SUCCESS',
      description: 'Transaction successful',
      abbreviation: 'SUCCESS',
      message: 'Your payment was successful',
      active: 'true',
    });
    expect(form.valid).toBe(true);
  });

  it('creates with POST and updates with PATCH, quietly, with a trimmed upper-case body', async () => {
    const form = service.form();
    form.setValue({
      code: ' txn_ok ',
      description: ' Paid ',
      abbreviation: 'OK',
      message: ' Thank you ',
      active: 'false',
    });
    const body = service.toBody(form);
    expect(body).toEqual({
      code: 'TXN_OK',
      description: 'Paid',
      abbreviation: 'OK',
      message: 'Thank you',
      active: false,
    });

    const created = firstValueFrom(service.save(body, null));
    const post = http.expectOne(url('status-codes'));
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual(body);
    expect(post.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    post.flush({ status: true, message: 'Created', data: RECORD, error: null });
    expect((await created).id).toBe(RECORD.id);

    const updated = firstValueFrom(service.save(body, RECORD.id));
    const patch = http.expectOne(url(`status-codes/${RECORD.id}`));
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual(body);
    expect(patch.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    patch.flush({ status: true, message: 'Updated', data: RECORD, error: null });
    expect((await updated).code).toBe('TXN_SUCCESS');
  });

  it('validates the form like the API: code characters, lengths, braces, blank text', () => {
    const form = service.form();
    form.setValue({
      code: 'bad code!',
      description: 'has {braces}',
      abbreviation: 'x'.repeat(51),
      message: '   ',
      active: null,
    });
    expect(form.controls.code.hasError('pattern')).toBe(true);
    expect(form.controls.description.hasError('pattern')).toBe(true);
    expect(form.controls.abbreviation.hasError('maxlength')).toBe(true);
    expect(form.controls.message.hasError('required')).toBe(true);
    expect(form.controls.active.hasError('required')).toBe(true);
    form.controls.code.setValue(' ok.code-1 ');
    expect(form.controls.code.valid).toBe(true);
    form.controls.code.setValue('A'.repeat(21));
    expect(form.controls.code.hasError('pattern')).toBe(true);
  });

  it('puts validation issues on their fields and code conflicts under the code', () => {
    const form = service.form();
    const validation = new ApiError('Validation failed', 400, 'VALIDATION_ERROR', 'BAD_REQUEST', {
      issues: [
        { path: 'description', message: 'description is too long' },
        { path: 'active', message: 'active must be a boolean' },
      ],
    }, null);
    expect(applyServerIssues(form, service.saveErrorIssues(validation).issues)).toEqual([]);
    expect(form.controls.description.errors?.['server']).toBe('description is too long');
    expect(form.controls.active.errors?.['server']).toBe('active must be a boolean');

    for (const code of ['STATUS_CODE_ALREADY_EXISTS', 'STATUS_CODE_IN_USE']) {
      const conflict = new ApiError(`conflict ${code}`, 409, code, 'CONFLICT', null, null);
      const { issues } = service.saveErrorIssues(conflict);
      expect(issues).toEqual([{ path: 'code', message: `conflict ${code}` }]);
    }

    const locked = new ApiError('Busy', 409, 'RESOURCE_LOCKED', 'CONFLICT', null, null);
    expect(service.saveErrorIssues(locked)).toEqual({ issues: [], message: 'Busy' });
  });
});
