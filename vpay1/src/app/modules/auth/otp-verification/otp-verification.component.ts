import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { switchMap } from 'rxjs/operators';

import { environment } from '../../../../environments/environment';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfIconComponent,
  PfInputComponent,
  PfListItem,
  PfListViewComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
} from '../../../shared/components';
import { ApiError } from '../../../shared/services/api.service';
import { apiErrorMessage, isApiPending } from '../../../shared/utils/api-pending.util';
import { revealErrors } from '../../../shared/utils/form.util';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';
import {
  ActiveSessionInfo,
  OtpNavigationState,
  OtpVerificationType,
  SESSION_ALREADY_ACTIVE,
} from '../auth.models';
import {
  AuthFlowService,
  DEFAULT_OTP_MINUTES,
  OTP_LENGTH,
  RESEND_COOLDOWN_SECONDS,
  activeSessionFromError,
  formatCountdown,
  maskEmail,
  sessionBrowserLabel,
  sessionDeviceLabel,
  sessionIpLabel,
  sessionLastActive,
} from '../services/auth-flow.service';

const DELAYED_MESSAGE =
  'Your code is taking longer than usual to arrive. It can take a minute; please also check your spam folder.';

function readState(value: unknown): OtpNavigationState | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const state = value as Record<string, unknown>;
  const email = state['email'];
  if (typeof email !== 'string' || !email) {
    return null;
  }
  const minutes = Number(state['otpExpiryMinutes']);
  const type: OtpVerificationType = state['type'] === 'reset' ? 'reset' : 'login';
  return {
    email,
    type,
    tempKey: typeof state['tempKey'] === 'string' ? state['tempKey'] : '',
    otpExpiryMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : undefined,
    otpDelayed: state['otpDelayed'] === true,
  };
}

/**
 * /auth/otp-verification: second sign-in step. The login page hands over the email (router
 * state) and the password (held in memory by AuthFlowService); a reload goes back to login.
 */
