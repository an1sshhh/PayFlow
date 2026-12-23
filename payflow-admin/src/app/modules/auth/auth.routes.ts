import { Routes } from '@angular/router';

import { guestGuard } from '../../shared/guards/guest.guard';

export const AUTH_ROUTES: Routes = [
  { path: '', redirectTo: 'login', pathMatch: 'full' },
  {
    path: 'login',
    canActivate: [guestGuard],
    title: 'Log in - PayFlow',
    loadComponent: () => import('./login/login.component').then((c) => c.LoginComponent),
  },
  {
    path: 'forgot-password',
    canActivate: [guestGuard],
    title: 'Forgot password - PayFlow',
    loadComponent: () =>
      import('./forgot-password/forgot-password.component').then(
        (c) => c.ForgotPasswordComponent,
      ),
  },
  {
    path: 'otp-verification',
    canActivate: [guestGuard],
    title: 'Verification code - PayFlow',
    loadComponent: () =>
      import('./otp-verification/otp-verification.component').then(
        (c) => c.OtpVerificationComponent,
      ),
  },
  {
    // Public one-time link from the reset email; works whether or not a session exists.
    path: 'reset-password/:id',
    title: 'Reset password - PayFlow',
    loadComponent: () =>
      import('./reset-password/reset-password.component').then((c) => c.ResetPasswordComponent),
  },
  {
    // Public one-time link sent to a new merchant user.
    path: 'merchant-change-password/:id',
    title: 'Set your password - PayFlow',
    loadComponent: () =>
      import('./merchant-change-password/merchant-change-password.component').then(
        (c) => c.MerchantChangePasswordComponent,
      ),
  },
];
