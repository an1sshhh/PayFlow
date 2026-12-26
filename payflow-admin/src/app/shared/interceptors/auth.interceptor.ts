import { inject, Injectable, NgZone } from '@angular/core';
import {
  HttpInterceptor,
  HttpRequest,
  HttpHandler,
  HttpEvent,
  HttpErrorResponse,
  HttpResponse
} from '@angular/common/http';
import { Observable, throwError, BehaviorSubject, from, of, MonoTypeOperatorFunction } from 'rxjs';
import { catchError, switchMap, filter, take, map } from 'rxjs/operators';
import { AuthService } from '../services/auth.service';
import { EncryptionService } from '../services/encryption.service';
import { ActivityContextService } from '../services/activity-context.service';
import { environment } from '../../../environments/environment';
import { CASE1, CASE2, CASE3 } from '../../shared/view_service';


@Injectable()
export class AuthInterceptor implements HttpInterceptor {
  private isRefreshing = false;
  private readonly refreshTokenSubject: BehaviorSubject<string | null> = new BehaviorSubject<string | null>(null);

  private readonly authService = inject(AuthService);
  private readonly encryptionService = inject(EncryptionService);
  private readonly activityContext = inject(ActivityContextService);
  private readonly zone = inject(NgZone);

  /**
   * Responses are decrypted with window.crypto.subtle, whose promises are
   * created by the browser rather than by the global Promise that zone.js
   * patches. The continuation therefore resumes OUTSIDE the Angular zone, so
   * every consumer received its data with no change detection scheduled:
   * components held the new values but painted nothing until an unrelated
   * click happened to trigger a pass.
   *
   * Re-entering the zone here fixes it once for the whole app, rather than
   * each component wrapping its own subscribe callback.
   */
  intercept(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    return this.handle(req, next).pipe(this.runInZone());
  }

  /** Emit every notification back inside the Angular zone. */
  private runInZone<T>(): MonoTypeOperatorFunction<T> {
    const zone = this.zone;
    return source => new Observable<T>(subscriber => source.subscribe({
      next: value => zone.run(() => subscriber.next(value)),
      error: err => zone.run(() => subscriber.error(err)),
      complete: () => zone.run(() => subscriber.complete()),
    }));
  }

