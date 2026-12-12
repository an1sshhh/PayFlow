import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';
import { catchError, finalize, map, tap } from 'rxjs/operators';

import {
  AuthProfile,
  AuthSession,
  AuthTokens,
  ChangePasswordRequest,
  ChangePasswordResponse,
  LoginRequest,
  RegisterRequest,
} from '../models/auth.model';
import { ApiError, ApiService } from './api.service';
import { StorageKeys, StorageService } from './storage.service';
import { UserService } from './user.service';

export type SignOutReason = 'expired' | 'unauthorized' | 'disabled' | 'signed-out';

/**
 * Authentication and token management (`/core/auth/*`).
 * Tokens live in the browser storage; the user, merchant and permissions live in UserService.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  constructor(
    private readonly api: ApiService,
    private readonly storage: StorageService,
    private readonly userService: UserService,
    private readonly router: Router,
  ) {}

  login(credentials: LoginRequest): Observable<AuthSession> {
    return this.api
      .post<AuthSession>('auth/login', credentials, {
        skipAuth: true,
        skipAuthRefresh: true,
        skipErrorToast: true,
      })
      .pipe(
        map((response) => response.data),
        tap((session) => this.startSession(session)),
      );
  }

  /** Creates a merchant with its first user (role owner) and signs that user in. */
  register(payload: RegisterRequest): Observable<AuthSession> {
    return this.api
      .post<AuthSession>('auth/register', payload, {
        skipAuth: true,
        skipAuthRefresh: true,
        skipErrorToast: true,
      })
      .pipe(
        map((response) => response.data),
        tap((session) => this.startSession(session)),
      );
  }

  /** Exchanges the refresh token for a new session. Used by AuthInterceptor on 401. */
  refreshSession(): Observable<AuthSession> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      return throwError(
        () =>
          new ApiError(
            'Your session has expired. Please sign in again.',
            401,
            'INVALID_TOKEN',
            'UNAUTHORIZED',
            null,
            null,
          ),
      );
    }
    return this.api
      .post<AuthSession>(
        'auth/refresh',
        { refreshToken },
        { skipAuth: true, skipAuthRefresh: true, skipErrorToast: true },
      )
      .pipe(
        map((response) => response.data),
        tap((session) => this.startSession(session)),
      );
  }

  /** `GET /auth/me`: restores the user, merchant and permissions after a page reload. */
  loadProfile(): Observable<AuthProfile> {
    return this.api.get<AuthProfile>('auth/me', null, { skipErrorToast: true }).pipe(
      map((response) => response.data),
      tap((profile) => this.userService.setSession(profile)),
    );
  }

  /**
   * Makes sure a signed-in user is loaded. Emits true when the session is usable, false when
   * there is no token or it could not be restored. Used by the route guards.
   */
  ensureSession(): Observable<boolean> {
    if (!this.isAuthenticated()) {
      return of(false);
    }
    if (this.userService.user()) {
      return of(true);
    }
    return this.loadProfile().pipe(
      map(() => true),
      catchError(() => of(false)),
    );
  }

  changePassword(payload: ChangePasswordRequest): Observable<ChangePasswordResponse> {
    return this.api
      .post<ChangePasswordResponse>('auth/change-password', payload, { skipErrorToast: true })
      .pipe(
        map((response) => response.data),
        // Changing the password invalidates every older token; the response carries fresh ones.
        tap((result) => this.storeTokens(result.tokens)),
      );
  }

  /** Signs out on the server (invalidates every token of the user) and locally. */
  logout(): Observable<void> {
    const request$: Observable<unknown> = this.isAuthenticated()
      ? this.api.post<null>('auth/logout', null, { skipErrorToast: true, skipAuthRefresh: true })
      : of(null);
    return request$.pipe(
      map(() => undefined),
      catchError(() => of(undefined)),
      finalize(() => this.signOutLocally('signed-out')),
    );
  }

  /** Drops the local session and shows the login page. */
  signOutLocally(reason: SignOutReason = 'signed-out', returnUrl?: string): void {
    this.storage.remove(StorageKeys.ACCESS_TOKEN);
    this.storage.remove(StorageKeys.REFRESH_TOKEN);
    this.userService.clear();
    const queryParams: Record<string, string> = {};
    if (reason !== 'signed-out') {
      queryParams['reason'] = reason;
    }
    if (returnUrl && returnUrl !== '/' && !returnUrl.startsWith('/auth')) {
      queryParams['returnUrl'] = returnUrl;
    }
    void this.router.navigate(['/auth/login'], { queryParams });
  }

  isAuthenticated(): boolean {
    return !!this.getAccessToken();
  }

  getAccessToken(): string | null {
    return this.storage.get<string>(StorageKeys.ACCESS_TOKEN);
  }

  getRefreshToken(): string | null {
    return this.storage.get<string>(StorageKeys.REFRESH_TOKEN);
  }

  private startSession(session: AuthSession): void {
    this.storeTokens(session.tokens);
    this.userService.setSession(session);
  }

  private storeTokens(tokens: AuthTokens): void {
    this.storage.set(StorageKeys.ACCESS_TOKEN, tokens.accessToken);
    this.storage.set(StorageKeys.REFRESH_TOKEN, tokens.refreshToken);
  }
}
