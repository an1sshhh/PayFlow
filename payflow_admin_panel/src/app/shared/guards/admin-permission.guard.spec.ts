import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree,
  provideRouter,
} from '@angular/router';
import { Observable, firstValueFrom, isObservable, of } from 'rxjs';

import { Permission, User, UserRole } from '../models/auth.model';
import { AuthService } from '../services/auth.service';
import { UserService } from '../services/user.service';
import { adminPermissionGuard } from './admin-permission.guard';

function userWith(role: UserRole): User {
  return {
    id: 'usr_1',
    email: `${role}@example.test`,
    name: role,
    role,
    merchantId: role === 'merchant' ? 'mer_1' : null,
    status: 'ACTIVE',
    lastLoginAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const merchantPermissions: Permission[] = [
  { parentLabel: 'Dashboard', childLabel: 'Overview', canView: true, canWrite: false },
  { parentLabel: 'Payments', childLabel: 'Transactions', canView: true, canWrite: true },
  { parentLabel: 'Routing', childLabel: 'Rules', canView: false, canWrite: false },
  { parentLabel: 'Admin', childLabel: 'Merchants', canView: false, canWrite: false },
  { parentLabel: 'Gateways', childLabel: 'Gateways', canView: false, canWrite: false },
];
const adminPermissions: Permission[] = [
  ...merchantPermissions.slice(0, 2),
  { parentLabel: 'Routing', childLabel: 'Rules', canView: true, canWrite: true },
  { parentLabel: 'Admin', childLabel: 'Merchants', canView: true, canWrite: true },
  { parentLabel: 'Gateways', childLabel: 'Gateways', canView: true, canWrite: false },
];
const superAdminPermissions: Permission[] = adminPermissions.map((p) =>
  p.childLabel === 'Gateways' ? { ...p, canWrite: true } : p,
);

describe('adminPermissionGuard', () => {
  function signIn(role: UserRole, permissions: Permission[]): void {
    TestBed.inject(UserService).setSession({
      user: userWith(role),
      merchant:
        role === 'merchant' ? { id: 'mer_1', name: 'Demo', slug: 'demo', status: 'ACTIVE' } : null,
      permissions,
    });
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { ensureSession: () => of(true) } },
      ],
    });
    signIn('merchant', merchantPermissions);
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

  it('refuses a merchant user the routing rules page', async () => {
    const result = await run({ permission: { parentLabel: 'Routing', childLabel: 'Rules' } });
    expect(result instanceof UrlTree).toBe(true);
  });

  it('refuses a merchant user the merchant list', async () => {
    const result = await run({ permission: { parentLabel: 'Admin', childLabel: 'Merchants' } });
    expect(result instanceof UrlTree).toBe(true);
  });

  it('allows an admin the merchant list', async () => {
    signIn('admin', adminPermissions);
    expect(await run({ permission: { parentLabel: 'Admin', childLabel: 'Merchants' } })).toBe(true);
  });

  it('allows a super admin the gateway configuration', async () => {
    signIn('super_admin', superAdminPermissions);
    expect(await run({ permission: { parentLabel: 'Gateways', childLabel: 'Gateways' } })).toBe(
      true,
    );
  });

  it('allows data.roles for a super admin and refuses a merchant user', async () => {
    signIn('super_admin', superAdminPermissions);
    expect(await run({ roles: ['super_admin'] })).toBe(true);
    signIn('merchant', merchantPermissions);
    expect((await run({ roles: ['super_admin'] })) instanceof UrlTree).toBe(true);
  });
});
