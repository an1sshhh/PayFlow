import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';

import { AuthProfile, UserRole } from '../../shared/models';
import { UserService } from '../../shared/services';
import { UserFormComponent } from './user-form.component';

function profile(role: UserRole): AuthProfile {
  return {
    user: {
      id: 'usr_me',
      email: 'me@payflow.local',
      name: 'Me',
      role,
      merchantId: null,
      status: 'ACTIVE',
      lastLoginAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    merchant: null,
    permissions: [],
  } as unknown as AuthProfile;
}

describe('UserFormComponent', () => {
  let fixture: ComponentFixture<UserFormComponent>;
  let http: HttpTestingController;

  const form = (): FormGroup => fixture.componentInstance['form'] as FormGroup;
  const roleValues = (): string[] =>
    (fixture.componentInstance['roleOptions']() as { value: string }[]).map((o) => o.value);
  const showsMerchant = (): boolean => fixture.componentInstance['showMerchant']();

  function create(role: UserRole): void {
    TestBed.configureTestingModule({
      imports: [UserFormComponent],
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    TestBed.inject(UserService).setSession(profile(role));
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(UserFormComponent);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  it('offers an Admin only the merchant role', () => {
    create('admin');
    expect(roleValues()).toEqual(['merchant']);
  });

  it('offers a Super Admin all three roles', () => {
    create('super_admin');
    expect(roleValues()).toEqual(['super_admin', 'admin', 'merchant']);
  });

  it('requires the merchant picker for the merchant role and hides it for staff roles', () => {
    create('super_admin');
    form().patchValue({ role: 'merchant', merchantId: null });
    fixture.detectChanges();
    expect(showsMerchant()).toBe(true);
    expect(form().controls['merchantId'].hasError('required')).toBe(true);

    form().patchValue({ role: 'admin' });
    fixture.detectChanges();
    expect(showsMerchant()).toBe(false);
    expect(form().controls['merchantId'].valid).toBe(true);

    form().patchValue({ role: 'super_admin' });
    fixture.detectChanges();
    expect(showsMerchant()).toBe(false);
  });
});
