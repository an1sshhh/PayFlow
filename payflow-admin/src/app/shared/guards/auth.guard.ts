import { Injectable } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  CanActivate,
  Router,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { AuthService } from '../services/auth.service';

/**
 * Allows a route only for a signed-in user. After a page reload it restores the session
 * (`GET /auth/me`) before the route activates, so pages can rely on UserService.
 * Everybody else is sent to the login page, which returns them to the requested URL.
 */
@Injectable({ providedIn: 'root' })
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly router: Router,
  ) {}

  canActivate(
    _route: ActivatedRouteSnapshot,
    state: RouterStateSnapshot,
  ): Observable<boolean | UrlTree> {
    return this.auth
      .ensureSession()
      .pipe(map((ready) => (ready ? true : this.loginUrl(state.url))));
  }

  private loginUrl(returnUrl: string): UrlTree {
    const queryParams: Record<string, string> = {};
    // A saved token can outlive API availability. Let login render without bouncing back.
    if (this.auth.isAuthenticated()) {
      queryParams['reason'] = 'session-unavailable';
    }
    if (returnUrl && returnUrl !== '/' && !returnUrl.startsWith('/auth')) {
      queryParams['returnUrl'] = returnUrl;
    }
    return this.router.createUrlTree(['/auth/login'], { queryParams });
  }
}