  private handle(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    // Skip interceptor for callback confirmation endpoint (public endpoint)
    if (req.url.includes('/callback/confirmation')) {
      return next.handle(req);
    }

    // Ensure credentials (cookies) are included in all requests
    // This allows httpOnly cookies to be sent automatically
    let authReq = req.clone({
      withCredentials: true
    });

    // Note: Tokens are now in httpOnly cookies, no need to manually add Authorization header
    // The browser will automatically send the cookies with each request
    // Keeping token header logic for backwards compatibility during migration
    const authToken = this.authService.getToken();
    if (authToken) {
      authReq = this.addTokenHeader(authReq, authToken);
    }

    // Stamp the current admin page onto the request so the backend audit trail
    // can attribute the activity to the page the user is on (reliable even when
    // pages share a backend endpoint). URL-encoded so the header value stays
    // ASCII-safe; the backend decodes it. Header names are reflected by CORS.
    const pageLabel = this.activityContext.getPageLabel();
    if (pageLabel) {
      authReq = authReq.clone({
        headers: authReq.headers.set('x-activity-page', encodeURIComponent(pageLabel))
      });
    }

    // Handle FormData encryption
    if (req.body instanceof FormData) {
      return from(this.encryptionService.formDataConvert(req.body, CASE2)).pipe(
        switchMap(newBody => {
          const formDataReq = authReq.clone({
            body: newBody,
            headers: authReq.headers.set('x-encryption-enabled',CASE1.toString())
          });
          return next.handle(formDataReq).pipe(
            switchMap(event => {
              if (event instanceof HttpResponse) {
                // FormData responses may be encrypted, check if decryption is needed
                if (event.body && typeof event.body === 'object' && event.body.data) {
                  // Response is encrypted, use the same IV that was used in the request
                  // The IV is stored in the encrypted formData that was sent
                  return from(this.encryptionService.decryptFormDataResponseWithStoredIV(event.body)).pipe(
                    map(decryptedBody => {
                      return event.clone({ body: decryptedBody });
                    }),
                    catchError(decryptError => {
                      console.error('FormData response decryption failed:', decryptError);
                      // If decryption fails, return original response
                      return of(event);
                    })
                  );
                } else {
                  // Response is not encrypted, return as is
                  return of(event);
                }
              }
              return of(event);
            }),
            catchError(error => {
              if (error instanceof HttpErrorResponse && error.status === 401) {
                return this.handle401Error(req, next, error.error);
              }
              return throwError(() => error);
            })
          );
        })
      );
    }

    // Handle GET requests or requests without body
    if (req.method === 'GET' || !req.body) {
      // Generate IV for encryption context even for GET requests
      return from(this.encryptionService.encryptAESGCMWithRSA(
        JSON.stringify({}), // Empty object for GET requests
        '',
        CASE3
      )).pipe(
        switchMap(encryptedResult => {
          // Add encryption headers for GET requests
          const ivBase64 = btoa(String.fromCharCode.apply(null, [...encryptedResult.iv]));
          const getReq = authReq.clone({
            headers: authReq.headers
              .set('x-encryption-enabled', CASE1.toString())
              .set('x-encryption-iv', ivBase64)
              .set('x-encryption-key', encryptedResult.key)
          });

          return next.handle(getReq).pipe(
            switchMap(event => {
              if (event instanceof HttpResponse) {
                return from(this.encryptionService.decryptAESGCMResponse(event.body, encryptedResult.iv)).pipe(
                  map(decryptedBody => {
                    return event.clone({ body: decryptedBody });
                  })
                );
              }
              return of(event);
            }),
            catchError(error => {
              if (error instanceof HttpErrorResponse && error.status === 401) {
                return this.handle401Error(req, next, error.error);
              }
              return throwError(() => error);
            })
          );
        })
      );
    }

    // Handle POST/PUT requests with body
    return from(this.encryptionService.encryptAESGCMWithRSA(
      JSON.stringify(req.body),
      '', // keyString is not used in your service
      CASE3
    )).pipe(
      switchMap(encryptedResult => {
        const encryptedReq = authReq.clone({
          body: {
            data: encryptedResult.data,
            key: encryptedResult.key,
            encryption_enabled: CASE1
          }
        });
        return next.handle(encryptedReq).pipe(
          switchMap(event => {
            if (event instanceof HttpResponse) {
   
              
              
              // Check if response has encrypted data
              if (event.body && typeof event.body === 'object' && event.body.data && typeof event.body.data === 'string') {
                
                return from(this.encryptionService.decryptAESGCMResponse(event.body, encryptedResult.iv)).pipe(
                  map(decryptedBody => {
                    return event.clone({ body: decryptedBody });
                  }),
                  catchError(decryptError => {
                    console.warn('⚠️ Decryption failed, returning original response:', decryptError instanceof Error ? decryptError.message : decryptError);
                    return of(event);
                  })
                );
              } else {
                // Response is not encrypted, return as is
                return of(event);
              }
            }
            return of(event);
          }),
          catchError(error => {
            if (error instanceof HttpErrorResponse && error.status === 401) {
              return this.handle401Error(req, next, error.error);
            }
            // Error bodies are encrypted too — decrypt so callers get the backend message
            if (typeof error?.error?.data !== 'string') return throwError(() => error);
            return from(this.encryptionService.decryptAESGCMResponse(error.error, encryptedResult.iv)).pipe(
              catchError(() => of(error.error)),
              switchMap(body => throwError(() => new HttpErrorResponse({ ...error, error: body, url: error.url ?? undefined })))
            );
          })
        );
      })
    );
  }

