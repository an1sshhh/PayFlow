import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { AbstractControl, FormBuilder, FormGroup, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';

import { AuthService } from '../../../shared/services/auth.service';
import { environment } from '../../../../environments/environment';
import { TempDataService } from '../../../shared/services/temp-data.service';
import { AuthShowcaseComponent } from '../shared/auth-showcase.component';
import * as  data from "../../../../version.json";

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AuthShowcaseComponent
],
  templateUrl: './login.component.html',
  styleUrls: ['../shared/auth-shell.scss']
})
export class LoginComponent implements OnInit, OnDestroy {
  loginForm: FormGroup;
  isLoading = false;
  errorMessage = '';
  remainingAttempts?: number;
  sessionExpired = false;
  accessDenied = false;
  showPassword = false;
  API_URL = environment.apiUrl;
  version = (data as any).default ?? data;
  private sessionTimeoutId?: number;
  constructor(
    private readonly fb: FormBuilder,
    private readonly authService: AuthService,
    private readonly router: Router,
    private readonly route: ActivatedRoute,
    private readonly cd: ChangeDetectorRef,
    private readonly tempDataService: TempDataService
  ) {
    this.loginForm = this.fb.group({
      email: ['', [Validators.required, Validators.email, LoginComponent.allowedDomainValidator]],
      password: ['', [Validators.required, Validators.minLength(12)]]
    });
  }
  ngOnInit(): void {
    // Check for session expired flag
    if (localStorage.getItem('sessionExpired')) {
      this.sessionExpired = true;
      this.sessionTimeoutId = setTimeout(() => {
        localStorage.removeItem('sessionExpired');
        this.sessionExpired = false;
      }, 3000) as unknown as number;
    }

    // Check for access-denied redirect from adminPermissionGuard
    this.route.queryParams.subscribe(params => {
      if (params['reason'] === 'unauthorized') {
        this.accessDenied = true;
        this.cd.detectChanges();
      }
    });
  }

  ngOnDestroy(): void {
    if (this.sessionTimeoutId) {
      clearTimeout(this.sessionTimeoutId);
    }
  }

  get email() {
    return this.loginForm.get('email');
  }

  get password() {
    return this.loginForm.get('password');
  }

  onLogoError(event: any) {
    event.target.src = '/assets/images/vepaylogo.svg';
  }

  onLogin(): void {
    if (this.loginForm.valid) {
      this.isLoading = true;
      this.errorMessage = '';
      this.authService.login(this.loginForm.value).subscribe({
        next: (response: any) => {
          this.isLoading = false;
          this.cd.detectChanges();

          if (response.success && response.data?.requiresOtp) {
            // Store password temporarily
            const tempKey = `login_${this.loginForm.value.email}_${Date.now()}`;
            this.tempDataService.setData(tempKey, {
              password: this.loginForm.value.password,
              email: this.loginForm.value.email
            });

            // Navigate to OTP verification using state instead of query params
            this.router.navigate(['/auth/otp-verification'], {
              state: {
                email: this.loginForm.value.email,
                type: 'login',
                tempKey: tempKey,
                otpExpiryMinutes: response.data?.otpExpiryMinutes,
                otpDelayed: response.data?.otpDelayed === true
              }
            });
            localStorage.removeItem('sessionExpired');
          } else {
            // Direct login success (if no OTP required)
            this.router.navigate(['/dashboard']);
            localStorage.removeItem('sessionExpired');
          }
        },
        error: (error) => {
          this.isLoading = false;
          this.errorMessage = error.message || 'Login failed. Please try again.';
          this.remainingAttempts = error.remainingAttempts;

          // Force immediate change detection
          this.cd.markForCheck();
          this.cd.detectChanges();
        }
      });
    } else {
      this.markFormGroupTouched();
    }
  }

  onForgotPassword(): void {
    this.router.navigate(['/auth/forgot-password']);
  }

  togglePassword(): void {
    this.showPassword = !this.showPassword;
  }

  private markFormGroupTouched(): void {
    Object.keys(this.loginForm.controls).forEach(key => {
      this.loginForm.get(key)?.markAsTouched();
    });
  }

  getEmailErrorMessage(): string {
    if (this.email?.hasError('required') && this.email?.touched) {
      return 'Email is required';
    }
    if (this.email?.hasError('email') && this.email?.touched) {
      return 'Please enter a valid email address';
    }
    if (this.email?.hasError('domain') && this.email?.touched) {
      return `Only ${LoginComponent.allowedDomains().map(d => '@' + d).join(' or ')} email addresses can sign in`;
    }
    return '';
  }

  /** Allowed sign-in domains (environment.allowedLoginDomains); the server enforces the same. */
  private static allowedDomains(): string[] {
    const list = (environment as any).allowedLoginDomains;
    return Array.isArray(list) && list.length ? list.map((d: string) => String(d).toLowerCase()) : ['vernost.com', 'vernost.in'];
  }

  /** Rejects emails whose domain (after the last "@") is not in the allowed list. */
  static allowedDomainValidator(control: AbstractControl): ValidationErrors | null {
    const value = String(control.value || '').trim().toLowerCase();
    if (!value || !value.includes('@')) return null; // required/email validators report these
    const domain = value.slice(value.lastIndexOf('@') + 1);
    return LoginComponent.allowedDomains().includes(domain) ? null : { domain: true };
  }

  getPasswordErrorMessage(): string {
    if (this.password?.hasError('required') && this.password?.touched) {
      return 'Password is required';
    }
    if (this.password?.hasError('minlength') && this.password?.touched) {
      return 'Password must be at least 12 characters long';
    }
    return '';
  }
}
