import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../../../../../environments/environment';
import { GatewayIntegration, MerchantAcquirer } from '../../../../../../shared/models';
import { ApiError } from '../../../../../../shared/services';
import { AcquirersPage, PayinAcquirersService } from './payin-acquirers.service';

const INTEGRATIONS: GatewayIntegration[] = [
  {
    code: 'razorpay',
    name: 'Razorpay',
    credentialFields: [
      { key: 'keyId', label: 'Key ID', secret: false, required: true, pattern: '^rzp_test_' },
      { key: 'keySecret', label: 'Key secret', secret: true, required: true },
      { key: 'webhookSecret', label: 'Webhook secret', secret: true, required: false },
    ],
    statusCodes: [],
  },
  {
    code: 'acquirer_two',
    name: 'Acquirer Two',
    credentialFields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    statusCodes: [],
  },
];

const STORED: MerchantAcquirer = {
  title: 'Primary',
  gatewayCode: 'razorpay',
  gatewayName: 'Razorpay',
  priority: 1,
  active: true,
  allowRefund: false,
  sessionTimeout: 15,
  credentials: { keyId: 'rzp_test_abc' },
  hints: { keySecret: '•••• lue1', webhookSecret: null },
  secretsStored: ['keySecret'],
  verifiedAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  webhookUrl: 'http://localhost:4000/webhooks/razorpay/mer_1',
};

const PAGE: AcquirersPage = {
  data: { allowPayin: true, acquirers: [STORED] },
  integrations: INTEGRATIONS,
};

function apiError(
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> | null,
): ApiError {
  return new ApiError(message, status, code, 'ERROR', details, null);
}

