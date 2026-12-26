import { inject, Injectable } from '@angular/core';
import { BehaviorSubject, Observable, of, throwError } from 'rxjs';
import { delay, switchMap, catchError, map } from 'rxjs/operators';
import { Router } from '@angular/router';
import { ApiService } from './api.service';
import { environment } from '../../../environments/environment';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { ApiResponse } from '../models/common.model';

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface OtpVerificationData {
  email: string;
  password: string;
  otp: string;
  model: string;
}

export interface OtpResponseData {
  status: boolean;
  msg?: string;
  token?: {
    token: string;
    refreshToken?: string;
  }
}

export interface ForgotPasswordData {
  email: string;
}

export interface ResetPasswordData {
  email: string;
  otp: string;
  newPassword: string;
}

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: 'admin' | 'user';
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RefreshTokenResponse {
  enc_token: string;
  refreshToken?: string;
  status?: boolean;
  msg?: string;
}

export interface ActiveSessionInfo {
  device?: string;
  os?: string;
  browser?: string;
  ipAddress?: string;
  loginAt?: string | Date | null;
  lastActivity?: string | null;
}

export interface AuthResponse {
  success: boolean;
  message: string;
  remainingAttempts?: number;
  remainingMinutes?: number;
  code?: string;
  // Populated alongside SESSION_ALREADY_ACTIVE to describe the existing session.
  activeSession?: ActiveSessionInfo | null;
  data?: {
    email?: string;
    requiresOtp?: boolean;
    /** Minutes the emailed OTP stays valid (from the server's otp_expiry). */
    otpExpiryMinutes?: number;
    /** The email service was slow to confirm; the code may take a minute to arrive. */
    otpDelayed?: boolean;
    user?: User;
    token?: OtpResponseData
  };
}

export interface AuthState {
  isAuthenticated: boolean;
  user?: User | null;
  token: string | null;
  refreshToken?: string | null;
  loading: boolean;
  error: string | null;
}

interface LoginApiResponse {
  status: boolean;
  msg?: string;
  remainingAttempts?: number;
  remainingMinutes?: number;
  lockTimeMinutes?: number;
}

interface LoginSubmitResponse {
  status: boolean;
  msg?: string;
  id?: string;
  user_name?: string;
  token?: string;
  ref_token?: string;
  role?: string;
  remainingAttempts?: number;
  remainingMinutes?: number;
  lockTimeMinutes?: number;
}

interface UserModel {
  status: boolean;
  msg?: string;
  id?: string;
  user_name?: string;
  token?: string;
  ref_token?: string;
  role?: string;
}

interface BasicApiResponse {
  status: boolean;
  msg?: string;
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly authStateSubject = new BehaviorSubject<AuthState>({
    isAuthenticated: false,
    user: null,
    token: null,
    refreshToken: null,
    loading: false,
    error: null
  });

  private readonly API_URL = environment.apiUrl;

  public authState$ = this.authStateSubject.asObservable();

  private readonly ApiResponse = inject(ApiService);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly currentUserSubject = new BehaviorSubject<UserModel | null>(null);

  /** localStorage key for the persistent per-device id (survives logout). */
  private static readonly DEVICE_ID_KEY = 'device_id';

  private pendingSwitch: { email: string; password: string; otpTicket: string } | null = null;
  private pendingOtpResponse: any = null;
  /**
   * One-time ticket from a successful /base/checkotp. checkotp uses up the
   * OTP, so if the following /auth/login fails (network blip, server error)
   * the retry reuses this ticket instead of re-checking a code that no longer
   * exists ("Invalid OTP"). The server ticket lives 5 minutes; reuse for 4.
   */
  private verifiedTicket: { email: string; ticket: string; expiresAt: number; response: any } | null = null;
  private static readonly TICKET_REUSE_MS = 4 * 60 * 1000;

  private updateAuthState(state: Partial<AuthState>): void {
    const currentState = this.authStateSubject.value;
    this.authStateSubject.next({ ...currentState, ...state });
  }

