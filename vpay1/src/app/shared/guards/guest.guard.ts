import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivateFn, Router } from '@angular/router';

import { AuthService } from '../services/auth.service';

/**
 * Login page reasons that must be shown even while a session exists: a refused page
 * (adminPermissionGuard), an idle timeout and a password change.
 */
export const LOGIN_PASS_THROUGH_REASONS: readonly string[] = [
  'unauthorized',
  'expired',
  'password-changed',
];

/** Keeps signed-in users away from the login page, except for the reasons above. */
export const guestGuard: CanActivateFn = (route: ActivatedRouteSnapshot) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const reason = route.queryParamMap.get('reason');
  if (reason && LOGIN_PASS_THROUGH_REASONS.includes(reason)) {
    return true;
  }
  return auth.isAuthenticated() ? router.createUrlTree(['/dashboard']) : true;
};
