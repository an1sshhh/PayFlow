import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs/operators';

import { RoutePermission, UserRole } from '../models/auth.model';
import { AuthService } from '../services/auth.service';
import { ToasterService } from '../services/toaster.service';
import { UserService } from '../services/user.service';

/**
 * Route-level RBAC guard for the panel screens.
 *
 * Reads `data.permission = { parentLabel, childLabel }` from the route and looks the pair up
 * in the permissions the API returned for the signed-in user's role (`canView`). A route can
 * additionally restrict roles with `data.roles = ['admin']`. A route without either is open
 * to every signed-in user.
 *
 * A refused user stays signed in and lands on the dashboard with an explanation.
 */
export const adminPermissionGuard: CanActivateFn = (route: ActivatedRouteSnapshot) => {
  const auth = inject(AuthService);
  const userService = inject(UserService);
  const toaster = inject(ToasterService);
  const router = inject(Router);

  const permission = route.data?.['permission'] as RoutePermission | undefined;
  const roles = route.data?.['roles'] as UserRole[] | undefined;

  if (!permission && !roles) {
    return true;
  }

  return auth.ensureSession().pipe(
    map((ready) => {
      if (!ready) {
        return router.createUrlTree(['/auth/login']);
      }
      const roleAllowed = !roles || roles.length === 0 || userService.hasRole(...roles);
      const viewAllowed =
        !permission || userService.canView(permission.parentLabel, permission.childLabel);
      if (roleAllowed && viewAllowed) {
        return true;
      }
      toaster.warning('You do not have access to that page.');
      return router.createUrlTree([firstAllowedUrl(userService)]);
    }),
  );
};

/** Where a refused user is sent: the dashboard when they may see it, else their settings. */
function firstAllowedUrl(userService: UserService): string {
  return userService.canView('Dashboard', 'Overview') ? '/dashboard' : '/settings';
}
