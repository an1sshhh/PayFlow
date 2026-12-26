import {
  HttpErrorResponse,
  HttpEvent,
  HttpHandler,
  HttpInterceptor,
  HttpRequest,
} from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, throwError } from 'rxjs';
import { catchError, finalize, map, shareReplay, switchMap } from 'rxjs/operators';

import { environment } from '../../../environments/environment';
import { ApiService } from '../services/api.service';
import { AuthService } from '../services/auth.service';
import {
  SKIP_AUTH,
  SKIP_AUTH_REFRESH,
  SKIP_ERROR_TOAST,
  SKIP_MERCHANT_SCOPE,
} from '../services/http-context';
import { ToasterService } from '../services/toaster.service';
import { UserService } from '../services/user.service';

const MERCHANT_HEADER = 'X-Merchant-Id';
const REFRESHABLE_CODES = ['TOKEN_EXPIRED', 'INVALID_TOKEN'];

/**
 * Cross-cutting HTTP behaviour for every call to the PayFlow API:
 *  1. attaches `Authorization: Bearer <access token>`;
 *  2. sends the admin's selected merchant as `X-Merchant-Id`;
 *  3. on `401 TOKEN_EXPIRED / INVALID_TOKEN` refreshes the session once (shared by all
 *     requests in flight), retries the request, and signs out when the refresh fails;
 *  4. on `403 USER_DISABLED`, and for a merchant user on `403 MERCHANT_SUSPENDED`, signs out and
 *     shows the reason (for staff the latter is about the selected merchant, not their account);
 *  5. shows every other failure in the snackbar (unless the caller opted out).
 */
@Injectable()
export class AuthInterceptor implements HttpInterceptor {
  private refreshInFlight$: Observable<string> | null = null;

  constructor(
    private readonly auth: AuthService,
    private readonly userService: UserService,
    private readonly toaster: ToasterService,
    private readonly router: Router,
  ) {}

  intercept(request: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    if (!this.isApiRequest(request.url)) {
      return next.handle(request);
    }
    return next
      .handle(this.decorate(request, this.auth.getAccessToken()))
      .pipe(catchError((error: unknown) => this.handleError(error, request, next)));
  }

  private isApiRequest(url: string): boolean {
    return url.startsWith(environment.apiUrl);
  }

  private isAuthEndpoint(url: string): boolean {
    return url.startsWith(`${environment.apiUrl}/auth/`);
  }

  private decorate(
    request: HttpRequest<unknown>,
    accessToken: string | null,
  ): HttpRequest<unknown> {
    const headers: Record<string, string> = {};
    if (accessToken && !request.context.get(SKIP_AUTH)) {
      headers['Authorization'] = `Bearer ${accessToken}`;
    }
    const merchantId = this.userService.selectedMerchantId();
    if (
      merchantId &&
      this.userService.isStaff() &&
      !request.context.get(SKIP_MERCHANT_SCOPE) &&
      !this.isAuthEndpoint(request.url) &&
      !request.headers.has(MERCHANT_HEADER)
    ) {
      headers[MERCHANT_HEADER] = merchantId;
    }
    return Object.keys(headers).length > 0 ? request.clone({ setHeaders: headers }) : request;
  }

  private handleError(
    error: unknown,
    request: HttpRequest<unknown>,
    next: HttpHandler,
  ): Observable<HttpEvent<unknown>> {
    if (!(error instanceof HttpErrorResponse)) {
      return throwError(() => error);
    }
    const apiError = ApiService.toApiError(error);

    if (
      apiError.status === 401 &&
      REFRESHABLE_CODES.includes(apiError.code) &&
      !request.context.get(SKIP_AUTH_REFRESH) &&
      this.auth.getRefreshToken()
    ) {
      return this.refreshAccessToken().pipe(
        catchError((refreshError: unknown) => {
          this.endSession('expired', 'Your session has expired. Please sign in again.');
          return throwError(() => refreshError);
        }),
        switchMap((accessToken) =>
          next.handle(this.decorate(request, accessToken)).pipe(
            catchError((retryError: unknown) => {
              this.announce(retryError, request);
              return throwError(() => retryError);
            }),
          ),
        ),
      );
    }

    if (
      apiError.status === 401 &&
      !request.context.get(SKIP_AUTH_REFRESH) &&
      !request.context.get(SKIP_AUTH)
    ) {
      // No usable session and nothing to refresh it with.
      if (apiError.code !== 'INVALID_CREDENTIALS') {
        this.endSession('expired', 'Your session has expired. Please sign in again.');
        return throwError(() => error);
      }
    }

    if (
      apiError.status === 403 &&
      this.isAccountBlocked(apiError.code) &&
      !request.context.get(SKIP_AUTH)
    ) {
      this.endSession('disabled', apiError.message);
      return throwError(() => error);
    }

    if (
      apiError.code === 'MERCHANT_NOT_FOUND' &&
      this.userService.selectedMerchantId() &&
      !request.url.startsWith(`${environment.apiUrl}/merchants`)
    ) {
      // The remembered merchant selection points at a merchant that no longer exists.
      this.userService.selectMerchant(null);
    }

    this.announce(error, request);
    return throwError(() => error);
  }

  private isAccountBlocked(code: string): boolean {
    return (
      code === 'USER_DISABLED' || (code === 'MERCHANT_SUSPENDED' && !this.userService.isStaff())
    );
  }

  /** One refresh call shared by every request that failed while the token was expired. */
  private refreshAccessToken(): Observable<string> {
    if (!this.refreshInFlight$) {
      this.refreshInFlight$ = this.auth.refreshSession().pipe(
        map((session) => session.tokens.accessToken),
        finalize(() => {
          this.refreshInFlight$ = null;
        }),
        shareReplay(1),
      );
    }
    return this.refreshInFlight$;
  }

  private announce(error: unknown, request: HttpRequest<unknown>): void {
    if (request.context.get(SKIP_ERROR_TOAST)) {
      return;
    }
    const apiError = ApiService.toApiError(error);
    const detail =
      apiError.status >= 500 && apiError.requestId
        ? `Request ID: ${apiError.requestId}`
        : undefined;
    this.toaster.error(apiError.message, { detail });
  }

  private endSession(reason: 'expired' | 'disabled', message: string): void {
    const currentUrl = this.router.url;
    if (currentUrl.startsWith('/auth')) {
      return;
    }
    this.toaster.warning(message);
    this.auth.signOutLocally(reason, currentUrl);
  }
}
