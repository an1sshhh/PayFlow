import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../../../environments/environment';
import {
  GatewayIntegration,
  Merchant,
  MerchantAcquirer,
  MerchantAcquirers,
  MerchantSettings,
} from '../../../../../shared/models';
import { DialogService, ToasterService } from '../../../../../shared/services';
import { AcquirerMerchantComponent } from './acquirer-merchant.component';
import { MerchantAcquirersComponent } from './merchant-acquirers/merchant-acquirers.component';
import { AcquirerRowForm, AcquirersForm } from './merchant-acquirers/merchant-acquirers.service';

const SETTINGS = { paymentsEnabled: true } as MerchantSettings;

const MERCHANT: Merchant = {
  id: 'mer_1',
  name: 'Acme Stores',
  slug: 'acme-stores',
  legalName: null,
  website: null,
  businessType: null,
  contactEmail: 'ops@acme.test',
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  settings: SETTINGS,
};

const INTEGRATIONS: GatewayIntegration[] = [
  {
    code: 'razorpay',
    name: 'Razorpay',
    usesMerchantCredentials: true,
    credentialFields: [
      { key: 'keyId', label: 'Key ID', secret: false, required: true, pattern: '^rzp_test_' },
      { key: 'keySecret', label: 'Key secret', secret: true, required: true },
    ],
    statusCodes: [],
  },
  {
    code: 'acquirer_two',
    name: 'Acquirer Two',
    usesMerchantCredentials: true,
    credentialFields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    statusCodes: [],
  },
];

const PRIMARY: MerchantAcquirer = {
  title: 'Primary',
  gatewayCode: 'razorpay',
  gatewayName: 'Razorpay',
  priority: 1,
  active: true,
  allowRefund: true,
  sessionTimeout: 0,
  credentials: { keyId: 'rzp_test_abc' },
  hints: { keySecret: '•••• lue1' },
  secretsStored: ['keySecret'],
  verifiedAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  webhookUrl: null,
};

const ACQUIRERS_URL = `${environment.apiUrl}/merchants/mer_1/acquirers`;

