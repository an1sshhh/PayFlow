import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { CredentialFieldsComponent } from './credential-fields.component';

describe('Credential fields', () => {
  it('allows manual setup from an empty list and saves every field', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(CredentialFieldsComponent);
    fixture.componentRef.setInput('code', 'razorpay');
    fixture.componentRef.setInput('name', 'Razorpay');
    fixture.detectChanges();
    http
      .expectOne((req) => req.url.endsWith('/gateways/integrations'))
      .flush({
        success: true,
        data: [
          {
            code: 'razorpay',
            usesMerchantCredentials: true,
            credentialFields: [],
          },
        ],
      });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No fields configured');
    expect(fixture.nativeElement.textContent).not.toContain('Built-in fields');
    const editor = fixture.componentInstance;
    expect(editor['fields'].length).toBe(0);
    editor['add']();
    expect(editor['fields'].at(0).value).toEqual({
      label: '', key: '', help: '', required: false, secret: true,
    });
    editor['fields'].at(0).patchValue({ label: 'Endpoint', key: 'apiBaseUrl', secret: false });
    editor['add']();
    fixture.detectChanges();
    const extra = editor['fields'].at(1);
    extra.patchValue({ label: 'Token', key: 'ClientToken' });
    editor['add']();
    editor['fields'].at(2).patchValue({ label: 'Base URL', key: 'CLIENTTOKEN' });
    editor['save']();
    expect(editor['error']()).toContain('unique');
    extra.patchValue({ key: 'clientToken', required: true });
    editor['fields'].at(2).patchValue({ key: '', secret: false });
    editor['add']();
    editor['fields'].at(3).patchValue({ label: 'Client Token' });
    editor['save']();
    const patch = http.expectOne(
      (req) => req.method === 'PATCH' && req.url.endsWith('/gateways/razorpay'),
    );
    expect(patch.request.body.extraCredentialFields).toEqual([
      {
        key: 'apiBaseUrl',
        label: 'Endpoint',
        secret: false,
        required: false,
        help: '',
      },
      { key: 'clientToken', label: 'Token', secret: true, required: true, help: '' },
      { key: 'baseUrl', label: 'Base URL', secret: false, required: false, help: '' },
      { key: 'clientToken2', label: 'Client Token', secret: true, required: false, help: '' },
    ]);
    patch.flush({ success: true, data: {} });
    http.verify();
  });
});
