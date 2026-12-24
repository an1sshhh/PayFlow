import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { environment } from '../../../../environments/environment';
import { PfButtonComponent } from '../../../shared/components/forms-components/pf-button/pf-button.component';
import { PfInputComponent } from '../../../shared/components/forms-components/pf-input/pf-input.component';
import {
  PfBannerTone,
  PfNotificationBannerComponent,
} from '../../../shared/components/notification-components/pf-notification-banner/pf-notification-banner.component';
import { ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { revealErrors } from '../../../shared/utils/form.util';
import { PfIconComponent } from '../../../shared/components/ui-components/pf-icon/pf-icon.component';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';
import { OtpNavigationState } from '../auth.models';
import {
  AuthFlowService,
  otpRequiredDetails,
  remainingAttemptsNote,
} from '../services/auth-flow.service';
import {
  ACCESS_DENIED_MESSAGE,
  ACCESS_DISABLED_MESSAGE,
  PASSWORD_CHANGED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  SESSION_EXPIRED_VISIBLE_MS,
  loginErrorMessage,
} from './login.messages';

interface Notice {
  tone: PfBannerTone;
  message: string;
}

/** Notices for `?reason=` other than `expired` (which shows its own short-lived line). */
const REASON_NOTICES: Record<string, Notice> = {
  'session-unavailable': {
    tone: 'warning',
    message: 'PayFlow could not verify your session. Try logging in again in a moment.',
  },
  unauthorized: { tone: 'warning', message: ACCESS_DENIED_MESSAGE },
  'password-changed': { tone: 'success', message: PASSWORD_CHANGED_MESSAGE },
  disabled: { tone: 'warning', message: ACCESS_DISABLED_MESSAGE },
};

/** /auth/login: email and password sign-in to the panel. */
@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AuthLayoutComponent,
    PfIconComponent,
    PfButtonComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './login.component.html',
  styleUrls: ['../shared/auth-form.scss', './login.component.scss'],
})
export class LoginComponent implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authFlow = inject(AuthFlowService);

  protected readonly appVersion = environment.appVersion;
  protected readonly submitting = signal(false);
  protected readonly serverError = signal('');
  protected readonly notice = signal<Notice | null>(null);
  protected readonly sessionExpired = signal(false);
  protected readonly sessionExpiredMessage = SESSION_EXPIRED_MESSAGE;

  protected readonly emailMessages = {
    required: 'Email is required',
    email: 'Please enter a valid email address',
    maxlength: 'Please enter a valid email address',
  };
  protected readonly passwordMessages = { required: 'Password is required' };

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    password: ['', [Validators.required, Validators.maxLength(72)]],
  });

  ngOnInit(): void {
    const reason = this.route.snapshot.queryParamMap.get('reason');
    if (reason === 'expired') {
      this.sessionExpired.set(true);
      const timer = setTimeout(() => this.sessionExpired.set(false), SESSION_EXPIRED_VISIBLE_MS);
      this.destroyRef.onDestroy(() => clearTimeout(timer));
    } else if (reason && REASON_NOTICES[reason]) {
      this.notice.set(REASON_NOTICES[reason]);
    }

    // Typing in either field clears the last sign-in error.
    this.form.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.serverError.set(''));
  }

  protected submit(): void {
    if (this.submitting()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.submitting.set(true);
    this.serverError.set('');
    const { email, password } = this.form.getRawValue();
    this.auth.login({ email: email.trim(), password }).subscribe({
      next: () => {
        this.submitting.set(false);
        void this.router.navigateByUrl(this.returnUrl());
      },
      error: (error: unknown) => {
        this.submitting.set(false);
        // The API asks for the emailed one-time code before it opens a session.
        const otp = otpRequiredDetails(error);
        if (otp) {
          this.openOtpStep(email.trim(), password, otp);
          return;
        }
        this.notice.set(null);
        const note = remainingAttemptsNote(error);
        const message = loginErrorMessage(ApiService.toApiError(error));
        this.serverError.set(note ? `${message} ${note}` : message);
      },
    });
  }

  protected forgotPassword(): void {
    void this.router.navigate(['/auth/forgot-password']);
  }

  /** Hands the credentials to the OTP page in memory (never in the URL or history). */
  private openOtpStep(
    email: string,
    password: string,
    otp: { otpExpiryMinutes?: number; otpDelayed?: boolean },
  ): void {
    const state: OtpNavigationState = {
      email,
      type: 'login',
      tempKey: this.authFlow.holdCredentials({ email, password }),
      otpExpiryMinutes: otp.otpExpiryMinutes,
      otpDelayed: otp.otpDelayed,
    };
    void this.router.navigate(['/auth/otp-verification'], {
      state: { ...state },
      queryParams: { returnUrl: this.route.snapshot.queryParamMap.get('returnUrl') ?? undefined },
    });
  }

  private returnUrl(): string {
    const target = this.route.snapshot.queryParamMap.get('returnUrl');
    // Only same-app paths: never navigate to an absolute URL taken from the query string.
    return target &&
      target.startsWith('/') &&
      !target.startsWith('//') &&
      !target.startsWith('/auth')
      ? target
      : '/dashboard';
  }
}
