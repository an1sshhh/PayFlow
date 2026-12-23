import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivateFn, Router } from '@angular/router';
import { map } from 'rxjs/operators';

import { RoutePermission, UserRole } from '../models/auth.model';
import { AuthService } from '../services/auth.service';
import { SimpleAccessService } from '../services/simple-access.service';
import { UserService } from '../services/user.service';

/**
 * Route-level access guard for the panel pages.
 *
 * - A route without `data.permission` and `data.roles` is open to every signed-in user.
 * - `data.permission` is normally a MENU_PERMISSIONS pair (sidebar labels): the user needs
 *   'View' on that menu child (SimpleAccessService).
 * - A pair that is not in the menu is checked against the API permissions instead
 *   (`userService.canView`), so sub-routes may carry a PAGE_PERMISSIONS entry, e.g.
 *   `PAGE_PERMISSIONS.testPayment` or `PAGE_PERMISSIONS.webhookDeliveries`.
 * - `data.roles = ['super_admin']` additionally restricts roles.
 *
 * A refused user is sent to `/auth/login?reason=unauthorized` (guestGuard lets that through
 * while the session is still alive); without a session the user goes to `/auth/login`.
 */
export const adminPermissionGuard: CanActivateFn = (route: ActivatedRouteSnapshot) => {
  const auth = inject(AuthService);
  const userService = inject(UserService);
  const simpleAccess = inject(SimpleAccessService);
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
      const viewAllowed = !permission || mayView(permission, simpleAccess, userService);
      if (roleAllowed && viewAllowed) {
        return true;
      }
      return router.createUrlTree(['/auth/login'], { queryParams: { reason: 'unauthorized' } });
    }),
  );
};

function mayView(
  permission: RoutePermission,
  simpleAccess: SimpleAccessService,
  userService: UserService,
): boolean {
  if (simpleAccess.isMenuEntry(permission)) {
    return simpleAccess.can(permission, 'View');
  }
  return userService.canView(permission.parentLabel, permission.childLabel);
}
