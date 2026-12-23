/**
 * Types of the public auth flows (forgot password, OTP sign-in step, reset links).
 * These endpoints are planned in the PayFlow API; the pages show the api-pending banner
 * until they are served.
 */

/** How the OTP page was reached. */
export type OtpVerificationType = 'login' | 'reset';

/** Router navigation state handed to /auth/otp-verification. */
export interface OtpNavigationState {
  email: string;
  type: OtpVerificationType;
  /** Key of the credentials held in memory by AuthFlowService (never in the URL or history). */
  tempKey: string;
  otpExpiryMinutes?: number;
  otpDelayed?: boolean;
}

/** Credentials kept in memory between the login page and the OTP page. */
export interface PendingCredentials {
  email: string;
  password: string;
}

/** `POST base/sendOTPVerify`: checks the password and emails a one-time code. */
export interface SendOtpRequest {
  email: string;
  password: string;
  deviceId: string;
}

export interface SendOtpResult {
  otpExpiryMinutes?: number;
  otpDelayed?: boolean;
}

/** `POST base/checkotp`. */
export interface CheckOtpRequest {
  email: string;
  password: string;
  otp: string;
}

export interface CheckOtpResult {
  /** One-time proof that the code was verified; sent with the sign-in. */
  otpTicket?: string;
}

/** `POST base/resendOtpCount`: whether another code may be sent. */
export interface ResendOtpCountRequest {
  email: string;
  password: string;
}

export interface ResendOtpCountResult {
  allowed?: boolean;
  msg?: string;
}

/** Details of a session that is already active on another device. */
export interface ActiveSessionInfo {
  device?: string;
  os?: string;
  browser?: string;
  ipAddress?: string;
  loginAt?: string | null;
  lastActivity?: string | null;
}

/** Error code the API answers when the account is signed in elsewhere. */
export const SESSION_ALREADY_ACTIVE = 'SESSION_ALREADY_ACTIVE';

/** Error code the API answers on `auth/login` when an emailed code must be entered first. */
export const OTP_REQUIRED = 'OTP_REQUIRED';

/** Sign-in body sent after the OTP step (the API's LoginRequest plus the ticket). */
export interface OtpLoginRequest {
  email: string;
  password: string;
  otpTicket: string;
  deviceId: string;
  /** Sign out the other device and continue here. */
  force?: boolean;
}

/** `POST auth/user/reset/:email`. */
export interface ForgotPasswordResult {
  message: string;
}

/** `POST auth/update/forgotpassword` and `POST auth/update/merchantpassword`. */
export interface LinkPasswordRequest {
  id: string;
  password: string;
  confirmpassword: string;
}

/** `GET auth/update/merchantpassword/verify/:id`. */
export interface LinkVerifyResult {
  valid: boolean;
}