@Component({
  selector: 'app-otp-verification',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    AuthLayoutComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfIconComponent,
    PfInputComponent,
    PfListViewComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './otp-verification.component.html',
  styleUrls: ['../shared/auth-form.scss', './otp-verification.component.scss'],
})
export class OtpVerificationComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authFlow = inject(AuthFlowService);

  protected readonly appVersion = environment.appVersion;
  protected readonly otpLength = OTP_LENGTH;

  protected readonly email = signal('');
  protected readonly maskedEmail = computed(() => maskEmail(this.email()));
  private password = '';
  private tempKey = '';
  private verificationType: OtpVerificationType = 'login';
  private otpValidityMinutes = DEFAULT_OTP_MINUTES;
  /** Verified ticket, kept for the device-switch confirmation. */
  private otpTicket = '';

  protected readonly verifying = signal(false);
  protected readonly resending = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly successMessage = signal('');

  /** Seconds before another code may be requested. */
  protected readonly resendCountdown = signal(0);
  /** Seconds left on the current code. */
  protected readonly expirySeconds = signal(0);
  protected readonly otpExpired = signal(false);
  protected readonly expiryLabel = computed(() => formatCountdown(this.expirySeconds()));

  // Active session on another device.
  protected readonly switchOpen = signal(false);
  protected readonly switching = signal(false);
  protected readonly activeSession = signal<ActiveSessionInfo | null>(null);
  protected readonly sessionItems = computed<PfListItem[]>(() => {
    const session = this.activeSession();
    if (!session) {
      return [];
    }
    const items: PfListItem[] = [
      { label: 'Device', value: sessionDeviceLabel(session) },
      { label: 'Browser', value: sessionBrowserLabel(session) },
    ];
    const ip = sessionIpLabel(session);
    if (ip) {
      items.push({ label: 'IP address', value: ip, type: 'code' });
    }
    const lastActive = sessionLastActive(session);
    if (lastActive) {
      items.push({ label: 'Last login', value: lastActive, type: 'date' });
    }
    return items;
  });

  protected readonly otpMessages = {
    required: 'OTP is required',
    pattern: `OTP must be ${OTP_LENGTH} digits`,
  };

  protected readonly form = this.fb.nonNullable.group({
    otp: ['', [Validators.required, Validators.pattern(new RegExp(`^\\d{${OTP_LENGTH}}$`))]],
  });

  private resendTimer: ReturnType<typeof setInterval> | null = null;
  private expiryTimer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    const state = readState(this.router.currentNavigation()?.extras.state ?? history.state);
    const credentials = state?.tempKey ? this.authFlow.peekCredentials(state.tempKey) : null;
    if (!state || !credentials) {
      void this.router.navigate(['/auth/login']);
      return;
    }
    this.email.set(state.email);
    this.password = credentials.password;
    this.tempKey = state.tempKey;
    this.verificationType = state.type;
    this.otpValidityMinutes = state.otpExpiryMinutes ?? DEFAULT_OTP_MINUTES;
    if (state.otpDelayed) {
      this.successMessage.set(DELAYED_MESSAGE);
    }

    // Digits only, at most six; typing clears the last error.
    const control = this.form.controls.otp;
    control.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((value) => {
      const digits = value.replace(/\D+/g, '').slice(0, OTP_LENGTH);
      if (digits !== value) {
        control.setValue(digits, { emitEvent: false });
      }
      this.errorMessage.set('');
    });

    this.startResendCountdown();
    this.startExpiryCountdown();
    this.destroyRef.onDestroy(() => {
      this.stopTimers();
      if (this.tempKey) {
        this.authFlow.clearCredentials(this.tempKey);
      }
    });
  }

  /** The code must be typed: paste, drop, copy and cut are refused. */
  protected blockClipboard(event: Event): void {
    event.preventDefault();
    this.errorMessage.set('Copy-paste is not allowed. Please type the OTP.');
  }

  protected verify(): void {
    if (this.verifying()) {
      return;
    }
    if (this.otpExpired()) {
      this.errorMessage.set('This OTP has expired. Please request a new one.');
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.verifying.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    const otp = this.form.getRawValue().otp;
    const email = this.email();

    if (this.verificationType === 'reset') {
      this.authFlow.checkOtp({ email, password: this.password, otp }).subscribe({
        next: (result) => {
          this.verifying.set(false);
          this.successMessage.set('OTP verified');
          this.finish(['/auth/reset-password', result.otpTicket ?? otp]);
        },
        error: (error: unknown) => this.fail(error, 'Invalid OTP. Please try again.'),
      });
      return;
    }

    this.authFlow
      .checkOtp({ email, password: this.password, otp })
      .pipe(
        switchMap((result) => {
          this.otpTicket = result.otpTicket ?? '';
          return this.authFlow.loginWithTicket({
            email,
            password: this.password,
            otpTicket: this.otpTicket,
            deviceId: this.authFlow.deviceId(),
          });
        }),
      )
      .subscribe({
        next: () => {
          this.verifying.set(false);
          this.successMessage.set('Login successful');
          this.finish([this.returnUrl()]);
        },
        error: (error: unknown) => {
          if (error instanceof ApiError && error.code === SESSION_ALREADY_ACTIVE) {
            this.verifying.set(false);
            this.activeSession.set(activeSessionFromError(error));
            this.switchOpen.set(true);
            return;
          }
          this.fail(error, 'Invalid OTP. Please try again.');
        },
      });
  }

  protected resend(): void {
    if (this.resending() || this.resendCountdown() > 0) {
      return;
    }
    this.resending.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    this.form.reset();
    this.otpTicket = '';
    const credentials = { email: this.email(), password: this.password };

    this.authFlow
      .resendOtpCount(credentials)
      .pipe(
        switchMap((count) => {
          if (count.allowed === false) {
            throw new ApiError(
              count.msg || 'Unable to resend OTP. Please try again later.',
              429,
              'RATE_LIMITED',
              'TOO_MANY_REQUESTS',
              null,
              null,
            );
          }
          return this.authFlow.sendOtp(credentials);
        }),
      )
      .subscribe({
        next: (result) => {
          this.resending.set(false);
          this.otpValidityMinutes = result.otpExpiryMinutes ?? this.otpValidityMinutes;
          this.successMessage.set(result.otpDelayed ? DELAYED_MESSAGE : 'OTP resent successfully');
          this.startResendCountdown();
          this.startExpiryCountdown();
        },
        error: (error: unknown) => {
          this.resending.set(false);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.errorMessage.set(
            apiErrorMessage(error, 'Failed to resend OTP. Please try again.'),
          );
        },
      });
  }

  /** Continue here: the other device is signed out. */
  protected confirmSwitch(): void {
    if (this.switching()) {
      return;
    }
    this.switching.set(true);
    this.errorMessage.set('');
    this.authFlow
      .loginWithTicket({
        email: this.email(),
        password: this.password,
        otpTicket: this.otpTicket,
        deviceId: this.authFlow.deviceId(),
        force: true,
      })
      .subscribe({
        next: () => {
          this.switching.set(false);
          this.switchOpen.set(false);
          this.successMessage.set('Switched to this device successfully');
          this.finish([this.returnUrl()], 800);
        },
        error: (error: unknown) => {
          this.switching.set(false);
          this.switchOpen.set(false);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.errorMessage.set(
            apiErrorMessage(error, 'Failed to switch device. Please try again.'),
          );
        },
      });
  }

  /** Keep the other device signed in and go back to the login page. */
  protected cancelSwitch(): void {
    this.switchOpen.set(false);
    this.activeSession.set(null);
    this.otpTicket = '';
    void this.router.navigate(['/auth/login']);
  }

  private fail(error: unknown, fallback: string): void {
    this.verifying.set(false);
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.errorMessage.set(apiErrorMessage(error, fallback));
  }

  /** Short pause so the success line is seen, then leave the page. */
  private finish(commands: string[], delayMs = 1000): void {
    if (this.tempKey) {
      this.authFlow.clearCredentials(this.tempKey);
    }
    this.stopTimers();
    const timer = setTimeout(() => void this.router.navigate(commands), delayMs);
    this.destroyRef.onDestroy(() => clearTimeout(timer));
  }

  private startResendCountdown(): void {
    if (this.resendTimer) {
      clearInterval(this.resendTimer);
    }
    this.resendCountdown.set(RESEND_COOLDOWN_SECONDS);
    this.resendTimer = setInterval(() => {
      this.resendCountdown.update((seconds) => Math.max(0, seconds - 1));
      if (this.resendCountdown() === 0 && this.resendTimer) {
        clearInterval(this.resendTimer);
        this.resendTimer = null;
      }
    }, 1000);
  }

  private startExpiryCountdown(): void {
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
    }
    this.otpExpired.set(false);
    this.expirySeconds.set(this.otpValidityMinutes * 60);
    this.expiryTimer = setInterval(() => {
      this.expirySeconds.update((seconds) => Math.max(0, seconds - 1));
      if (this.expirySeconds() === 0) {
        this.otpExpired.set(true);
        if (this.expiryTimer) {
          clearInterval(this.expiryTimer);
          this.expiryTimer = null;
        }
      }
    }, 1000);
  }

  private stopTimers(): void {
    if (this.resendTimer) {
      clearInterval(this.resendTimer);
      this.resendTimer = null;
    }
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }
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