describe('PayinAcquirersService', () => {
  let service: PayinAcquirersService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(PayinAcquirersService);
  });

  it('loads the entries and the integrations, and saves the whole list with PUT', async () => {
    const http = TestBed.inject(HttpTestingController);
    const loaded = firstValueFrom(service.load('mer_1'));
    http
      .expectOne(`${environment.apiUrl}/merchants/mer_1/acquirers`)
      .flush({ status: true, message: 'ok', data: PAGE.data, error: null });
    http
      .expectOne(`${environment.apiUrl}/gateways/integrations`)
      .flush({ status: true, message: 'ok', data: INTEGRATIONS, error: null });
    expect(await loaded).toEqual(PAGE);

    const saved = firstValueFrom(service.save('mer_1', { allowPayin: false, acquirers: [] }));
    const request = http.expectOne(`${environment.apiUrl}/merchants/mer_1/acquirers`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ allowPayin: false, acquirers: [] });
    request.flush({
      status: true,
      message: 'Acquirers saved',
      data: { allowPayin: false, acquirers: [] },
      error: null,
    });
    expect(await saved).toEqual({ allowPayin: false, acquirers: [] });
    http.verify();
  });

  it('fills the form and builds the body: public values sent, blank secrets left out', () => {
    const form = service.createForm();
    service.fillForm(form, PAGE);
    const row = form.controls.acquirers.at(0);
    expect(row.getRawValue()).toEqual({
      title: 'Primary',
      gatewayCode: 'razorpay',
      priority: '1',
      active: true,
      allowRefund: false,
      sessionTimeout: '15',
      credentials: { keyId: 'rzp_test_abc', keySecret: '', webhookSecret: '' },
    });
    // The stored secret may stay blank; the optional one too.
    expect(form.valid).toBe(true);

    expect(service.buildBody(form, PAGE)).toEqual({
      allowPayin: true,
      acquirers: [
        {
          title: 'Primary',
          gatewayCode: 'razorpay',
          priority: 1,
          active: true,
          allowRefund: false,
          sessionTimeout: 15,
          credentials: { keyId: 'rzp_test_abc' },
        },
      ],
    });

    row.controls.credentials.controls['webhookSecret'].setValue(' whsec_new ');
    row.controls.title.setValue('  Main  ');
    expect(service.buildBody(form, PAGE).acquirers[0]).toMatchObject({
      title: 'Main',
      credentials: { keyId: 'rzp_test_abc', webhookSecret: 'whsec_new' },
    });
  });

  it('requires a secret only while none is stored and checks the pattern', () => {
    const field = INTEGRATIONS[0].credentialFields;
    expect(service.isSecretStored(field[1], STORED)).toBe(true);
    expect(service.isSecretStored(field[2], STORED)).toBe(false);
    expect(service.placeholderOf(field[1], STORED)).toBe('Saved •••• lue1');
    expect(service.placeholderOf(field[1], { ...STORED, hints: { keySecret: null } })).toBe('Saved');
    expect(service.placeholderOf(field[2], STORED)).toBe('Enter Webhook secret');
    expect(service.hintOf(field[1], STORED)).toBe('Leave blank to keep the current value');

    const form = service.createForm();
    service.fillForm(form, { ...PAGE, data: { allowPayin: true, acquirers: [] } });
    const row = service.newRow(PAGE, []);
    form.controls.acquirers.push(row);
    expect(row.controls.gatewayCode.value).toBeNull();
    row.controls.gatewayCode.setValue('razorpay');
    service.onAcquirerChosen(row, PAGE);
    // The saved entry of that acquirer still holds the secret.
    expect(row.controls.title.value).toBe('Razorpay');
    expect(row.controls.credentials.controls['keySecret'].valid).toBe(true);
    row.controls.credentials.controls['keyId'].setValue('live_abc');
    expect(row.controls.credentials.controls['keyId'].hasError('pattern')).toBe(true);

    row.controls.gatewayCode.setValue('acquirer_two');
    service.onAcquirerChosen(row, PAGE);
    expect(Object.keys(row.controls.credentials.controls)).toEqual(['apiKey']);
    expect(row.controls.credentials.controls['apiKey'].hasError('required')).toBe(true);
    expect(row.controls.title.value).toBe('Razorpay');
  });

  it('picks the next free priority, finds duplicates and offers each acquirer once', () => {
    const value = (gatewayCode: string | null, priority: string) => ({
      title: 't',
      gatewayCode,
      priority,
      active: true,
      allowRefund: true,
      sessionTimeout: '0',
      credentials: {},
    });
    expect(service.nextPriority([])).toBe(1);
    expect(service.nextPriority([value('a', '3'), value('b', 'x')])).toBe(4);
    expect(service.nextPriority([value('a', '1'), value('b', '999')])).toBe(2);

    expect(service.duplicatePriorities([value('a', '2'), value('b', '2'), value('c', '3')])).toEqual([2]);
    expect(service.duplicateMessage([2])).toBe(
      'Priority 2 is used by more than one acquirer. Each acquirer needs a unique priority.',
    );
    expect(service.duplicateMessage([])).toBe('');

    const rows = [value('razorpay', '1'), value(null, '2')];
    expect(service.acquirerOptions(PAGE, rows, 1)).toEqual([
      { value: 'razorpay', label: 'Razorpay', disabled: true },
      { value: 'acquirer_two', label: 'Acquirer Two', disabled: false },
    ]);
    expect(service.acquirerOptions(PAGE, rows, 0)[0].disabled).toBe(false);
    // The only acquirer left is chosen for a new row.
    const row = service.newRow(PAGE, rows.slice(0, 1));
    expect(row.getRawValue()).toMatchObject({
      gatewayCode: 'acquirer_two',
      title: 'Acquirer Two',
      priority: '2',
    });
  });

  it('turns refused saves into banner text and puts issues on their controls', () => {
    const form = service.createForm();
    service.fillForm(form, PAGE);

    expect(
      service.saveErrorMessage(
        form,
        apiError(400, 'VALIDATION_ERROR', 'Validation failed', {
          issues: [
            { path: 'acquirers.0.title', message: 'Title is too long' },
            { path: 'acquirers.0.credentials.keyId', message: 'Key ID is malformed' },
          ],
        }),
      ),
    ).toBe('Check the highlighted fields. Nothing was saved.');
    expect(form.get('acquirers.0.title')?.errors?.['server']).toBe('Title is too long');
    const row = form.controls.acquirers.at(0);
    expect(service.dialogProblem(row, INTEGRATIONS[0].credentialFields)).toBe(
      'Key ID: Key ID is malformed',
    );

    expect(
      service.saveErrorMessage(
        form,
        apiError(400, 'VALIDATION_ERROR', 'Validation failed', {
          issues: [{ path: 'acquirers', message: 'At most 50 acquirers' }],
        }),
      ),
    ).toBe('At most 50 acquirers');

    expect(
      service.saveErrorMessage(
        form,
        apiError(422, 'GATEWAY_CREDENTIALS_REJECTED', 'razorpay: the acquirer rejected these credentials', {
          gatewayCode: 'razorpay',
          reason: 'Authentication failed',
          index: 0,
          issues: [{ path: 'acquirers.0.credentials', message: 'Rejected by the acquirer' }],
        }),
      ),
    ).toBe('razorpay: the acquirer rejected these credentials: Authentication failed');
    expect(form.get('acquirers.0.credentials')?.errors?.['server']).toBe('Rejected by the acquirer');
    expect(service.dialogProblem(row, INTEGRATIONS[0].credentialFields)).toBe(
      'Rejected by the acquirer',
    );

    expect(
      service.saveErrorMessage(
        form,
        apiError(503, 'GATEWAY_UNAVAILABLE', 'unreachable', { gatewayCode: 'razorpay', reason: 'timeout' }),
      ),
    ).toBe('The acquirer could not be reached. Nothing was saved.');
    expect(
      service.saveErrorMessage(form, apiError(404, 'MERCHANT_NOT_FOUND', 'Merchant not found', null)),
    ).toBe('Merchant not found');
  });

  it('falls back to the saved keys for an acquirer the integrations do not list', () => {
    const page: AcquirersPage = { ...PAGE, integrations: [] };
    expect(service.fieldsOf('razorpay', page)).toEqual([
      { key: 'keyId', label: 'keyId', secret: false, required: false },
      { key: 'keySecret', label: 'keySecret', secret: true, required: false },
      { key: 'webhookSecret', label: 'webhookSecret', secret: true, required: false },
    ]);
    expect(service.fieldsOf(null, page)).toEqual([]);
    expect(service.acquirerName('razorpay', page)).toBe('Razorpay');
  });
});
