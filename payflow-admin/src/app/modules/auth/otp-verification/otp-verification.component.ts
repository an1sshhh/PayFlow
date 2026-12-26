import { Component, OnInit, OnDestroy, Inject, PLATFORM_ID, ChangeDetectorRef, ElementRef, viewChildren } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { isPlatformBrowser } from '@angular/common';
import { AuthService, ActiveSessionInfo } from '../../../shared/services/auth.service';
import { TempDataService } from '../../../shared/services/temp-data.service';
import { environment } from '../../../../environments/environment';
import { BackendService } from '../../../shared/services/backend.service';
import { AuthShowcaseComponent } from '../shared/auth-showcase.component';
import *as  data from "../../../../version.json";
@Component({
  selector: 'app-otp-verification',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AuthShowcaseComponent
],
  templateUrl: './otp-verification.component.html',
  styleUrls: ['../shared/auth-shell.scss', './otp-verification.component.scss']
})
export class OtpVerificationComponent implements OnInit, OnDestroy {
  otpForm: FormGroup;
  loginForm: FormGroup;
  isLoading = false;
  errorMessage = '';
  successMessage = '';
  email = '';
  password = '';
  tempKey = ''; // Store tempKey for later use
  verificationType = 'login'; // 'login' or 'reset'
  resendingOtp = false;
  countdown = 0;
  countdownInterval: any;
  API_URL = environment.apiUrl;

  // Shown when the backend reports the account is already logged in elsewhere.
  showSwitchDialog = false;
  switchInProgress = false;
  // Details of the session already active on another device.
  activeSession: ActiveSessionInfo | null = null;

  private readonly isBrowser: boolean;
  version = (data as any).version;

  readonly otpLength = 6;
  /** OTP lifetime from the server's sign-in response (config `otp_expiry`); 5 if not sent. */
  otpValidityMinutes = 5;
  /** Seconds left before the current code expires (live countdown on the page). */
  expirySeconds = 0;
  otpExpired = false;
  private expiryInterval: any = null;
  /** Shown when the email service was slow to confirm the code was sent. */
  readonly delayedMessage = 'Your code is taking longer than usual to arrive. It can take a minute; please also check your spam folder.';
  otpDigits: string[] = Array(this.otpLength).fill('');
  revealedIndex: number | null = null;
  private revealTimer: any = null;

  // ── Animated verification (boxes -> petal spinner -> badge, or back to boxes) ──
  /**
   * entry     typing the code ("Check your email")
   * checking  boxes fill, lift and fold into a spinning ring of petals
   * error     petals fall back into boxes, digits drop out ("Let's try again")
   * verified  petals close into a flower that becomes a tick badge
   */
  phase: 'entry' | 'checking' | 'error' | 'verified' = 'entry';
  /** Digits are dropping out of the boxes after a wrong code. */
  otpDropping = false;
  /** Box that has focus: drives the active-box highlight. */
  activeIndex: number | null = null;
  /** The petal fold takes ~0.6 s; a faster answer waits so the animation can finish. */
  private readonly minCheckingMs = 900;
  /** Long enough for the flower to become the tick badge before the page changes. */
  private readonly verifiedHoldMs = 1300;
  private phaseTimers: ReturnType<typeof setTimeout>[] = [];

  get otpTitle(): string {
    switch (this.phase) {
      case 'checking': return 'Checking your code';
      case 'error': return 'Let\u2019s try again';
      case 'verified': return 'You\u2019re verified';
      default: return 'Check your email';
    }
  }

  private later(fn: () => void, ms: number): void {
    const id = setTimeout(() => {
      this.phaseTimers = this.phaseTimers.filter((t) => t !== id);
      fn();
      this.cd.detectChanges();
    }, ms);
    this.phaseTimers.push(id);
  }
  readonly otpInputs = viewChildren<ElementRef<HTMLInputElement>>('otpInput');

