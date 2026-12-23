import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import { LoginComponent } from './login.component';

describe('LoginComponent', () => {
  let fixture: ComponentFixture<LoginComponent>;
  let http: HttpTestingController;

  function create(query: Record<string, string> = {}): void {
    TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(query) } },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(LoginComponent);
    fixture.detectChanges();
  }

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const form = (): FormGroup => fixture.componentInstance['form'] as FormGroup;

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('renders the heading, the fields and the version', () => {
    create();
    expect(text()).toContain('Welcome back');
    expect(text()).toContain('Email');
    expect(text()).toContain('Log in');
    expect(text()).toContain(`Version ${environment.appVersion}`);
  });

  it('shows the access-denied message for reason=unauthorized', () => {
    create({ reason: 'unauthorized' });
    expect(text()).toContain(
      "You don't have permission to access that page. Please contact your administrator.",
    );
  });

  it('shows the password-changed message', () => {
    create({ reason: 'password-changed' });
    expect(text()).toContain(
      'Your password has been changed successfully. Please login with your new password.',
    );
  });

  it('shows the session-expired line for 3 seconds', () => {
    vi.useFakeTimers();
    create({ reason: 'expired' });
    expect(text()).toContain('Your session has expired. Please log in again.');
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(text()).not.toContain('Your session has expired.');
  });

  it('marks every field touched on an invalid submit and sends nothing', () => {
    create();
    fixture.componentInstance['submit']();
    fixture.detectChanges();
    expect(form().controls['email'].touched).toBe(true);
    expect(form().controls['password'].touched).toBe(true);
    expect(text()).toContain('Email is required');
    expect(text()).toContain('Password is required');
  });

  it('shows the mapped server error and clears it when the user types', () => {
    create();
    form().setValue({ email: 'ops@payflow.local', password: 'wrong-password' });
    fixture.componentInstance['submit']();
    http
      .expectOne((request) => request.url.endsWith('/auth/login'))
      .flush(
        {
          status: false,
          message: 'Invalid email or password',
          data: null,
          error: { code: 'INVALID_CREDENTIALS', type: 'UNAUTHORIZED', details: null },
        },
        { status: 401, statusText: 'Unauthorized' },
      );
    fixture.detectChanges();
    expect(text()).toContain('Invalid email or password.');

    form().controls['password'].setValue('another-try');
    fixture.detectChanges();
    expect(text()).not.toContain('Invalid email or password.');
  });
});
