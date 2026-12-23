import {
  HttpClient,
  HttpContext,
  HttpErrorResponse,
  HttpHeaders,
  HttpParams,
} from '@angular/common/http';
import { Injectable, computed, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Observable, TimeoutError, throwError } from 'rxjs';
import { catchError, finalize, map, timeout } from 'rxjs/operators';

import { environment } from '../../../environments/environment';
import {
  ApiErrorBody,
  ApiErrorDetails,
  ApiResponse,
  ApiValidationIssue,
} from '../models/common.model';
import {
  SKIP_AUTH,
  SKIP_AUTH_REFRESH,
  SKIP_ERROR_TOAST,
  SKIP_MERCHANT_SCOPE,
} from './http-context';
import { ToasterService } from './toaster.service';

export interface ApiRequestOptions {
  /** Extra request headers. */
  headers?: Record<string, string>;
  /** Sent as `Idempotency-Key` (create payment, capture, cancel, refund). */
  idempotencyKey?: string;
  /** The caller renders the error itself; no snackbar is shown. */
  skipErrorToast?: boolean;
  /** Do not attach the bearer token. */
  skipAuth?: boolean;
  /** Do not refresh the session on 401. */
  skipAuthRefresh?: boolean;
  /** Do not send the admin's selected merchant with this request. */
  skipMerchantScope?: boolean;
  /** Overrides environment.apiTimeout for this request. */
  timeoutMs?: number;
}

/**
 * The error every ApiService call fails with. `message` is safe to show to the user;
 * `code` is the API's specific reason (`VALIDATION_ERROR`, `INVALID_PAYMENT_STATE`, ...).
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly type: string,
    readonly details: ApiErrorDetails | null,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field-level validation issues (`path` = form control path), empty when there are none. */
  get issues(): ApiValidationIssue[] {
    return this.details?.issues ?? [];
  }

  get isValidation(): boolean {
    return this.code === 'VALIDATION_ERROR';
  }

  get isNetwork(): boolean {
    return this.status === 0;
  }
}

/** Unwraps the envelope: `this.api.get<Payment>(...).pipe(toData())`. */
export function toData<T>() {
  return map((response: ApiResponse<T>) => response.data);
}

