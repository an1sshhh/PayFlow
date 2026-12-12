import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree,
  provideRouter,
} from '@angular/router';
import { Observable, firstValueFrom, isObservable, of } from 'rxjs';

import { User } from '../models/auth.model';
import { AuthService } from '../services/auth.service';
import { UserService } from '../services/user.service';
import { adminPermissionGuard } from './admin-permission.guard';

const analyst: User = {
  id: 'usr_1',
  email: 'analyst@example.test',
  name: 'Analyst',
  role: 'analyst',
  merchantId: 'mer_1',
  status: 'ACTIVE',
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('adminPermissionGuard', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { ensureSession: () => of(true) } },
      ],
    });
    TestBed.inject(UserService).setSession({
      user: analyst,
      merchant: { id: 'mer_1', name: 'Demo', slug: 'demo', status: 'ACTIVE' },
      permissions: [
        { parentLabel: 'Dashboard', childLabel: 'Overview', canView: true, canWrite: false },
        { parentLabel: 'Payments', childLabel: 'Transactions', canView: true, canWrite: false },
      ],
    });
  });

  async function run(data: Record<string, unknown>): Promise<boolean | UrlTree> {
    const route = { data } as unknown as ActivatedRouteSnapshot;
    const result = TestBed.runInInjectionContext(() =>
      adminPermissionGuard(route, {} as RouterStateSnapshot),
    );
    return isObservable(result)
      ? firstValueFrom(result as Observable<boolean | UrlTree>)
      : (result as boolean | UrlTree);
  }

  it('allows a page the role may view', async () => {
    expect(await run({ permission: { parentLabel: 'Payments', childLabel: 'Transactions' } })).toBe(
      true,
    );
  });

  it('redirects to the dashboard when the role may not view the page', async () => {
    const result = await run({ permission: { parentLabel: 'Admin', childLabel: 'Merchants' } });
    expect(result instanceof UrlTree).toBe(true);
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/dashboard');
  });

  it('honours data.roles', async () => {
    const result = await run({ roles: ['admin'] });
    expect(result instanceof UrlTree).toBe(true);
  });
});
