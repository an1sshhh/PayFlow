import { ApiError } from '../services/api.service';

/**
 * Pages ported from the reference panel whose API is not built yet.
 *
 * Their services call the planned endpoint with `{ skipErrorToast: true }`. The API answers an
 * endpoint it does not serve with `404 ROUTE_NOT_FOUND`; the page then shows
 * `<pf-api-pending-banner />` instead of an error toast. Any other error is still the page's to
 * report (`toaster.error(error.message)`). Once the endpoint exists the page works unchanged.
 *
 *   error: (error: unknown) => {
 *     if (isApiPending(error)) { this.apiPending.set(true); return; }
 *     this.toaster.error(apiErrorMessage(error));
 *   }
 */

export const API_PENDING_CODE = 'ROUTE_NOT_FOUND';
export const API_PENDING_TITLE = 'Not connected yet';
export const API_PENDING_MESSAGE =
  'This page is ready, but the PayFlow API does not serve its data yet. Actions on this page are saved once the API is available.';

/** True when the API does not serve the requested endpoint (yet). */
export function isApiPending(error: unknown): boolean {
  return error instanceof ApiError && error.code === API_PENDING_CODE;
}

/** A message safe to show for any error an ApiService call failed with. */
export function apiErrorMessage(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (error instanceof ApiError || error instanceof Error) {
    return error.message || fallback;
  }
  return fallback;
}
