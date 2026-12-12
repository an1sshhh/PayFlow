import { HttpContextToken } from '@angular/common/http';

/**
 * Per-request switches read by AuthInterceptor. Set them through the `options` argument of
 * the ApiService methods, never directly.
 */

/** Do not attach the bearer token (login, register, refresh). */
export const SKIP_AUTH = new HttpContextToken<boolean>(() => false);

/** Do not try to refresh the session when this request answers 401. */
export const SKIP_AUTH_REFRESH = new HttpContextToken<boolean>(() => false);

/** The caller shows the error itself (inline banner, form errors): no snackbar. */
export const SKIP_ERROR_TOAST = new HttpContextToken<boolean>(() => false);

/** Do not send the admin's selected merchant (X-Merchant-Id) with this request. */
export const SKIP_MERCHANT_SCOPE = new HttpContextToken<boolean>(() => false);
