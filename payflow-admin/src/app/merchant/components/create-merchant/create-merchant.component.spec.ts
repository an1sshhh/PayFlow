import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';
import { Router, provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';

import { environment } from '../../../../environments/environment';
import { DialogService } from '../../../shared/services';
import { CreateMerchantComponent } from './create-merchant.component';

const SECRET = 'pf_sk_TestSecretShownOnce0000000000000001';
const MID = 'mer_0123456789abcdef01234567';

describe('CreateMerchantComponent', () => {
  let fixture: ComponentFixture<CreateMerchantComponent>;
  let http: HttpTestingController;
  let confirm: MockInstance<DialogService['confirm']>;

  const instance = (): Record<string, unknown> =>
    fixture.componentInstance as unknown as Record<string, unknown>;
  const form = (): FormGroup => instance()['form'] as FormGroup;
  const signalValue = <T>(name: string): T => (instance()[name] as () => T)();
  const complete = async (): Promise<void> => {
    await (instance()['complete'] as () => Promise<void>).call(fixture.componentInstance);
    fixture.detectChanges();
  };
  const text = (): string => document.body.textContent ?? '';
  const fill = (overrides: Record<string, string> = {}): void => {
    form().patchValue({
      name: 'Acme Stores',
      contactEmail: 'ops@acme.test',
      contactName: 'Asha Rao',
      contactEmailId: 'asha@acme.test',
      contactPassword: 'Str0ng!Passw0rd',
      ...overrides,
    });
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CreateMerchantComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    confirm = vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValue(true);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(CreateMerchantComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  it('shows the Profile and Contact person tabs and only a Complete button', () => {
    expect(text()).toContain('Create merchant');
    expect(text()).toContain('Profile');
    expect(text()).toContain('Contact person');
    expect(text()).toContain('Complete');
    expect(signalValue<string>('activeTab')).toBe('profile');
    expect(fixture.nativeElement.querySelectorAll('[role="tabpanel"]')).toHaveLength(2);
    expect(text()).not.toContain('Draft');
  });

  it('opens the validation dialog on the first invalid field and switches to its tab', async () => {
    fill({ contactEmailId: 'not-an-email' });
    await complete();
    expect(signalValue<boolean>('validationOpen')).toBe(true);
    expect(signalValue<string>('validationMessage')).toBe(
      'Validation failed for field: Contact email (invalid format)',
    );
    expect(signalValue<string>('activeTab')).toBe('contact');
    expect(confirm).not.toHaveBeenCalled();
    http.expectNone(`${environment.apiUrl}/merchants`);
  });

  it('confirms, creates, shows the one-time secret, then opens the merchant on Done', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fill({ legalName: '' });
    await complete();
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Are you sure you want to create this merchant?',
        confirmLabel: 'Create merchant',
      }),
    );
    const request = http.expectOne(`${environment.apiUrl}/merchants`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      name: 'Acme Stores',
      contactEmail: 'ops@acme.test',
      firstUser: { name: 'Asha Rao', email: 'asha@acme.test', password: 'Str0ng!Passw0rd' },
    });
    request.flush({
      status: true,
      message: 'Merchant created',
      data: {
        merchant: { id: MID, name: 'Acme Stores' },
        settings: {},
        user: { id: 'usr_1', email: 'asha@acme.test' },
        credentials: { mid: MID, secret: SECRET, prefix: 'pf_sk_Test', last4: '0001' },
      },
      error: null,
    });
    // The merchant list of the top bar is refreshed.
    http
      .match((request) => request.method === 'GET')
      .forEach((pending) => pending.flush({ status: true, message: 'ok', data: [], error: null }));
    fixture.detectChanges();

    expect(signalValue<boolean>('secretOpen')).toBe(true);
    expect(text()).toContain(SECRET);
    expect(text()).toContain('First user: asha@acme.test');

    (instance()['onSecretDone'] as () => void).call(fixture.componentInstance);
    expect(navigate).toHaveBeenCalledWith(['/merchant-route', 'edit', MID]);
    expect(signalValue<unknown>('created')).toBeNull();
  });

  it('puts EMAIL_ALREADY_EXISTS on the contact Email ID and opens that tab', async () => {
    fill();
    await complete();
    http.expectOne(`${environment.apiUrl}/merchants`).flush(
      {
        status: false,
        message: 'A user with this email already exists',
        data: null,
        error: { code: 'EMAIL_ALREADY_EXISTS', type: 'CONFLICT', details: null },
      },
      { status: 409, statusText: 'Conflict' },
    );
    fixture.detectChanges();
    expect(form().get('contactEmailId')?.errors).toEqual({
      server: 'A user with this email already exists',
    });
    expect(signalValue<string>('activeTab')).toBe('contact');
  });
});