/**
 * The only place the panel talks HTTP. Endpoints are relative to environment.apiUrl
 * (`http://localhost:4000/core`): `this.api.get<Payment[]>('payments', { status: ['CAPTURED'] })`.
 * Every method returns the typed envelope `ApiResponse<T>` (with `pagination` on lists) and
 * fails with an `ApiError`.
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly baseUrl = environment.apiUrl.replace(/\/+$/, '');
  private readonly defaultTimeout = environment.apiTimeout;
  private readonly pending = signal(0);

  /** True while at least one request is in flight (global progress indicator). */
  readonly loading = computed(() => this.pending() > 0);
  readonly loading$ = toObservable(this.loading);

  constructor(
    private readonly http: HttpClient,
    private readonly toaster: ToasterService,
  ) {}

  get<T>(
    endpoint: string,
    params?: object | null,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<T>> {
    return this.track(
      this.http.get<ApiResponse<T>>(this.url(endpoint), {
        params: ApiService.buildParams(params),
        headers: this.headers(options),
        context: this.context(options),
      }),
      options,
    );
  }

  post<T>(
    endpoint: string,
    body: object | null = null,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<T>> {
    return this.track(
      this.http.post<ApiResponse<T>>(this.url(endpoint), body ?? {}, {
        headers: this.headers(options),
        context: this.context(options),
      }),
      options,
    );
  }

  put<T>(
    endpoint: string,
    body: object | null = null,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<T>> {
    return this.track(
      this.http.put<ApiResponse<T>>(this.url(endpoint), body ?? {}, {
        headers: this.headers(options),
        context: this.context(options),
      }),
      options,
    );
  }

  patch<T>(
    endpoint: string,
    body: object | null = null,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<T>> {
    return this.track(
      this.http.patch<ApiResponse<T>>(this.url(endpoint), body ?? {}, {
        headers: this.headers(options),
        context: this.context(options),
      }),
      options,
    );
  }

  delete<T>(
    endpoint: string,
    params?: object | null,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<T>> {
    return this.track(
      this.http.delete<ApiResponse<T>>(this.url(endpoint), {
        params: ApiService.buildParams(params),
        headers: this.headers(options),
        context: this.context(options),
      }),
      options,
    );
  }

  /**
   * Raw bytes of an endpoint that answers with a file instead of the JSON envelope (a payment
   * method logo). Same auth, timeout and ApiError handling as the other calls; the body of a
   * failed request is not read (the error message is the status fallback).
   */
  getBlob(
    endpoint: string,
    params?: object | null,
    options: ApiRequestOptions = {},
  ): Observable<Blob> {
    return this.track(
      this.http.get(this.url(endpoint), {
        params: ApiService.buildParams(params),
        headers: this.headers(options),
        context: this.context(options),
        responseType: 'blob',
      }),
      options,
    );
  }

  /**
   * Query object -> HttpParams. Skips undefined / null / '' / empty arrays, joins arrays with
   * commas (the API's multi-value filter format) and converts dates to ISO-8601.
   */
  static buildParams(params?: object | null): HttpParams {
    let httpParams = new HttpParams();
    if (!params) {
      return httpParams;
    }
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      if (value === undefined || value === null || value === '') {
        continue;
      }
      if (Array.isArray(value)) {
        const parts = value
          .filter((part) => part !== undefined && part !== null && part !== '')
          .map(String);
        if (parts.length > 0) {
          httpParams = httpParams.set(key, parts.join(','));
        }
      } else if (value instanceof Date) {
        httpParams = httpParams.set(key, value.toISOString());
      } else if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        httpParams = httpParams.set(key, String(value));
      }
    }
    return httpParams;
  }

  /** Converts anything thrown by HttpClient into an ApiError with a message a user can act on. */
  static toApiError(error: unknown): ApiError {
    if (error instanceof ApiError) {
      return error;
    }
    if (error instanceof TimeoutError) {
      return new ApiError(
        'The server is taking too long to respond. Please try again.',
        0,
        'TIMEOUT',
        'TIMEOUT',
        null,
        null,
      );
    }
    if (error instanceof HttpErrorResponse) {
      const body = ApiService.readEnvelope(error.error);
      const requestId = error.headers?.get('X-Request-Id') ?? null;
      if (error.status === 0) {
        return new ApiError(
          'Unable to reach the PayFlow API. Check that it is running and try again.',
          0,
          'NETWORK_ERROR',
          'NETWORK_ERROR',
          null,
          requestId,
        );
      }
      const fallback =
        error.status === 429
          ? 'Too many requests. Please wait a moment and try again.'
          : error.status >= 500
            ? 'Something went wrong on the server. Please try again.'
            : 'The request could not be completed.';
      return new ApiError(
        body?.message || fallback,
        error.status,
        body?.error?.code ?? 'UNKNOWN_ERROR',
        body?.error?.type ?? 'UNKNOWN_ERROR',
        body?.error?.details ?? null,
        requestId,
      );
    }
    const message = error instanceof Error ? error.message : 'Unexpected error.';
    return new ApiError(message, 0, 'CLIENT_ERROR', 'CLIENT_ERROR', null, null);
  }

  private track<R>(request$: Observable<R>, options: ApiRequestOptions): Observable<R> {
    return new Observable<R>((subscriber) => {
      this.pending.update((count) => count + 1);
      const subscription = request$
        .pipe(
          timeout(options.timeoutMs ?? this.defaultTimeout),
          catchError((error: unknown) => {
            if (error instanceof TimeoutError && !options.skipErrorToast) {
              // HTTP failures are announced by AuthInterceptor; a client-side timeout never reaches it.
              this.toaster.error(ApiService.toApiError(error).message);
            }
            return throwError(() => ApiService.toApiError(error));
          }),
          finalize(() => this.pending.update((count) => Math.max(0, count - 1))),
        )
        .subscribe(subscriber);
      return () => subscription.unsubscribe();
    });
  }

  private url(endpoint: string): string {
    if (/^https?:\/\//i.test(endpoint)) {
      return endpoint;
    }
    return `${this.baseUrl}/${endpoint.replace(/^\/+/, '')}`;
  }

  private headers(options: ApiRequestOptions): HttpHeaders {
    let headers = new HttpHeaders(options.headers ?? {});
    if (options.idempotencyKey) {
      headers = headers.set('Idempotency-Key', options.idempotencyKey);
    }
    return headers;
  }

  private context(options: ApiRequestOptions): HttpContext {
    return new HttpContext()
      .set(SKIP_AUTH, options.skipAuth ?? false)
      .set(SKIP_AUTH_REFRESH, options.skipAuthRefresh ?? false)
      .set(SKIP_ERROR_TOAST, options.skipErrorToast ?? false)
      .set(SKIP_MERCHANT_SCOPE, options.skipMerchantScope ?? false);
  }

  private static readEnvelope(
    body: unknown,
  ): { message?: string; error?: ApiErrorBody | null } | null {
    if (!body || typeof body !== 'object') {
      return null;
    }
    const candidate = body as { message?: unknown; error?: unknown };
    const message = typeof candidate.message === 'string' ? candidate.message : undefined;
    const error =
      candidate.error && typeof candidate.error === 'object'
        ? (candidate.error as ApiErrorBody)
        : null;
    return { message, error };
  }
}
