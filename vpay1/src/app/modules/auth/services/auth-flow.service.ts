import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { AuthSession } from '../../../shared/models/auth.model';
import { ApiResponse } from '../../../shared/models/common.model';
import { ApiError, ApiRequestOptions, ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { StorageService } from '../../../shared/services/storage.service';
import {
  ActiveSessionInfo,
  CheckOtpRequest,
  CheckOtpResult,
  ForgotPasswordResult,
  LinkPasswordRequest,
  LinkVerifyResult,
  OTP_REQUIRED,
  OtpLoginRequest,
  PendingCredentials,
  ResendOtpCountRequest,
  ResendOtpCountResult,
  SendOtpResult,
} from '../auth.models';

/** Public endpoints: no bearer token, no session refresh, the page renders its own errors. */
const PUBLIC: ApiRequestOptions = {
  skipAuth: true,
  skipAuthRefresh: true,
  skipErrorToast: true,
  skipMerchantScope: true,
};

const DEVICE_ID_KEY = 'device_id';

/** Browser storage keys of the one-time links already opened or used on this device. */
export const LINK_STORAGE = {
  resetUsed: 'used_reset_links',
  resetAccessed: 'accessed_reset_links',
  merchantUsed: 'used_merchant_password_links',
  merchantAccessed: 'accessed_merchant_password_links',
} as const;

export type LinkStorageKey = (typeof LINK_STORAGE)[keyof typeof LINK_STORAGE];

export const FORGOT_PASSWORD_GENERIC_MESSAGE =
  'If the account exists, password reset instructions have been sent to the registered email address.';

/** Default lifetime of an emailed code when the API does not say. */
export const DEFAULT_OTP_MINUTES = 5;

/** Seconds before another code may be requested. */
export const RESEND_COOLDOWN_SECONDS = 10;

export const OTP_LENGTH = 6;

/** The new-password rule of the reset links: 12-16 characters, upper, lower, digit, special. */
export const LINK_PASSWORD_PATTERN =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{12,16}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

/** A `status: false` envelope answered with HTTP 200 is a failure too. */
function unwrap<T>(fallback: string) {
  return map((response: ApiResponse<T>) => {
    if (response.status === false) {
      throw new ApiError(response.message || fallback, 400, 'BAD_REQUEST', 'BAD_REQUEST', null, null);
    }
    return response;
  });
}

/**
 * API calls and helpers of the public auth pages: forgot password, the emailed-code step of
 * sign-in, the active-session switch, and the one-time password links.
 */
@Injectable({ providedIn: 'root' })
export class AuthFlowService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly storage = inject(StorageService);

  /** Credentials between the login page and the OTP page; memory only, never persisted. */
  private readonly pending = new Map<string, PendingCredentials>();

  // ── Device and pending credentials ───────────────────────────────────────

  /** Stable id of this browser, so the API can tell a new device from a known one. */
  deviceId(): string {
    const stored = this.storage.get<string>(DEVICE_ID_KEY);
    if (stored) {
      return stored;
    }
    const id = crypto.randomUUID();
    this.storage.set(DEVICE_ID_KEY, id);
    return id;
  }

  holdCredentials(credentials: PendingCredentials): string {
    const key = `login_${Date.now()}_${crypto.randomUUID()}`;
    this.pending.set(key, credentials);
    return key;
  }

  peekCredentials(key: string): PendingCredentials | null {
    return this.pending.get(key) ?? null;
  }

  clearCredentials(key: string): void {
    this.pending.delete(key);
  }

  // ── OTP sign-in ──────────────────────────────────────────────────────────

  /** `POST base/sendOTPVerify`: checks the password and emails a fresh code. */
  sendOtp(credentials: PendingCredentials): Observable<SendOtpResult> {
    return this.api
      .post<SendOtpResult | null>(
        'base/sendOTPVerify',
        { email: credentials.email, password: credentials.password, deviceId: this.deviceId() },
        PUBLIC,
      )
      .pipe(
        unwrap<SendOtpResult | null>('Failed to send the code. Please try again.'),
        map((response) => response.data ?? {}),
      );
  }

  /** `POST base/checkotp`: verifies the typed code and returns a one-time ticket. */
  checkOtp(request: CheckOtpRequest): Observable<CheckOtpResult> {
    return this.api
      .post<CheckOtpResult | null>('base/checkotp', request, PUBLIC)
      .pipe(
        unwrap<CheckOtpResult | null>('Invalid OTP. Please try again.'),
        map((response) => response.data ?? {}),
      );
  }

  /** `POST base/resendOtpCount`: whether another code may be sent now. */
  resendOtpCount(request: ResendOtpCountRequest): Observable<ResendOtpCountResult> {
    return this.api
      .post<ResendOtpCountResult | null>('base/resendOtpCount', request, PUBLIC)
      .pipe(
        unwrap<ResendOtpCountResult | null>('Unable to resend OTP. Please try again later.'),
        map((response) => response.data ?? {}),
      );
  }

  /** Signs in with the verified ticket (`force` signs the other device out). */
  loginWithTicket(request: OtpLoginRequest): Observable<AuthSession> {
    return this.auth.login(request);
  }

  // ── Forgot password and one-time links ───────────────────────────────────

  /** `POST auth/user/reset/:email`. Always answers the same message (no account enumeration). */
  forgotPassword(email: string): Observable<ForgotPasswordResult> {
    return this.api
      .post<null>(`auth/user/reset/${encodeURIComponent(email)}`, {}, PUBLIC)
      .pipe(
        unwrap<null>('Failed to send reset instructions. Please try again.'),
        map((response) => ({ message: response.message || FORGOT_PASSWORD_GENERIC_MESSAGE })),
      );
  }

  /** `POST auth/update/forgotpassword`. */
  resetForgotPassword(body: LinkPasswordRequest): Observable<string> {
    return this.api
      .post<null>('auth/update/forgotpassword', body, PUBLIC)
      .pipe(
        unwrap<null>('Password reset failed. Please try again.'),
        map((response) => response.message || 'Password reset successful'),
      );
  }

  /** `GET auth/update/merchantpassword/verify/:id`: the link is valid, unexpired and unused. */
  verifyMerchantLink(id: string): Observable<LinkVerifyResult> {
    return this.api
      .get<LinkVerifyResult | null>(
        `auth/update/merchantpassword/verify/${encodeURIComponent(id)}`,
        null,
        PUBLIC,
      )
      .pipe(map((response) => ({ valid: response.status !== false && response.data?.valid !== false })));
  }

  /** `POST auth/update/merchantpassword`. */
  changeMerchantPassword(body: LinkPasswordRequest): Observable<string> {
    return this.api
      .post<null>('auth/update/merchantpassword', body, PUBLIC)
      .pipe(
        unwrap<null>('Password reset failed. Please try again.'),
        map((response) => response.message || 'Password reset successful'),
      );
  }

  isLinkMarked(key: LinkStorageKey, id: string): boolean {
    return this.linkList(key).includes(id);
  }

  markLink(key: LinkStorageKey, id: string): void {
    const links = this.linkList(key);
    if (!links.includes(id)) {
      this.storage.set(key, [...links, id]);
    }
  }

  private linkList(key: LinkStorageKey): string[] {
    const stored = this.storage.get<unknown>(key);
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
  }
}