describe('AcquirerMerchantComponent', () => {
  let fixture: ComponentFixture<AcquirerMerchantComponent>;
  let http: HttpTestingController;

  const block = (): Record<string, unknown> =>
    fixture.debugElement.query(By.directive(MerchantAcquirersComponent))
      .componentInstance as Record<string, unknown>;
  const call = (name: string, ...args: unknown[]): unknown =>
    (block()[name] as (...values: unknown[]) => unknown).apply(block(), args);
  const read = <T>(name: string): T => (block()[name] as () => T)();
  const form = (): AcquirersForm => block()['form'] as AcquirersForm;
  const row = (index: number): AcquirerRowForm => form().controls.acquirers.at(index);
  const text = (): string => document.body.textContent ?? '';

  function create(data: MerchantAcquirers, readOnly = false): void {
    TestBed.configureTestingModule({
      imports: [AcquirerMerchantComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AcquirerMerchantComponent);
    fixture.componentRef.setInput('merchant', MERCHANT);
    fixture.componentRef.setInput('readOnly', readOnly);
    fixture.detectChanges();
    http.expectOne(ACQUIRERS_URL).flush({ status: true, message: 'ok', data, error: null });
    http
      .expectOne(`${environment.apiUrl}/gateways/integrations`)
      .flush({ status: true, message: 'ok', data: INTEGRATIONS, error: null });
    fixture.detectChanges();
  }

  function expectPut(): ReturnType<HttpTestingController['expectOne']> {
    const request = http.expectOne(ACQUIRERS_URL);
    expect(request.request.method).toBe('PUT');
    return request;
  }

  function fail(
    request: ReturnType<HttpTestingController['expectOne']>,
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> | null,
  ): void {
    request.flush(
      { status: false, message, data: null, error: { code, type: 'ERROR', details } },
      { status, statusText: 'Error' },
    );
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    document.body.querySelectorAll('pf-modal').forEach((element) => element.remove());
  });

  it('renders the Acquirers and QR mapping tabs and the saved entries', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    expect(text()).toContain('Accept payments');
    expect(text()).toContain('QR mapping');
    expect(text()).toContain('Test booking');
    expect(text()).toContain('Acquirer mapping');
    expect(text()).toContain('Verified ');
    expect(text()).not.toContain('Not verified');
    expect(text()).not.toContain('Payments are off');
    expect(row(0).getRawValue()).toMatchObject({
      title: 'Primary',
      gatewayCode: 'razorpay',
      priority: '1',
      active: true,
    });
  });

  it('hides callback URLs for polling integrations', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    call('openCredentials', row(0));
    fixture.detectChanges();
    expect(document.body.querySelector('.acquirer-webhook')).toBeNull();
    call('cancelCredentials');
  });

  it('shows the callback URL with a copy button when supported', () => {
    const entry = {
      ...PRIMARY,
      gatewayCode: INTEGRATIONS[1].code,
      gatewayName: INTEGRATIONS[1].name,
      webhookUrl: 'http://localhost:4000/webhooks/gateways/acquirer_two/mer_1',
    };
    create({ paymentsEnabled: true, acquirers: [entry] });
    const url = fixture.nativeElement.querySelector('.acquirer-webhook__url') as HTMLElement | null;
    expect(url?.textContent?.trim()).toBe(entry.webhookUrl);
    expect(fixture.nativeElement.querySelector('.acquirer-webhook pf-copy-button')).not.toBeNull();

    call('openCredentials', row(0));
    fixture.detectChanges();
    const inDialog = Array.from(document.body.querySelectorAll('.acquirer-webhook__url')).map((element) =>
      element.textContent?.trim(),
    );
    expect(inDialog.filter((value) => value === entry.webhookUrl).length).toBeGreaterThanOrEqual(2);
    call('cancelCredentials');
  });

  it('warns while payments are off and shows the empty state', () => {
    create({ paymentsEnabled: false, acquirers: [] });
    expect(text()).toContain('Payments are off');
    expect(text()).toContain('No acquirers configured for this merchant');
    expect(text()).toContain('Select "Add acquirer" to add one.');
  });

  it('saves the whole list: public values sent, a secret only when typed', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    const success = vi.spyOn(TestBed.inject(ToasterService), 'success');
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);

    call('add');
    fixture.detectChanges();
    // The only acquirer left is chosen, with its name as title and the next priority.
    expect(row(1).getRawValue()).toMatchObject({
      title: 'Acquirer Two',
      gatewayCode: 'acquirer_two',
      priority: '2',
    });
    expect(read<boolean>('canAdd')).toBe(false);

    // Its secret is required: nothing is sent yet.
    call('save');
    fixture.detectChanges();
    expect(text()).toContain('Fix the highlighted fields before saving.');
    expect(text()).toContain('Credentials: API key is required.');

    row(1).controls.credentials.controls['apiKey'].setValue('two_secret');
    form().controls.paymentsEnabled.setValue(false);
    call('save');
    const request = expectPut();
    expect(request.request.body).toEqual({
      paymentsEnabled: false,
      acquirers: [
        {
          title: 'Primary',
          gatewayCode: 'razorpay',
          priority: 1,
          active: true,
          allowRefund: true,
          sessionTimeout: 0,
          credentials: { keyId: 'rzp_test_abc' },
        },
        {
          title: 'Acquirer Two',
          gatewayCode: 'acquirer_two',
          priority: 2,
          active: true,
          allowRefund: true,
          sessionTimeout: 0,
          credentials: { apiKey: 'two_secret' },
        },
      ],
    });
    expect(read<boolean>('saving')).toBe(true);
    const second: MerchantAcquirer = {
      ...PRIMARY,
      title: 'Acquirer Two',
      gatewayCode: 'acquirer_two',
      gatewayName: 'Acquirer Two',
      priority: 2,
      credentials: {},
      hints: { apiKey: '•••• cret' },
      secretsStored: ['apiKey'],
      webhookUrl: 'http://localhost:4000/webhooks/gateways/acquirer_two/mer_1',
    };
    request.flush({
      status: true,
      message: 'Acquirers saved',
      data: { paymentsEnabled: false, acquirers: [PRIMARY, second] },
      error: null,
    });
    fixture.detectChanges();
    expect(read<boolean>('saving')).toBe(false);
    expect(success).toHaveBeenCalledWith('Acquirers saved successfully.');
    expect(row(1).controls.credentials.controls['apiKey'].value).toBe('');
    expect(form().pristine).toBe(true);
    expect(changed).toHaveBeenCalledWith({
      ...MERCHANT,
      settings: { ...SETTINGS, paymentsEnabled: false },
    });
  });

  it('applies the credentials dialog to the row and saves; Cancel puts the row back', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    call('openCredentials', row(0));
    fixture.detectChanges();
    expect(text()).toContain('Acquirer credentials');
    expect(text()).toContain('Leave blank to keep the current value');
    const secret = document.body.querySelector<HTMLInputElement>('input[type="password"]');
    expect(secret?.placeholder).toBe('Saved •••• lue1');

    row(0).controls.sessionTimeout.setValue('20');
    call('cancelCredentials');
    expect(row(0).controls.sessionTimeout.value).toBe('0');
    expect(read<boolean>('credentialsOpen')).toBe(false);

    call('openCredentials', row(0));
    row(0).controls.credentials.controls['keySecret'].setValue('new_secret');
    row(0).controls.allowRefund.setValue(false);
    call('applyCredentials');
    const request = expectPut();
    expect(request.request.body.acquirers[0]).toMatchObject({
      allowRefund: false,
      credentials: { keyId: 'rzp_test_abc', keySecret: 'new_secret' },
    });
    request.flush({
      status: true,
      message: 'Acquirers saved',
      data: { paymentsEnabled: true, acquirers: [{ ...PRIMARY, allowRefund: false }] },
      error: null,
    });
    fixture.detectChanges();
    expect(read<boolean>('credentialsOpen')).toBe(false);
    expect(row(0).controls.allowRefund.value).toBe(false);
  });

  it('puts the 400 issues on their controls and the others in the banner', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    call('save');
    fail(expectPut(), 400, 'VALIDATION_ERROR', 'Validation failed', {
      issues: [
        { path: 'acquirers.0.title', message: 'Title is already used' },
        { path: 'acquirers.0.credentials.keyId', message: 'Key ID is malformed' },
        { path: 'acquirers', message: 'At most 50 acquirers' },
      ],
    });
    expect(form().get('acquirers.0.title')?.errors?.['server']).toBe('Title is already used');
    expect(form().get('acquirers.0.credentials.keyId')?.errors?.['server']).toBe(
      'Key ID is malformed',
    );
    expect(text()).toContain('Acquirers not saved');
    expect(text()).toContain('At most 50 acquirers');
    expect(text()).toContain('Credentials: Key ID: Key ID is malformed');
  });

  it('shows why the acquirer rejected the credentials', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    call('save');
    fail(
      expectPut(),
      422,
      'GATEWAY_CREDENTIALS_REJECTED',
      'razorpay: the acquirer rejected these credentials',
      {
        gatewayCode: 'razorpay',
        reason: 'Authentication failed',
        index: 0,
        issues: [{ path: 'acquirers.0.credentials', message: 'Rejected by the acquirer' }],
      },
    );
    expect(read<string | null>('saveError')).toBe(
      'razorpay: the acquirer rejected these credentials: Authentication failed',
    );
    expect(text()).toContain('the acquirer rejected these credentials: Authentication failed');
    expect(text()).toContain('Credentials: Rejected by the acquirer');
  });

  it('says so when the acquirer cannot be reached', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    call('save');
    fail(expectPut(), 503, 'GATEWAY_UNAVAILABLE', 'unreachable', {
      gatewayCode: 'razorpay',
      reason: 'timeout',
    });
    expect(text()).toContain('The acquirer could not be reached. Nothing was saved.');
  });

  it('blocks Save while two acquirers share a priority', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    call('add');
    row(1).controls.priority.setValue('1');
    fixture.detectChanges();
    expect(text()).toContain(
      'Priority 1 is used by more than one acquirer. Each acquirer needs a unique priority.',
    );
    call('save');
    http.expectNone(ACQUIRERS_URL);
  });

  it('removes a row after confirmation', async () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] });
    vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValue(true);
    await call('remove', 0);
    expect(form().controls.acquirers.length).toBe(0);
  });

  it('is view-only without write access', () => {
    create({ paymentsEnabled: true, acquirers: [PRIMARY] }, true);
    expect(text()).not.toContain('Add acquirer');
    expect(text()).not.toContain('Remove');
    expect(text()).not.toContain('Test booking');
    expect(text()).toContain('View credentials');
    expect(form().disabled).toBe(true);
    call('openCredentials', row(0));
    fixture.detectChanges();
    expect(text()).toContain('Close');
    call('save');
    http.expectNone(ACQUIRERS_URL);
  });
});
