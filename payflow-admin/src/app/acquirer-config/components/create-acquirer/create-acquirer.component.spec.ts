import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Gateway } from '../../../shared/models';
import { CreateAcquirerComponent } from './create-acquirer.component';

describe('Create acquirer', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<CreateAcquirerComponent>;
  let created: Gateway[];

  const isCreate = (req: { method: string; url: string }) =>
    req.method === 'POST' && req.url.endsWith('/gateways');

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(CreateAcquirerComponent);
    created = [];
    fixture.componentInstance.created.subscribe((gateway) => created.push(gateway));
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('sends nothing while the code or the name is missing or malformed', () => {
    const dialog = fixture.componentInstance;
    dialog['save']();
    dialog['form'].setValue({ code: '1acme', name: 'Acme Pay', description: '' });
    dialog['save']();
    dialog['form'].setValue({ code: 'acme-pay', name: 'Acme Pay', description: '' });
    dialog['save']();
    dialog['form'].setValue({ code: 'a', name: 'Acme Pay', description: '' });
    dialog['save']();
    dialog['form'].setValue({ code: 'acme_pay', name: '   ', description: '' });
    dialog['save']();
    http.expectNone(isCreate);
    expect(created).toEqual([]);
  });

  it('posts the credentials-only acquirer to gateways and emits the created gateway', () => {
    const dialog = fixture.componentInstance;
    dialog['form'].setValue({ code: ' Acme_Pay ', name: ' Acme Pay ', description: '' });
    dialog['save']();
    const request = http.expectOne(isCreate);
    expect(request.request.body).toEqual({ code: 'acme_pay', name: 'Acme Pay' });
    const gateway = { id: 'gw_1', code: 'acme_pay', name: 'Acme Pay', credentialsOnly: true } as Gateway;
    request.flush(
      { status: true, message: 'Gateway created', data: gateway, error: null },
      { status: 201, statusText: 'Created' },
    );
    expect(created).toEqual([gateway]);
    expect(dialog['error']()).toBe('');
  });

  it('shows a taken code in the dialog and a refused field on its control; nothing is emitted', () => {
    const dialog = fixture.componentInstance;
    dialog['form'].setValue({ code: 'razorpay', name: 'Razorpay', description: '' });
    dialog['save']();
    http.expectOne(isCreate).flush(
      {
        status: false,
        message: 'Gateway "razorpay" already exists',
        data: null,
        error: { code: 'GATEWAY_ALREADY_EXISTS', type: 'CONFLICT', details: null },
      },
      { status: 409, statusText: 'Conflict' },
    );
    expect(dialog['error']()).toBe('Gateway "razorpay" already exists');

    dialog['form'].setValue({ code: 'configured', name: 'Configured', description: '' });
    dialog['save']();
    http.expectOne(isCreate).flush(
      {
        status: false,
        message: '"code" is reserved',
        data: null,
        error: {
          code: 'VALIDATION_ERROR',
          type: 'VALIDATION',
          details: { issues: [{ path: 'code', message: '"code" is reserved' }] },
        },
      },
      { status: 400, statusText: 'Bad Request' },
    );
    expect(dialog['form'].controls.code.errors).toEqual({ server: '"code" is reserved' });
    expect(dialog['error']()).toBe('');
    expect(created).toEqual([]);
  });
});