// ── Pure helpers (used by the pages, kept here with the rest of the logic) ──

/** The login API asks for the emailed code: `{ code: OTP_REQUIRED, details: { otpExpiryMinutes, otpDelayed } }`. */
export function otpRequiredDetails(
  error: unknown,
): { otpExpiryMinutes?: number; otpDelayed?: boolean } | null {
  if (!(error instanceof ApiError) || error.code !== OTP_REQUIRED) {
    return null;
  }
  const details = error.details ?? {};
  return {
    otpExpiryMinutes: asNumber(details['otpExpiryMinutes']),
    otpDelayed: details['otpDelayed'] === true,
  };
}

/** "You have N attempts remaining" when the API reports it with a failed sign-in. */
export function remainingAttemptsNote(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return '';
  }
  const remaining = asNumber(error.details?.['remainingAttempts']);
  if (remaining === undefined) {
    return '';
  }
  return `You have ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before account lock.`;
}

/** The other device's session when the API refuses with SESSION_ALREADY_ACTIVE. */
export function activeSessionFromError(error: unknown): ActiveSessionInfo | null {
  if (!(error instanceof ApiError) || !isRecord(error.details)) {
    return null;
  }
  const session = error.details['activeSession'];
  if (!isRecord(session)) {
    return {};
  }
  return {
    device: asString(session['device']),
    os: asString(session['os']),
    browser: asString(session['browser']),
    ipAddress: asString(session['ipAddress']),
    loginAt: asString(session['loginAt']) ?? null,
    lastActivity: asString(session['lastActivity']) ?? null,
  };
}

/** Email with the local part masked, e.g. "op****s@example.com". */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) {
    return email ? '****' : '';
  }
  const local = email.slice(0, at);
  const domain = email.slice(at);
  if (local.length <= 2) {
    return `${local[0]}${'*'.repeat(Math.max(local.length - 1, 1))}${domain}`;
  }
  const visibleStart = local.length <= 4 ? 1 : 2;
  const masked = '*'.repeat(Math.max(local.length - visibleStart - 1, 1));
  return `${local.slice(0, visibleStart)}${masked}${local.slice(-1)}${domain}`;
}

/** "4:59" for the time left on the current code. */
export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

const known = (value?: string): value is string =>
  !!value && value !== 'Unknown' && value.trim() !== '';

/** Device label, e.g. "Windows PC" or "iPhone (iOS)". */
export function sessionDeviceLabel(session: ActiveSessionInfo): string {
  const { os, device } = session;
  if (known(os) && known(device) && device !== 'Desktop' && device !== 'Other') {
    return `${device} (${os})`;
  }
  if (known(os)) {
    return `${os} PC`;
  }
  return known(device) ? device : 'Unknown device';
}

export function sessionBrowserLabel(session: ActiveSessionInfo): string {
  return known(session.browser) ? session.browser : 'Unknown';
}

/** IP address without the IPv4-mapped IPv6 prefix. */
export function sessionIpLabel(session: ActiveSessionInfo): string {
  return known(session.ipAddress) ? session.ipAddress.replace(/^::ffff:/i, '') : '';
}

/** ISO timestamp of the other session's sign-in (or last activity). */
export function sessionLastActive(session: ActiveSessionInfo): string | null {
  const value = session.loginAt || session.lastActivity;
  if (!value || Number.isNaN(new Date(value).getTime())) {
    return null;
  }
  return value;
}