  private isAuthRequest(url: string): boolean {
    return url.includes('/auth/') || url.includes('/login') || url.includes('/refresh') || url.includes('/api');
  }

  private addTokenHeader(request: HttpRequest<unknown>, token: string): HttpRequest<unknown> {
    // Auth travels in the httpOnly cookie. The refresh response no longer
    // returns the token, so there is usually nothing to put in a header.
    if (!token || token === 'refreshed') {
      return request;
    }
    return request.clone({
      headers: request.headers.set('Authorization', `Bearer ${token}`)
    });
  }

  private handle401Error(request: HttpRequest<unknown>, next: HttpHandler, errorBody?: any): Observable<HttpEvent<unknown>> {
    // Check for TOKEN_MISSING or TOKEN_INVALID - immediately logout and cancel all requests
    if (errorBody?.code === 'TOKEN_MISSING' || errorBody?.code === 'TOKEN_INVALID') {
      console.warn('🚫 Token missing or invalid. Logging out and cancelling all API calls.');
      // Stop any ongoing refresh
      this.isRefreshing = false;
      this.refreshTokenSubject.next(null);
      // Logout immediately
      this.authService.logout(errorBody?.message || 'Authentication required. Please login again.');
      // Cancel this request and all pending requests
      return throwError(() => new Error(errorBody?.code || 'AUTH_ERROR'));
    }

    // Check if this is a SESSION_EXPIRED error with shouldLogout flag
    if (errorBody?.code === 'SESSION_EXPIRED' && errorBody?.shouldLogout === true) {
      console.warn('🚫 Session expired or terminated. Logging out without refresh attempt.');
      // Do not attempt to refresh token, directly logout
      this.isRefreshing = false;
      this.refreshTokenSubject.next(null);
      this.authService.logout('Your session has expired or was terminated.');
      return throwError(() => new Error('SESSION_EXPIRED'));
    }

    // Check if TOKEN_EXPIRED with shouldRefresh flag - attempt token refresh
    if (errorBody?.code === 'TOKEN_EXPIRED' && errorBody?.shouldRefresh === true) {
      console.log('🔄 Token expired, attempting to refresh...');
      
      // Only refresh if not already refreshing
      if (!this.isRefreshing) {
        this.isRefreshing = true;
        this.refreshTokenSubject.next(null);

        // Attempt to refresh the token
        return this.authService.refreshToken().pipe(
          switchMap((response: any) => {
            console.log('✓ Token refreshed successfully, retrying original request');
            this.isRefreshing = false;
            this.refreshTokenSubject.next(response.accessToken || 'refreshed');
            // Retry the original request - cookies are automatically included
            return this.retryRequestWithDecryption(request, next, response.accessToken);
          }),
          catchError((error) => {
            console.error('❌ Token refresh failed:', error);
            this.isRefreshing = false;
            this.refreshTokenSubject.next(null);
            this.authService.logout('Your session has expired. Please login again.');
            return throwError(() => error);
          })
        );
      } else {
        // Wait for the ongoing refresh to complete
        return this.refreshTokenSubject.pipe(
          filter(token => token !== null),
          take(1),
          switchMap((token) => {
            return this.retryRequestWithDecryption(request, next, token as string);
          })
        );
      }
    }

    // Check if this is a regular 401 with skipTokenRefresh flag
    if (errorBody?.skipTokenRefresh === true) {
      console.warn('🚫 Token refresh skipped due to server flag.');
      this.isRefreshing = false;
      this.refreshTokenSubject.next(null);
      this.authService.logout('Authentication required');
      return throwError(() => new Error('AUTH_REQUIRED'));
    }

    // Standard token refresh flow for regular 401 errors
    if (!this.isRefreshing) {
      this.isRefreshing = true;
      this.refreshTokenSubject.next(null);

      // Refresh token is now in httpOnly cookie, no need to check for it
      // Just call the refresh endpoint
      return this.authService.refreshToken().pipe(
        switchMap((response: any) => {
          this.isRefreshing = false;
          this.refreshTokenSubject.next(response.accessToken || 'refreshed');
          // Retry the original request - cookies are automatically included
          return this.retryRequestWithDecryption(request, next, response.accessToken);
        }),
        catchError((error) => {
          this.isRefreshing = false;
          this.refreshTokenSubject.next(null);
          this.authService.logout('Session expired');
          return throwError(() => error);
        })
      );
    }
    return this.refreshTokenSubject.pipe(
      filter(token => token !== null),
      take(1),
      switchMap((token) => {
        return this.retryRequestWithDecryption(request, next, token as string); // NOSONAR
      })
    );
  }

