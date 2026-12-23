import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { AddUserComponent } from './add-user.component';

describe('Merchant user access', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [AddUserComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }),
  );
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('renders the permission rows and saves selected permissions with the merchant user', () => {
    const fixture = TestBed.createComponent(AddUserComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const component = fixture.componentInstance;
    const form = component['form'];
    expect(host.textContent).toContain('Permission');
    expect(host.textContent).toContain('Transactions');
    expect(host.textContent).toContain('Merchant settings');
    expect(host.textContent).toContain('Disabled');
    form.patchValue({
      firstName: 'Asha',
      lastName: 'Rao',
      email: 'asha@example.test',
      password: 'Tr0ub4dor&Zebra',
      merchantId: 'mer_1',
      status: 'ACTIVE',
    });
    form.controls.panelRole.setValue('ADMIN');
    fixture.detectChanges();
    expect(host.textContent).toContain('all permissions');
    expect(host.textContent).not.toContain('Disabled');
    form.controls.panelRole.setValue('USER');
    fixture.detectChanges();
    const ledger = Array.from(host.querySelectorAll('tr')).find((row) =>
      row.textContent?.includes('Ledger'),
    );
    const checkbox = ledger?.querySelector<HTMLInputElement>('input[type=checkbox]');
    expect(checkbox).toBeTruthy();
    checkbox?.click();
    fixture.detectChanges();
    expect(ledger?.textContent).toContain('Enabled');
    component['save']();
    const req = TestBed.inject(HttpTestingController).expectOne(
      (r) => r.method === 'POST' && r.url.endsWith('/users'),
    );
    expect(req.request.body).toMatchObject({
      role: 'merchant',
      merchantAccess: { role: 'USER', permissions: ['ledger'] },
    });
    req.flush({ status: true, data: { id: 'usr_1' } });
  });

  it('loads a saved merchant user and changes only the merchant role to Admin', () => {
    const fixture = TestBed.createComponent(AddUserComponent);
    fixture.componentRef.setInput('editMode', true);
    fixture.componentRef.setInput('userId', 'usr_1');
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http
      .expectOne((r) => r.method === 'GET' && r.url.endsWith('/users/usr_1'))
      .flush({
        status: true,
        data: {
          name: 'Asha Rao',
          email: 'asha@example.test',
          role: 'merchant',
          merchantId: 'mer_1',
          status: 'ACTIVE',
          merchantAccess: { role: 'USER', permissions: ['ledger'] },
        },
      });
    fixture.detectChanges();
    const component = fixture.componentInstance;
    expect(component['enabledAccess']().has('ledger')).toBe(true);
    component['form'].controls.panelRole.setValue('ADMIN');
    component['save']();
    const req = http.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/users/usr_1'));
    expect(req.request.body.merchantAccess).toEqual({ role: 'ADMIN', permissions: [] });
    expect(req.request.body.role).toBeUndefined();
    req.flush({ status: true, data: {} });
  });
});
