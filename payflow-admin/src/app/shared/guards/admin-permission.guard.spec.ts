import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import { Observable, firstValueFrom, isObservable, of } from 'rxjs';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../../app.permissions';
import { Permission, User, UserRole } from '../models/auth.model';
import { AuthService } from '../services/auth.service';
import { UserService } from '../services/user.service';
import { adminPermissionGuard } from './admin-permission.guard';
import { AuthGuard } from './auth.guard';
import { guestGuard } from './guest.guard';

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

type Grant = 'view' | 'write' | 'none';

/** The API matrix (payflow-server/src/types/permissions.js) for one role. */
function matrix(grants: Partial<Record<keyof typeof PAGE_PERMISSIONS, Grant>>): Permission[] {
  return (Object.keys(PAGE_PERMISSIONS) as (keyof typeof PAGE_PERMISSIONS)[]).map((key) => {
    const grant = grants[key] ?? 'none';
    return {
      ...PAGE_PERMISSIONS[key],
      canView: grant !== 'none',
      canWrite: grant === 'write',
    };
  });
}

const merchantPermissions = matrix({
  dashboard: 'view',
  transactions: 'write',
  testPayment: 'write',
  refunds: 'write',
  webhooks: 'write',
  webhookDeliveries: 'write',
  ledger: 'view',
  ledgerTransactions: 'view',
  settings: 'view',
  paymentConfiguration: 'view',
});
const adminPermissions = matrix({
  dashboard: 'view',
  transactions: 'write',
  testPayment: 'write',
  refunds: 'write',
  gatewayConfig: 'view',
  gatewayPerformance: 'view',
  webhooks: 'write',
  webhookDeliveries: 'write',
  ledger: 'view',
  ledgerTransactions: 'view',
  settlements: 'view',
  reconciliation: 'view',
  settings: 'write',
  paymentConfiguration: 'write',
  users: 'write',
  merchants: 'write',
  activityLog: 'view',
});
const superAdminPermissions = adminPermissions.map((p) =>
  ['Gateways', 'Reconciliation'].includes(p.parentLabel) && p.childLabel !== 'Performance'
    ? { ...p, canWrite: true }
    : p,
);

describe('adminPermissionGuard', () => {
  let sessionReady = true;

  function signIn(role: UserRole, permissions: Permission[]): void {
    TestBed.inject(UserService).setSession({
      user: userWith(role),
      merchant:
        role === 'merchant' ? { id: 'mer_1', name: 'Demo', slug: 'demo', status: 'ACTIVE' } : null,
      permissions,
    });
  }

  beforeEach(() => {
    sessionReady = true;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { ensureSession: () => of(sessionReady) } },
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

  function expectRefused(result: boolean | UrlTree): void {
    expect(result instanceof UrlTree).toBe(true);
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe(
      '/auth/login?reason=unauthorized',
    );
  }

  it('allows a route without permission metadata', async () => {
    expect(await run({})).toBe(true);
  });

  it('allows a menu page the role may view', async () => {
    expect(await run({ permission: MENU_PERMISSIONS.transactions })).toBe(true);
    expect(await run({ permission: MENU_PERMISSIONS.webhooks })).toBe(true);
    expect(await run({ permission: MENU_PERMISSIONS.merchantConfig })).toBe(true);
  });

  it('sends a refused user to the login page with reason=unauthorized', async () => {
    expectRefused(await run({ permission: MENU_PERMISSIONS.merchants }));
  });

  it('refuses a merchant user the staff menu pages', async () => {
    expectRefused(await run({ permission: MENU_PERMISSIONS.settlements }));
    expectRefused(await run({ permission: MENU_PERMISSIONS.reconciliation }));
    expectRefused(await run({ permission: MENU_PERMISSIONS.profitAndLoss }));
    expectRefused(await run({ permission: MENU_PERMISSIONS.merchantUsers }));
  });

  it('falls back to the API permissions for a pair that is not in the menu', async () => {
    expect(await run({ permission: PAGE_PERMISSIONS.testPayment })).toBe(true);
    expect(await run({ permission: PAGE_PERMISSIONS.webhookDeliveries })).toBe(true);
    expectRefused(await run({ permission: PAGE_PERMISSIONS.merchants }));
  });

  it('refuses an unknown pair', async () => {
    expectRefused(await run({ permission: { parentLabel: 'Nope', childLabel: 'Nothing' } }));
  });

  it('honours data.roles', async () => {
    expectRefused(await run({ roles: ['admin'] }));
  });

  it('allows an admin the merchant list and the reports', async () => {
    signIn('admin', adminPermissions);
    expect(await run({ permission: MENU_PERMISSIONS.merchants })).toBe(true);
    expect(await run({ permission: MENU_PERMISSIONS.reportSettlements })).toBe(true);
    expect(await run({ permission: MENU_PERMISSIONS.profitAndLoss })).toBe(true);
    expect(await run({ permission: MENU_PERMISSIONS.activityLog })).toBe(true);
  });

  it('allows a super admin the acquirer configuration', async () => {
    signIn('super_admin', superAdminPermissions);
    expect(await run({ permission: MENU_PERMISSIONS.acquirerConfig })).toBe(true);
  });

  it('allows data.roles for a super admin and refuses a merchant user', async () => {
    signIn('super_admin', superAdminPermissions);
    expect(await run({ roles: ['super_admin'] })).toBe(true);
    signIn('merchant', merchantPermissions);
    expectRefused(await run({ roles: ['super_admin'] }));
  });

  it('sends the user to the login page without a session', async () => {
    sessionReady = false;
    const result = await run({ permission: MENU_PERMISSIONS.transactions });
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/auth/login');
  });
});

describe('guestGuard', () => {
  let authenticated = true;

  beforeEach(() => {
    authenticated = true;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { isAuthenticated: () => authenticated, ensureSession: () => of(false) } },
      ],
    });
  });

  function run(query: Record<string, string>): boolean | UrlTree {
    const route = { queryParamMap: convertToParamMap(query) } as ActivatedRouteSnapshot;
    return TestBed.runInInjectionContext(
      () => guestGuard(route, {} as RouterStateSnapshot) as boolean | UrlTree,
    );
  }

  it('sends a signed-in user to the dashboard', () => {
    const result = run({});
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/dashboard');
  });

  it('lets the login page through for unauthorized, expired and password-changed', () => {
    expect(run({ reason: 'unauthorized' })).toBe(true);
    expect(run({ reason: 'expired' })).toBe(true);
    expect(run({ reason: 'password-changed' })).toBe(true);
  });

  it('renders login when a saved token cannot restore the session', async () => {
    const redirect = await firstValueFrom(
      TestBed.inject(AuthGuard).canActivate({} as ActivatedRouteSnapshot, {
        url: '/transactions',
      } as RouterStateSnapshot),
    );
    expect(redirect).toBeInstanceOf(UrlTree);
    if (redirect instanceof UrlTree) {
      expect(redirect.queryParams['returnUrl']).toBe('/transactions');
      expect(run(redirect.queryParams)).toBe(true);
    }
  });

  it('allows a signed-out visitor', () => {
    authenticated = false;
    expect(run({})).toBe(true);
  });
});