  constructor(
    private readonly fb: FormBuilder,
    private readonly authService: AuthService,
    private readonly router: Router,
    private readonly route: ActivatedRoute,
    private readonly cd: ChangeDetectorRef,
    private readonly tempDataService: TempDataService,
    private readonly backendService: BackendService,
    @Inject(PLATFORM_ID) platformId: Object
  ) {
    this.isBrowser = isPlatformBrowser(platformId);
    this.otpForm = this.fb.group({
      otp: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]]
    });
    this.loginForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(12)]]
    });
  }

  ngOnInit(): void {
    console.log('Version:', this.version);
    // Get data from navigation state instead of query params
    const navigation = this.router.getCurrentNavigation();
    const state = navigation?.extras?.state || (this.isBrowser && window.history.state);

    if (state && state['email']) {
      this.email = state['email'] || '';
      this.verificationType = state['type'] || 'login';
      this.tempKey = state['tempKey'] || '';
      this.otpValidityMinutes = Number(state['otpExpiryMinutes']) || 5;
      if (state['otpDelayed']) {
        this.successMessage = this.delayedMessage;
      }

      // Get password from temp data service (peek, don't clear yet)
      if (this.tempKey) {
        const tempData = this.tempDataService.peekData(this.tempKey);
        this.password = tempData?.password || '';
      }
      this.loginForm.patchValue({
        email: this.email, password: this.password
      });
      if (!this.email || !this.password) {
        this.router.navigate(['/auth/login']);
      }
      if (this.isBrowser) {
        this.startCountdown();
        this.startExpiryCountdown();
      }
    } else {
      // If no state data, redirect to login
      this.router.navigate(['/auth/login']);
    }
  }

  ngOnDestroy(): void {
    if (this.isBrowser && this.countdownInterval) {
      clearInterval(this.countdownInterval);
    }
    if (this.expiryInterval) {
      clearInterval(this.expiryInterval);
    }
    // A verified-but-unused ticket must not outlive this page.
    this.authService.clearVerifiedTicket();
    if (this.revealTimer) {
      clearTimeout(this.revealTimer);
    }
    this.phaseTimers.forEach(clearTimeout);
    this.phaseTimers = [];
    // Clear temp data when component is destroyed
    if (this.tempKey) {
      this.tempDataService.clearData(this.tempKey);
    }
  }

  get otp() {
    return this.otpForm.get('otp');
  }

  /** Sync the 6 single-digit boxes back into the reactive `otp` control. */
  private syncOtpValue(): void {
    this.otp?.setValue(this.otpDigits.join(''));
    this.errorMessage = '';
  }

  private focusBox(index: number): void {
    const input = this.otpInputs()?.at(index)?.nativeElement;
    if (input) {
      input.focus();
      input.select();
    }
  }

  onOtpInput(event: Event, index: number): void {
    if (this.phase === 'checking' || this.phase === 'verified' || this.otpDropping) return;
    const target = event.target as HTMLInputElement;
    // Keep only the last typed digit; strip everything else.
    const digit = target.value.replace(/\D+/g, '').slice(-1);
    target.value = digit;
    this.otpDigits[index] = digit;
    this.syncOtpValue();

    if (digit) {
      this.revealBriefly(index);
      if (index < this.otpLength - 1) {
        this.focusBox(index + 1);
      } else if (this.otpDigits.every(Boolean) && !this.isLoading && !this.otpExpired) {
        // Last digit in: verify straight away.
        this.onVerifyOtp();
      }
    }
  }

  onOtpFocus(index: number): void {
    this.activeIndex = index;
  }

  onOtpBlur(): void {
    this.activeIndex = null;
    this.otp?.markAsTouched();
  }

  /** Wrong code: petals unfold back into boxes, the digits drop out one by one, then the boxes clear. */
  private rejectOtp(): void {
    this.phase = 'error';
    this.otpDropping = true;
    this.later(() => {
      this.otpDropping = false;
      this.otpForm.patchValue({ otp: '' });
      this.otp?.markAsUntouched(); // the subtitle explains it; no "OTP is required" as well
      this.resetOtpBoxes();
    }, 1100);
  }

  /** Correct code: show the badge, hold it for a moment, then navigate. */
  private showVerified(navigate: () => void): void {
    this.phase = 'verified';
    this.activeIndex = null;
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.later(navigate, this.verifiedHoldMs);
  }

  /** Show the just-typed digit for a moment, then mask it again. */
  private revealBriefly(index: number): void {
    if (!this.isBrowser) return;
    this.revealedIndex = index;
    if (this.revealTimer) {
      clearTimeout(this.revealTimer);
    }
    this.revealTimer = setTimeout(() => {
      this.revealedIndex = null;
      this.cd.detectChanges();
    }, 500);
  }

  onOtpKeydown(event: KeyboardEvent, index: number): void {
    if (event.key === 'Backspace') {
      if (!this.otpDigits[index] && index > 0) {
        // Empty box: step back and clear the previous one.
        event.preventDefault();
        this.otpDigits[index - 1] = '';
        this.syncOtpValue();
        this.focusBox(index - 1);
      }
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      this.focusBox(index - 1);
    } else if (event.key === 'ArrowRight' && index < this.otpLength - 1) {
      event.preventDefault();
      this.focusBox(index + 1);
    }
  }

  /** Pasting / dropping into the OTP boxes is not allowed — the code must be typed. */
  blockOtpClipboard(event: Event): void {
    event.preventDefault();
    this.errorMessage = 'Copy-paste is not allowed. Please type the OTP.';
    this.cd.detectChanges();
  }

  /** Email shown on the page with the local part masked, e.g. "sa****e@vernost.com". */
  get maskedEmail(): string {
    const email = this.email || '';
    const at = email.lastIndexOf('@');
    if (at <= 0) return email ? '****' : '';
    const local = email.slice(0, at);
    const domain = email.slice(at);
    if (local.length <= 2) {
      return `${local[0]}${'*'.repeat(Math.max(local.length - 1, 1))}${domain}`;
    }
    const visibleStart = local.length <= 4 ? 1 : 2;
    const masked = '*'.repeat(Math.max(local.length - visibleStart - 1, 1));
    return `${local.slice(0, visibleStart)}${masked}${local.slice(-1)}${domain}`;
  }

  private resetOtpBoxes(): void {
    this.otpDigits = Array(this.otpLength).fill('');
    this.otpInputs()?.forEach(ref => (ref.nativeElement.value = ''));
    this.focusBox(0);
  }

  onVerifyOtp(): void {
    if (this.phase === 'checking' || this.phase === 'verified') return;
    if (this.otpExpired) {
      this.errorMessage = 'This OTP has expired. Please request a new one.';
      return;
    }
    if (this.otpForm.valid) {
      this.isLoading = true;
      this.errorMessage = '';
      this.successMessage = '';
      this.phase = 'checking';
      this.activeIndex = null;
      (document.activeElement as HTMLElement | null)?.blur?.();
      const startedAt = Date.now();
      // Let the boxes finish folding into the spinner before showing the answer.
      const settle = (fn: () => void) => this.later(fn, Math.max(0, this.minCheckingMs - (Date.now() - startedAt)));

      const otpData = {
        email: this.email,
        password: this.password,
        otp: this.otpForm.value.otp,
        model: "otp_store"
      };

      this.authService.verifyOtp(otpData).subscribe({
        next: (response) => settle(() => {
          this.isLoading = false;

          // Account already has an active session on another device. Ask the
          // user whether to switch instead of logging them in immediately.
          if (response.code === 'SESSION_ALREADY_ACTIVE') {
            this.activeSession = response.activeSession || null;
            this.phase = 'entry';
            this.showSwitchDialog = true;
            this.errorMessage = '';
            this.successMessage = '';
            this.cd.detectChanges();
            return;
          }

          this.successMessage = response.message;

          // Clear temp data after successful verification
          if (this.tempKey) {
            this.tempDataService.clearData(this.tempKey);
          }

          // Hold on the verified badge (replaces the old fixed 1 s delay), then move on.
          if (this.verificationType === 'reset') {
            const otp = this.otpForm.value.otp;
            this.showVerified(() => this.router.navigate(['/auth/reset-password'], {
              queryParams: { email: this.email, otp }
            }));
          } else {
            this.showVerified(() => this.router.navigate(['/dashboard']));
          }
        }),
        error: (error) => settle(() => {
          this.isLoading = false;
          this.errorMessage = error.message || 'That code isn\u2019t right.';
          this.rejectOtp();
        })
      });
    } else {
      this.markFormGroupTouched();
    }
  }

  onResendOtp(): void {
    if (this.resendingOtp || this.countdown > 0) return;

    this.resendingOtp = true;
    this.errorMessage = '';
    this.successMessage = '';

    // Clear the OTP input field
    this.phase = 'entry';
    this.otpForm.reset();
    this.otpForm.patchValue({ otp: '' });
    this.resetOtpBoxes();
    // A new code replaces the old one; any ticket from the old one is moot.
    this.authService.clearVerifiedTicket();

    this.backendService.checkResendOTP(this.loginForm.value.email, this.loginForm.value.password).subscribe({
      next: (response: any) => {

        // Check if status is true - proceed with resend OTP
        if (response.status === true) {
          this.authService.login(this.loginForm.value).subscribe({
            next: (res) => {
              this.isLoading = false;
              this.resendingOtp = false;
              this.otpValidityMinutes = Number(res?.data?.otpExpiryMinutes) || this.otpValidityMinutes;
              this.successMessage = res?.data?.otpDelayed ? this.delayedMessage : 'OTP resent successfully';
              this.startCountdown();
              this.startExpiryCountdown();
              this.cd.detectChanges();
            },
            error: (error) => {
              this.resendingOtp = false;
              this.errorMessage = error.message || 'Failed to resend OTP. Please try again.';
              this.cd.detectChanges();
            }
          });
        } else {
          // Check if limit exceeded
          if (response.msg) {
            this.errorMessage = response.msg;
          } else {
            this.errorMessage = response.msg || 'Unable to resend OTP. Please try again later.';
          }
          this.resendingOtp = false;
          this.cd.detectChanges();
        }
      },
      error: (error) => {
        this.resendingOtp = false;
        this.errorMessage = error.message || 'Failed to check resend limit. Please try again.';
        this.cd.detectChanges();
      }
    });
  }

  /** User chose to switch: revoke the other device and log in here. */
  onConfirmSwitch(): void {
    if (this.switchInProgress) return;
    this.switchInProgress = true;
    this.errorMessage = '';
    this.cd.detectChanges();

    this.authService.confirmSessionSwitch().subscribe({
      next: () => {
        this.switchInProgress = false;
        this.showSwitchDialog = false;
        this.successMessage = 'Switched to this device successfully';

        // Clear temp data after successful switch
        if (this.tempKey) {
          this.tempDataService.clearData(this.tempKey);
        }
        this.cd.detectChanges();

        this.showVerified(() => this.router.navigate(['/dashboard']));
      },
      error: (error) => {
        this.switchInProgress = false;
        this.showSwitchDialog = false;
        this.errorMessage = error.message || 'Failed to switch device. Please try again.';
        this.cd.detectChanges();
      }
    });
  }

  /** User declined: keep the other device active, return to login. */
  onCancelSwitch(): void {
    this.authService.cancelSessionSwitch();
    this.showSwitchDialog = false;
    this.cd.detectChanges();
    this.router.navigate(['/auth/login']);
  }

  /** Human-friendly device label, e.g. "Windows PC" or "iPhone". */
  get sessionDevice(): string {
    const os = this.activeSession?.os;
    const device = this.activeSession?.device;
    const known = (v?: string) => !!v && v !== 'Unknown' && v.trim() !== '';

    if (known(os) && known(device) && device !== 'Desktop' && device !== 'Other') {
      return `${device} (${os})`;
    }
    if (known(os)) {
      return `${os} PC`;
    }
    if (known(device)) {
      return device as string;
    }
    return 'Unknown device';
  }

  get sessionBrowser(): string {
    const browser = this.activeSession?.browser;
    return browser && browser !== 'Unknown' ? browser : 'Unknown';
  }

  /** Full IP address of the existing session (IPv4-mapped IPv6 prefix stripped). */
  get sessionMaskedIp(): string {
    const ip = this.activeSession?.ipAddress;
    if (!ip || ip === 'Unknown') return '';
    return ip.replace(/^::ffff:/i, '');
  }

  /** Format last activity as a readable local timestamp. */
  get sessionLastActive(): string {
    const ts = this.activeSession?.loginAt || this.activeSession?.lastActivity;
    if (!ts) return '';
    const date = new Date(ts);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  onLogoError(event: any) {
    event.target.src = '/assets/images/vepaylogo.svg';
  }
  onBackToLogin(): void {
    this.router.navigate(['/auth/login']);
  }

  private startCountdown(): void {
    if (!this.isBrowser) return;

    this.countdown = 10;
    this.countdownInterval = setInterval(() => {
      this.countdown--;
      this.cd.detectChanges();
      if (this.countdown <= 0) {
        clearInterval(this.countdownInterval);
      }
    }, 1000);
  }

  /** "4:59" style label for the time left on the current code. */
  get expiryLabel(): string {
    const m = Math.floor(this.expirySeconds / 60);
    const s = this.expirySeconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  /** Count down the current code's lifetime so the user knows when it expires. */
  private startExpiryCountdown(): void {
    if (!this.isBrowser) return;
    if (this.expiryInterval) {
      clearInterval(this.expiryInterval);
    }
    this.otpExpired = false;
    this.expirySeconds = this.otpValidityMinutes * 60;
    this.expiryInterval = setInterval(() => {
      this.expirySeconds = Math.max(0, this.expirySeconds - 1);
      if (this.expirySeconds === 0) {
        this.otpExpired = true;
        clearInterval(this.expiryInterval);
        this.expiryInterval = null;
      }
      this.cd.detectChanges();
    }, 1000);
  }

  private markFormGroupTouched(): void {
    Object.keys(this.otpForm.controls).forEach(key => {
      this.otpForm.get(key)?.markAsTouched();
    });
  }

  getOtpErrorMessage(): string {
    if (this.otp?.hasError('required') && this.otp?.touched) {
      return 'OTP is required';
    }
    if (this.otp?.hasError('pattern') && this.otp?.touched) {
      return 'OTP must be 6 digits';
    }
    return '';
  }
}