  private getDeviceId(): string {
    try {
      let id = localStorage.getItem(AuthService.DEVICE_ID_KEY);
      if (!id) {
        id = 'dev_' + (crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2));
        localStorage.setItem(AuthService.DEVICE_ID_KEY, id);
      }
      return id;
    } catch {
      return ''; // Backend falls back to the count-based check when id is absent.
    }
  }

  /**
   * Called once /auth/login has created the session (tokens are httpOnly
   * cookies set by the server). Only now is the user marked as logged in.
   */
  private finalizeLogin(_otpResponse: any, email: string): void {
    this.setUserState(true, email);
  }

  // Login method - sends OTP after email/password validation
  login(credentials: LoginCredentials): Observable<AuthResponse> {
    this.updateAuthState({ loading: true, error: null });


    return this.ApiResponse.post<LoginApiResponse>(this.API_URL + '/base/sendOTPVerify', {
      email: credentials.email,
      password: credentials.password,
      flag: true,
      model: "user_management",
      // Lets the server tell a known device from a new one for the sign-in alert email.
      deviceId: this.getDeviceId()
    }).pipe(
      switchMap((response: any) => {

        if (!response.status) {
          const errMsg = response['msg'] || 'Invalid credentials';

          if (errMsg === 'locked') {
            const lockTime = response.lockTimeMinutes ?? 30;
            const lockedMsg = `Your account is locked due to multiple failed login attempts. Please contact support or try again after ${lockTime} minutes.`;
            this.updateAuthState({ loading: false, error: lockedMsg });
            return throwError(() => new Error(lockedMsg));
          }

          // /sendOTPVerify now records wrong passwords itself (lockout), so
          // there is no second call to /auth/login here (it double-counted).
          if (errMsg === 'Invalid login attempts') {
            const lockTime = response.lockTimeMinutes || 30;
            const lockedMsg = `Your account is locked due to multiple failed login attempts. Please contact support or try again after ${lockTime} minutes.`;
            this.updateAuthState({ loading: false, error: lockedMsg });
            return throwError(() => new Error(lockedMsg));
          }
          if (errMsg === 'Wrong password' || errMsg === 'Invalid credentials') {
            const remaining = response.remainingAttempts;
            const wrongMsg = remaining !== undefined
              ? `Invalid email or password. You have ${remaining} attempt${remaining !== 1 ? 's' : ''} remaining before account lock.`
              : 'Invalid email or password.';
            this.updateAuthState({ loading: false, error: wrongMsg });
            return throwError(() => ({ message: wrongMsg, remainingAttempts: remaining }));
          }

          // For other errors, proceed as normal
          this.updateAuthState({ loading: false, error: errMsg });
          return throwError(() => new Error(errMsg));
        }

        // Password accepted and OTP emailed. No session exists yet: it is
        // created by /auth/login after the OTP is verified.
        this.updateAuthState({ loading: false });

        return of({
          success: true,
          message: 'Login successful, OTP sent to your email',
          data: {
            email: credentials.email,
            requiresOtp: true,
            otpExpiryMinutes: Number(response.otpExpiryMinutes) || 5,
            otpDelayed: response.otpDelayed === true
          }
        });
      }),
      catchError((error) => {
        console.warn('Error in login:', error);
        this.updateAuthState({ loading: false, error: error.message });
        return throwError(() => ({
          success: false,
          message: error.message,
          remainingAttempts: error.remainingAttempts
        }));
      })
    );
  }

  // Convert submit method to return Observable
  private submitAsObservable(credentials: LoginCredentials, otpTicket: string): Observable<AuthResponse> {
    return this.http.post<LoginSubmitResponse>(this.API_URL + '/auth' + '/login', {
      email: credentials.email,
      password: credentials.password,
      model: "user_management",
      // One-time proof from /base/checkotp that the OTP was verified.
      otpTicket,
      // Device id lets the backend tell a genuinely different device apart
      // from the same device (new tab / incognito), so the switch prompt only
      // fires when another physical device holds the session.
      deviceId: this.getDeviceId()
    }, {
      headers: new HttpHeaders({ 'Content-Type': 'application/json', 'No-Auth': 'True' })
    }).pipe(
      map((user: any) => {
        this.updateAuthState({ loading: false });

        if (user?.code === 'SESSION_ALREADY_ACTIVE') {
          return {
            success: false,
            code: 'SESSION_ALREADY_ACTIVE',
            message: user.message || user.msg || 'This account is already logged in on another device.',
            activeSession: user.activeSession || null
          } as AuthResponse;
        }

        if (user['status'] == true) { // NOSONAR
          return {
            success: true,
            message: 'Login successful'
          };
        } else {
          let errorMsg = "Please enter valid email or password";

          let code: string | undefined;
          if (user['msg'] == "OTP verification required") {
            errorMsg = "Your verification has expired. Please request a new OTP.";
            code = 'TICKET_INVALID';
          }
          if (user['msg'] == "Password Expired") {
            errorMsg = "Password is expired please reset your password";
          }
          if (user['msg'] == "Invalid login attempts") {
            const lockTime = (user as any).lockTimeMinutes ?? 30;
            errorMsg = `Your account is locked due to multiple failed login attempts. Please contact support or try again after ${lockTime} minutes.`;
          }
          if (user['msg'] == "locked") {
            const lockTime = (user as any).lockTimeMinutes ?? 30;
            errorMsg = `Your account is locked due to multiple failed login attempts. Please contact support or try again after ${lockTime} minutes.`;
          }

          throw { success: false, message: errorMsg, code }; // NOSONAR
        }
      }),
      catchError((error: any) => {
        console.error('Login submit error:', error);
        const errorMessage = error instanceof HttpErrorResponse || error?.name === 'TimeoutError'
          ? ApiService.friendlyErrorMessage(error)
          : (error.message || 'Login failed. Please try again.');
        this.updateAuthState({ loading: false, error: errorMessage });
        return throwError(() => ({ success: false, message: errorMessage, code: error?.code }));
      })
    );
  }

  // Send OTP
  sendOtp(email: string): Observable<AuthResponse> {
    this.updateAuthState({ loading: true, error: null });

    return of(null).pipe(
      delay(1000),
      switchMap(() => {
        if (email) {
          this.updateAuthState({ loading: false });
          return of({
            success: true,
            message: 'OTP sent successfully to your email'
          });
        } else {
          this.updateAuthState({ loading: false, error: 'Invalid email' });
          return throwError(() => ({
            success: false,
            message: 'Please provide a valid email'
          }));
        }
      })
    );
  }

  // Verify OTP
  verifyOtp(data: OtpVerificationData): Observable<AuthResponse> {
    this.updateAuthState({ loading: true, error: null });

    const cached = this.verifiedTicket
      && this.verifiedTicket.email === data.email
      && Date.now() < this.verifiedTicket.expiresAt
      ? this.verifiedTicket
      : null;
    const check$: Observable<any> = cached
      ? of(cached.response)
      : this.ApiResponse.post<OtpResponseData>(this.API_URL + '/base/checkotp', data);

    return check$.pipe(
      switchMap((response: any) => {
        if (!response.status) {
          const errorMessage = response.msg || 'Invalid OTP or credentials';
          this.updateAuthState({ loading: false, error: errorMessage });
          return throwError(() => new Error(errorMessage));
        }

        if (!cached && response.otpTicket) {
          this.verifiedTicket = {
            email: data.email,
            ticket: response.otpTicket,
            expiresAt: Date.now() + AuthService.TICKET_REUSE_MS,
            response
          };
        }
        this.pendingOtpResponse = response;

        // Now call submitAsObservable (/auth/login) and wait for its response.
        const otpTicket: string = response.otpTicket || '';
        return this.submitAsObservable({ email: data.email, password: data.password }, otpTicket).pipe(
          map((submitResponse) => {
            this.updateAuthState({ loading: false });

            if (submitResponse.code === 'SESSION_ALREADY_ACTIVE') {
              this.pendingSwitch = { email: data.email, password: data.password, otpTicket };
              return {
                success: false,
                code: 'SESSION_ALREADY_ACTIVE',
                message: submitResponse.message,
                activeSession: submitResponse.activeSession || null
              };
            }

            // Real login success: persist auth state now.
            this.verifiedTicket = null;
            this.finalizeLogin(response, data.email);

            return {
              success: true,
              message: 'Login successful',
              data: { token: response }
            };
          }),
          catchError((submitError) => {
            // If submit fails (like account locked), throw the error. Keep the
            // ticket for a retry unless the server says it is no longer valid.
            if (submitError?.code === 'TICKET_INVALID') {
              this.verifiedTicket = null;
            }
            const errorMessage = submitError.message || 'Login failed';
            this.updateAuthState({ loading: false, error: errorMessage });
            return throwError(() => new Error(errorMessage));
          })
        );
      }),
      catchError((error) => {
        console.warn('Error in OTP verification:', error);
        const errorMessage = error.message || 'An unknown error occurred';
        this.updateAuthState({ loading: false, error: errorMessage });
        return throwError(() => new Error(errorMessage));
      })
    );
  }

  confirmSessionSwitch(): Observable<AuthResponse> {
    const pending = this.pendingSwitch;
    if (!pending) {
      return throwError(() => ({ success: false, message: 'No pending session to switch' }));
    }

    this.updateAuthState({ loading: true, error: null });

    return this.http.post<any>(this.API_URL + '/auth/login', {
      email: pending.email,
      password: pending.password,
      otpTicket: pending.otpTicket,
      force: true,
      deviceId: this.getDeviceId(),
      model: 'user_management'
    }, {
      headers: new HttpHeaders({ 'Content-Type': 'application/json', 'No-Auth': 'True' }),
      withCredentials: true
    }).pipe(
      map((loginResponse: any) => {
        this.updateAuthState({ loading: false });

        if (!loginResponse.status) {
          const msg = loginResponse.msg || loginResponse.message || 'Failed to switch device';
          this.updateAuthState({ error: msg });
          throw { success: false, message: msg }; // NOSONAR
        }

        this.finalizeLogin(this.pendingOtpResponse, pending.email);
        this.pendingSwitch = null;
        this.pendingOtpResponse = null;
        this.verifiedTicket = null;

        return {
          success: true,
          message: 'Switched to this device successfully'
        };
      }),
      catchError((error) => {
        this.updateAuthState({ loading: false });
        return throwError(() => ({
          success: false,
          message: error.message || 'Failed to switch device'
        }));
      })
    );
  }

  /** Forget a verified OTP ticket (a new OTP was requested, or the user left the page). */
  clearVerifiedTicket(): void {
    this.verifiedTicket = null;
  }

  cancelSessionSwitch(): void {
    this.pendingSwitch = null;
    this.pendingOtpResponse = null;
    this.verifiedTicket = null;
    this.updateAuthState({ loading: false, error: null });
  }

  // Forgot password
  forgotPassword(data: ForgotPasswordData): Observable<AuthResponse> {
    this.updateAuthState({ loading: true, error: null });
    const GENERIC_MESSAGE = 'If the account exists, password reset instructions have been sent to the registered email address.';

    // Encode email for URL to handle special characters like @
    const encodedEmail = encodeURIComponent(data.email);
    return this.ApiResponse.post<any>(this.API_URL + "/auth/user/reset/" + encodedEmail, {}).pipe(
      map((response: any) => {
        this.updateAuthState({ loading: false });
        // Always show the same generic message to prevent user enumeration
        return {
          success: true,
          message: response.message || GENERIC_MESSAGE
        };
      }),
      catchError((error) => {
        console.warn('Error sending reset instructions:', error);
        // Show generic message even on error to prevent user enumeration
        // Return as observable of success (not error) to show success toast
        this.updateAuthState({ loading: false, error: null });
        return of({
          success: true,
          message: GENERIC_MESSAGE
        });
      })
    );
  }

  // Reset password
  resetPassword(data: ResetPasswordData): Observable<AuthResponse> {
    this.updateAuthState({ loading: true, error: null });

    return this.ApiResponse.post<any>(this.API_URL + '/auth/update/forgotpassword', data).pipe(
      map((response: any) => {
        this.updateAuthState({ loading: false });
        if (!response.status) {
          this.updateAuthState({ error: response.msg || 'Password reset failed' });
          throw { // NOSONAR
            success: false,  // NOSONAR
            message: response.msg || 'Password reset failed' // NOSONAR
          };
        }
        return {
          success: true,
          message: response.msg || 'Password reset successfully'
        };
      }),
      catchError((error) => {
        console.warn('Error resetting password:', error);
        const errorMessage = error.message || 'Failed to reset password. Please try again.';
        this.updateAuthState({ loading: false, error: errorMessage });
        return throwError(() => ({
          success: false,
          message: errorMessage
        }));
      })
    );
  }

  // Logout
  logout(reason?: string): Promise<void> {
    // Discard any pending single-session switch state.
    this.pendingSwitch = null;
    this.pendingOtpResponse = null;

    localStorage.removeItem('currentUser');
    sessionStorage.removeItem('currentUser');
    sessionStorage.removeItem('USER_TOKEN');
    sessionStorage.removeItem('REF_TOKEN');
    localStorage.removeItem('user_id');
    localStorage.removeItem('user');
    localStorage.removeItem('breadcrumspreviousUrl');
    localStorage.removeItem('ROLE');
    localStorage.removeItem('isAuthenticated');
    localStorage.removeItem('payflow-active-user');
    
    // Make API call to clear httpOnly cookies on the server
    const done = new Promise<void>((resolve) => {
      this.http.post(this.API_URL + '/auth/logout', {}, { withCredentials: true })
        .subscribe({
          next: () => { console.log('Cookies cleared on server'); resolve(); },
          error: (err) => { console.warn('Error clearing cookies:', err); resolve(); }
        });
    });

    // Build query params: include reason if provided
    const queryParams: Record<string, string> = {};
    if (reason === 'unauthorized') {
      queryParams['reason'] = 'unauthorized';
    }
    
    this.router.navigate(['/auth/login'], { queryParams });
    return done;
  }





  // Get current user
  getCurrentUser(): User | null {
    return this.authStateSubject.value.user || null;
  }

  // Check if authenticated
  isAuthenticated(): boolean {
    return this.authStateSubject.value.isAuthenticated;
  }

  // Legacy method for backward compatibility
  isLoggedIn(): boolean {
    return this.isAuthenticated();
  }

  // Token management methods (for interceptor compatibility)
  // Note: Tokens are now stored in httpOnly cookies on the server
  // These methods are kept for backwards compatibility but should not be used for new code
  getToken(): string | null {
    // Tokens are now in httpOnly cookies, not accessible from JavaScript
    // This is kept for backwards compatibility during migration
    // Return null to indicate tokens are managed by cookies
    return null;
  }

  private setToken(token: string): void {
    // Tokens are now stored in httpOnly cookies by the server
    // This method is no longer needed but kept for backwards compatibility
    // Do nothing - cookies are set by the server
  }

  private setUserState(isAuthenticated: boolean, email?: string): void {
    localStorage.setItem('isAuthenticated', JSON.stringify(isAuthenticated));
    // Persist active user email so the no-flash theme script in index.html
    // can apply per-user theme on the very next page load.
    if (isAuthenticated && email) {
      localStorage.setItem('payflow-active-user', email);
    }
  }

  getRefreshToken(): string | null {
    // Refresh tokens are now in httpOnly cookies, not accessible from JavaScript
    // This is kept for backwards compatibility during migration
    return null;
  }

  private setRefreshToken(token: string): void {
    // Refresh tokens are now stored in httpOnly cookies by the server
    // This method is no longer needed but kept for backwards compatibility
    // Do nothing - cookies are set by the server
  }

  // Refresh token method (for interceptor compatibility)
  refreshToken(): Observable<{ accessToken: string, refreshToken: string, user: User | null }> {
    // Refresh token is now in httpOnly cookie, sent automatically by browser
    // No need to manually add it to headers
    
    const reqHeader = new HttpHeaders({
      'Content-Type': 'application/json'
      // Removed 'x-refresh-token' header - cookie is sent automatically
    });

    return this.ApiResponse.post<RefreshTokenResponse>(this.API_URL + '/auth/refresh-token',
      {}, // Empty body - refresh token is in cookie
      { headers: reqHeader, withCredentials: true } // withCredentials: true to send cookies
    ).pipe(
      map((apiResponse: ApiResponse<RefreshTokenResponse>) => {
        // Handle both direct response and wrapped ApiResponse
        const tokens = apiResponse.data || apiResponse;

        const response = {
          accessToken: tokens.enc_token || '', // tokens live in httpOnly cookies only
          refreshToken: '', // Empty since it's in httpOnly cookie
          user: this.getCurrentUser()
        };

        // Don't store token in localStorage - it's in httpOnly cookie
        // this.setToken(tokens.enc_token);
        return response;
      }),
      catchError((error: Error) => {
        this.logout('Session expired');
        return throwError(() => error);
      })
    );
  }
}
