import { ApiError } from '../../../shared/services/api.service';

/** Sign-in failure as shown under the form. */
export function loginErrorMessage(error: ApiError): string {
  if (error.status === 401 || error.code === 'INVALID_CREDENTIALS') {
    return 'Invalid email or password.';
  }
  if (error.status === 429) {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (
    error.status === 403 &&
    (error.code === 'USER_DISABLED' || error.code === 'MERCHANT_SUSPENDED') &&
    error.message
  ) {
    return error.message;
  }
  return 'Login failed. Please try again.';
}

export const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Please log in again.';
export const ACCESS_DENIED_MESSAGE =
  "You don't have permission to access that page. Please contact your administrator.";
export const PASSWORD_CHANGED_MESSAGE =
  'Your password has been changed successfully. Please login with your new password.';
export const ACCESS_DISABLED_MESSAGE =
  'Your access has been disabled. Contact your account owner or PayFlow support.';

/** How long the session-expired line stays visible. */
export const SESSION_EXPIRED_VISIBLE_MS = 3000;
