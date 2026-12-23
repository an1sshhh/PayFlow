import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { AuthProfile, UserRole } from '../shared/models';
import { AuthService, ToasterService, UserService } from '../shared/services';
import { ProfileComponent } from './profile.component';
import { lastLoginDisplay } from './profile.service';

function session(role: UserRole, lastLoginAt: string | null = null): AuthProfile {
  return {
    user: {
      id: 'usr_me',
      email: 'me@payflow.local',
      name: 'Priya Shah',
      role,
      merchantId: role === 'merchant' ? 'mer_1' : null,
      status: 'ACTIVE',
      lastLoginAt,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    merchant:
      role === 'merchant'
        ? { id: 'mer_1', name: 'Demo Store', slug: 'demo', status: 'ACTIVE' }
        : null,
    permissions: [],
  };
}

function errorBody(code: string, message: string, issues: unknown[] | null = null): object {
  return {
    status: false,
    message,
    data: null,
    error: { code, type: 'ERROR', details: issues ? { issues } : null },
  };
}

describe('ProfileComponent', () => {
  let fixture: ComponentFixture<ProfileComponent>;
  let http: HttpTestingController;
  let toaster: ToasterService;

  const passwordForm = (): FormGroup => fixture.componentInstance['passwordForm'] as FormGroup;
  const personalForm = (): FormGroup => fixture.componentInstance['personalForm'] as FormGroup;
  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

  function create(role: UserRole, tab: 'personal' | 'password' = 'personal'): void {
    TestBed.configureTestingModule({
      imports: [ProfileComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    TestBed.inject(UserService).setSession(session(role));
    http = TestBed.inject(HttpTestingController);
    toaster = TestBed.inject(ToasterService);
    fixture = TestBed.createComponent(ProfileComponent);
    fixture.componentRef.setInput('initialTab', tab);
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('summary and Personal Information', () => {
    it('keeps the password form hidden for the Super Admin even on a direct link', () => {
      create('super_admin', 'password');
      expect(text()).not.toContain('Change password');
      expect((fixture.nativeElement as HTMLElement).querySelector('#profile-password-form')).toBeNull();
    });

    it('shows the summary card and lets only a Super Admin edit the name', () => {
      create('super_admin');
      expect(text()).toContain('Priya Shah');
      expect(text()).toContain('Email');
      expect(text()).toContain('Last login');
      expect(text()).toContain('First login');
      expect(text()).toContain('Save changes');
      expect(personalForm().controls['firstName'].value).toBe('Priya');
      expect(personalForm().controls['lastName'].value).toBe('Shah');
      expect(personalForm().controls['firstName'].enabled).toBe(true);
      expect(personalForm().controls['lastName'].enabled).toBe(true);
      expect(personalForm().controls['email'].disabled).toBe(true);
    });

    it('keeps the name read-only for an Admin and a merchant user', () => {
      create('merchant');
      expect(personalForm().controls['firstName'].disabled).toBe(true);
      expect(personalForm().controls['lastName'].disabled).toBe(true);
      expect(text()).not.toContain('Save changes');
      expect(text()).toContain('Merchant');
      expect(text()).toContain('Demo Store');
    });

    it('saves the name with PATCH /users/:id and reloads the session', () => {
      create('super_admin');
      const success = vi.spyOn(toaster, 'success');
      personalForm().controls['lastName'].setValue('S');
      personalForm().controls['lastName'].markAsDirty();
      fixture.componentInstance['savePersonal']();

      const patch = http.expectOne((request) => request.url.endsWith('/users/usr_me'));
      expect(patch.request.method).toBe('PATCH');
      expect(patch.request.body).toEqual({ name: 'Priya S' });
      patch.flush({
        status: true,
        message: 'ok',
        data: { ...session('super_admin').user, name: 'Priya S' },
        error: null,
      });

      http
        .expectOne((request) => request.url.endsWith('/auth/me'))
        .flush({
          status: true,
          message: 'ok',
          data: {
            ...session('super_admin'),
            user: { ...session('super_admin').user, name: 'Priya S' },
          },
          error: null,
        });
      expect(success).toHaveBeenCalledWith('Personal information updated successfully');
      expect(TestBed.inject(UserService).user()?.name).toBe('Priya S');
    });
  });

  describe('Change Password', () => {
    it('shows the field messages', () => {
      create('admin', 'password');
      fixture.componentInstance['savePassword']();
      fixture.detectChanges();
      expect(text()).toContain('Current password is required.');
      expect(text()).toContain('Password is required.');

      passwordForm().patchValue({ newPassword: 'weakpass', confirmPassword: 'different' });
      passwordForm().markAllAsTouched();
      fixture.detectChanges();
      expect(text()).toContain('Password must be 8-72 characters');
      expect(text()).toContain('Passwords do not match.');
    });

    it('re-checks Confirm password when the new password changes', () => {
      create('admin', 'password');
      passwordForm().patchValue({ newPassword: 'Secret#12', confirmPassword: 'Secret#12' });
      expect(passwordForm().controls['confirmPassword'].valid).toBe(true);
      passwordForm().controls['newPassword'].setValue('Secret#123');
      expect(passwordForm().controls['confirmPassword'].hasError('mismatch')).toBe(true);
    });

    it('blocks copy and paste in the password fields', () => {
      create('admin', 'password');
      const warning = vi.spyOn(toaster, 'warning');
      const paste = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      const input = (fixture.nativeElement as HTMLElement).querySelector('input[type="password"]');
      input?.dispatchEvent(paste);
      expect(paste.defaultPrevented).toBe(true);
      expect(warning).toHaveBeenCalledWith('Pasting passwords is not allowed for security reasons');

      const copy = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      input?.dispatchEvent(copy);
      expect(warning).toHaveBeenCalledWith('Copying passwords is not allowed for security reasons');
    });

    it('shows a wrong current password under the field', () => {
      create('admin', 'password');
      passwordForm().setValue({
        currentPassword: 'Wrong#123',
        newPassword: 'Secret#12',
        confirmPassword: 'Secret#12',
      });
      fixture.componentInstance['savePassword']();
      http
        .expectOne((request) => request.url.endsWith('/auth/change-password'))
        .flush(errorBody('INVALID_CREDENTIALS', 'Current password is incorrect'), {
          status: 401,
          statusText: 'Unauthorized',
        });
      fixture.detectChanges();
      expect(passwordForm().controls['currentPassword'].getError('server')).toBe(
        'Current password is incorrect',
      );
      expect(text()).toContain('Current password is incorrect');
    });

    it('changes the password, resets the form and signs out after 2 seconds', () => {
      vi.useFakeTimers();
      create('admin', 'password');
      const auth = TestBed.inject(AuthService);
      const logout = vi.spyOn(auth, 'logout').mockReturnValue(of(undefined));
      const success = vi.spyOn(toaster, 'success');
      passwordForm().setValue({
        currentPassword: 'Current#1',
        newPassword: 'Secret#12',
        confirmPassword: 'Secret#12',
      });
      fixture.componentInstance['savePassword']();
      const request = http.expectOne((r) => r.url.endsWith('/auth/change-password'));
      expect(request.request.body).toEqual({
        currentPassword: 'Current#1',
        newPassword: 'Secret#12',
      });
      request.flush({
        status: true,
        message: 'ok',
        data: {
          tokens: {
            tokenType: 'Bearer',
            accessToken: 'a',
            refreshToken: 'r',
            expiresIn: 3600,
            refreshExpiresIn: 604800,
          },
        },
        error: null,
      });
      expect(success).toHaveBeenCalledWith('Password changed successfully');
      expect(passwordForm().getRawValue()).toEqual({
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      });
      expect(logout).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2000);
      expect(logout).toHaveBeenCalledWith('password-changed');
    });
  });
});

describe('lastLoginDisplay', () => {
  it('says First login when there is no sign-in yet', () => {
    expect(lastLoginDisplay(null)).toBe('First login');
  });

  it('formats the sign-in time as dd MMM yyyy, HH:mm (24h)', () => {
    expect(lastLoginDisplay('2026-03-05T09:07:00.000Z')).toMatch(
      /^\d{2} Mar 2026, [0-2]\d:\d{2}$/,
    );
  });
});
