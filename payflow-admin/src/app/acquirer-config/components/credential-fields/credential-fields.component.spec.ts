import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { CredentialFieldsComponent } from './credential-fields.component';

describe('Credential fields', () => {
  it('keeps built-ins protected and saves only additional definitions', () => {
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
            credentialFields: [{ key: 'keyId', label: 'Key ID', required: true, secret: false }],
          },
        ],
      });
    const editor = fixture.componentInstance;
    editor['add'](true);
    editor['add']();
    fixture.detectChanges();
    const extra = editor['fields'].at(1);
    extra.patchValue({ label: 'Token', key: 'KEYID' });
    editor['save']();
    expect(editor['error']()).toContain('unique');
    extra.patchValue({ key: 'clientToken', required: true });
    editor['add']();
    editor['fields'].at(2).patchValue({ label: 'Base URL', secret: false });
    editor['add']();
    editor['fields'].at(3).patchValue({ label: 'Client Token' });
    editor['save']();
    const patch = http.expectOne(
      (req) => req.method === 'PATCH' && req.url.endsWith('/gateways/razorpay'),
    );
    expect(patch.request.body.extraCredentialFields).toEqual([
      {
        key: 'apiBaseUrl',
        label: 'Payment API endpoint',
        secret: false,
        required: false,
        help: expect.any(String),
      },
      { key: 'clientToken', label: 'Token', secret: true, required: true, help: '' },
      { key: 'baseUrl', label: 'Base URL', secret: false, required: false, help: '' },
      { key: 'clientToken2', label: 'Client Token', secret: true, required: false, help: '' },
    ]);
    patch.flush({ success: true, data: {} });
    http.verify();
  });
});
