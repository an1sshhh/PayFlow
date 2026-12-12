import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';

import { environment } from '../../../environments/environment';
import { MerchantFormComponent } from './merchant-form.component';

const SECRET = 'pf_sk_TestSecretShownOnce0000000000000001';
const MID = 'mer_0123456789abcdef01234567';

describe('MerchantFormComponent', () => {
  let fixture: ComponentFixture<MerchantFormComponent>;
  let http: HttpTestingController;

  const form = (): FormGroup => fixture.componentInstance['form'] as FormGroup;
  const submit = (): void => fixture.componentInstance['submit']();
  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const fill = (overrides: Record<string, string> = {}): void => {
    form().patchValue({
      name: 'Acme Stores',
      contactEmail: 'ops@acme.test',
      firstUserName: 'Asha Rao',
      firstUserEmail: 'asha@acme.test',
      firstUserPassword: 'Str0ng!Passw0rd',
      ...overrides,
    });
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [MerchantFormComponent],
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    fixture = TestBed.createComponent(MerchantFormComponent);
    http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('requires the first user: an empty email is invalid and nothing is sent', () => {
    fill({ firstUserEmail: '' });
    expect(form().controls['firstUserEmail'].invalid).toBe(true);
    expect(form().invalid).toBe(true);
    submit();
    http.expectNone(`${environment.apiUrl}/merchants`);
  });

  it('has no owner toggle: the first user fields are always present', () => {
    expect(form().contains('createOwner')).toBe(false);
    expect(form().controls['firstUserName'].enabled).toBe(true);
    expect(form().controls['firstUserPassword'].enabled).toBe(true);
  });

  it('shows the MID and the one-time secret after create, and clears the secret on close', () => {
    fill();
    submit();
    const request = http.expectOne(`${environment.apiUrl}/merchants`);
    expect(request.request.body.firstUser).toEqual({
      name: 'Asha Rao',
      email: 'asha@acme.test',
      password: 'Str0ng!Passw0rd',
    });
    request.flush({
      status: true,
      message: 'Merchant created',
      data: {
        merchant: { id: MID, name: 'Acme Stores' },
        user: { id: 'usr_1', email: 'asha@acme.test' },
        credentials: { mid: MID, secret: SECRET, prefix: 'pf_sk_Test', last4: '0001' },
      },
      error: null,
    });
    fixture.detectChanges();

    expect(text()).toContain(MID);
    expect(text()).toContain(SECRET);
    expect(text()).toContain('This secret will not be shown again');
    expect(fixture.componentInstance['result']()?.credentials.secret).toBe(SECRET);

    const created: string[] = [];
    fixture.componentInstance.created.subscribe((merchant) => created.push(merchant.id));
    fixture.componentInstance.open.set(false);
    fixture.detectChanges();

    expect(fixture.componentInstance['result']()).toBeNull();
    expect(text()).not.toContain(SECRET);
    expect(created).toEqual([MID]);
  });
});
