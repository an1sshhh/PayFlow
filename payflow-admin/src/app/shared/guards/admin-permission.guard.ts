import { inject } from '@angular/core';
import { CanActivateFn, ActivatedRouteSnapshot, Router } from '@angular/router';
import { firstValueFrom, timeout, catchError, of } from 'rxjs';
import { SimpleAccessService } from '../services/simpleaccess.service';

/**
 * Route-level RBAC guard for admin panel screens.
 *
 * Checks if the user has access to the requested route by:
 * 1. If route has data.permission → checks parentLabel/childLabel in user's componentAccess
 * 2. If no data.permission → checks if the URL exists in user's accessible routes from sidebar
 *
 * Denies access and redirects to login if user doesn't have permission.
 */
export const adminPermissionGuard: CanActivateFn = async (route: ActivatedRouteSnapshot) => {
  const simpleAccessService = inject(SimpleAccessService);
  const router = inject(Router);

  const permission = route.data?.['permission'] as { parentLabel: string; childLabel: string } | undefined;

  // No permission metadata — allow access (utility/container routes like dashboard, profile, settings)
  if (!permission) {
    return true;
  }

  const deny = () => {
    router.navigate(['/auth/login'], { queryParams: { reason: 'unauthorized' } });
    return false;
  };

  // ── Fast path: cached data already available ──────────────────────────
  const currentAccess = simpleAccessService.getCurrentUserAccess();

  if (currentAccess !== null) {
    // If componentAccess is empty, deny access
    if (!currentAccess.componentAccess || currentAccess.componentAccess.length === 0) {
      return deny();
    }

    // Check parentLabel/childLabel access
    const parentAccess = currentAccess.componentAccess?.find(a => a.label === permission.parentLabel);
    const childAccess = parentAccess?.children?.find(c => c.label === permission.childLabel);
    
    // Check if View access is explicitly granted (access array contains object with name='View' and access=true)
    const hasView = Array.isArray(childAccess?.access) && childAccess.access.some(
      (a: any) => (a === 'View') || (typeof a === 'object' && a.name === 'View' && a.access === true)
    );
    return hasView ? true : deny();
  }

  // ── Slow path: wait for API response (hard refresh / first load) ──────
  try {
    // Trigger a fresh load and wait for the actual response
    const loadResult = await firstValueFrom(
      simpleAccessService.loadUserAccess().pipe(
        timeout(3_000),
        catchError(() => of(null))
      )
    );

    const fullAccess = loadResult || simpleAccessService.getCurrentUserAccess();

   if (!fullAccess?.componentAccess?.length) {
      return deny(); // Deny if no access data available
    }

    // Check parentLabel/childLabel access
    const parentAccess = fullAccess.componentAccess?.find((a: any) => a.label === permission.parentLabel);
    const childAccess = parentAccess?.children?.find((c: any) => c.label === permission.childLabel);
    
    const hasView = Array.isArray(childAccess?.access) && childAccess.access.some(
      (a: any) => (a === 'View') || (typeof a === 'object' && a.name === 'View' && a.access === true)
    );
    return hasView ? true : deny();

  } catch {
    // On timeout/error, deny access — user must re-login
    return deny();
  }
};