  private retryRequestWithDecryption(request: HttpRequest<unknown>, next: HttpHandler, token: string): Observable<HttpEvent<unknown>> {
    const authReq = this.addTokenHeader(request, token);

    if (request.body instanceof FormData) {
      return from(this.encryptionService.formDataConvert(request.body, CASE2)).pipe(
        switchMap(newBody => {
          const formDataReq = authReq.clone({
            body: newBody,
            headers: authReq.headers.set('x-encryption-enabled', CASE1.toString())
          });
          return next.handle(formDataReq).pipe(
            switchMap(event => {
              if (event instanceof HttpResponse) {
                if (event.body && typeof event.body === 'object' && event.body.data) {
                  return from(this.encryptionService.decryptFormDataResponseWithStoredIV(event.body)).pipe(
                    map(decryptedBody => {
                      return event.clone({ body: decryptedBody });
                    }),
                    catchError(decryptError => {
                      return of(event);
                    })
                  );
                } else {
                  return of(event);
                }
              }
              return of(event);
            }),
            catchError(error => {
              if (error instanceof HttpErrorResponse && error.status === 401) {
                return this.handle401Error(formDataReq, next, error.error);
              }
              return throwError(() => error);
            })
          );
        })
      );
    }

    if (request.method === 'GET' || !request.body) {
      return from(this.encryptionService.encryptAESGCMWithRSA(JSON.stringify({}), '', CASE3)).pipe(
        switchMap(encryptedResult => {
          const ivBase64 = btoa(String.fromCharCode.apply(null, [...encryptedResult.iv]));
          const getReq = authReq.clone({
            headers: authReq.headers
              .set('x-encryption-enabled', CASE1.toString())
              .set('x-encryption-iv', ivBase64)
              .set('x-encryption-key', encryptedResult.key)
          });

          return next.handle(getReq).pipe(
            switchMap(event => {
              if (event instanceof HttpResponse) {
                return from(this.encryptionService.decryptAESGCMResponse(event.body, encryptedResult.iv)).pipe(
                  map(decryptedBody => {
                    return event.clone({ body: decryptedBody });
                  })
                );
              }
              return of(event);
            }),
            catchError(error => {
              if (error instanceof HttpErrorResponse && error.status === 401) {
                return this.handle401Error(getReq, next, error.error);
              }
              return throwError(() => error);
            })
          );

        })
      );
    }

    return from(this.encryptionService.encryptAESGCMWithRSA(
      JSON.stringify(request.body),
      '', // keyString is not used in your service
      CASE3
    )).pipe(
      switchMap(encryptedResult => {
        const encryptedReq = authReq.clone({
          body: {
            data: encryptedResult.data,
            key: encryptedResult.key,
            encryption_enabled: CASE1
          }
        });
        return next.handle(encryptedReq).pipe(
          switchMap(event => {
            if (event instanceof HttpResponse) {
              return from(this.encryptionService.decryptAESGCMResponse(event.body, encryptedResult.iv)).pipe(
                map(decryptedBody => {
                  return event.clone({ body: decryptedBody });
                })
              );
            }
            return of(event);
          }),
          catchError(error => {
            if (error instanceof HttpErrorResponse && error.status === 401) {
              return this.handle401Error(encryptedReq, next, error.error);
            }
            return throwError(() => error);
          })
        );
      })
    );

  }
}