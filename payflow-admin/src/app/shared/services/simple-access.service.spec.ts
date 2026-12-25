import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../../app.permissions';
import { SIDE_MENU } from '../../layouts/sidebar/side-access.config';
import { Permission, User, UserRole } from '../models/auth.model';
import { AuthService } from './auth.service';
import { SimpleAccessService } from './simple-access.service';
import { UserService } from './user.service';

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

type Key = keyof typeof PAGE_PERMISSIONS;

function matrix(view: Key[], write: Key[]): Permission[] {
  return (Object.keys(PAGE_PERMISSIONS) as Key[]).map((key) => ({
    ...PAGE_PERMISSIONS[key],
    canView: view.includes(key),
    canWrite: write.includes(key),
  }));
}

const merchant = matrix(
  [
    'dashboard',
    'transactions',
    'testPayment',
    'refunds',
    'webhooks',
    'webhookDeliveries',
    'ledgerTransactions',
    'settings',
    'paymentConfiguration',
  ],
  ['transactions', 'testPayment', 'refunds', 'webhooks', 'webhookDeliveries'],
);
const admin = matrix(Object.keys(PAGE_PERMISSIONS) as Key[], [
  'transactions',
  'refunds',
  'webhooks',
  'settings',
  'paymentConfiguration',
  'users',
  'merchants',
]);

describe('SimpleAccessService', () => {
  let service: SimpleAccessService;
  let userService: UserService;

  function signIn(role: UserRole, permissions: Permission[]): void {
    userService.setSession({ user: userWith(role), merchant: null, permissions });
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { ensureSession: () => of(true) } },
      ],
    });
    service = TestBed.inject(SimpleAccessService);
    userService = TestBed.inject(UserService);
  });

  it('every menu label pair is a MENU_PERMISSIONS value and vice versa', () => {
    const menuPairs = SIDE_MENU.flatMap((entry) =>
      'children' in entry ? entry.children.map((child) => `${entry.label}/${child.label}`) : [],
    ).sort();
    const constantPairs = Object.values(MENU_PERMISSIONS)
      .map((p) => `${p.parentLabel}/${p.childLabel}`)
      .sort();
    expect(menuPairs).toEqual(constantPairs);
  });

  it('builds the merchant user tree from the API permissions', async () => {
    signIn('merchant', merchant);
    const tree = await firstValueFrom(service.loadUserAccess());
    expect(tree?.componentAccess.map((p) => p.label)).toEqual([
      'Dashboard',
      'Payments',
      'Configurations',
    ]);
    const payments = tree?.componentAccess.find((p) => p.label === 'Payments');
    expect(payments?.children.map((c) => c.label)).toEqual(['Transactions']);
    const configurations = tree?.componentAccess.find((p) => p.label === 'Configurations');
    expect(configurations?.children.map((c) => c.label)).toEqual([
      'Webhook Configuration',
      'Merchant Configuration',
    ]);
  });

  it('trims the access to the role rights', () => {
    signIn('merchant', merchant);
    expect(service.findChild('Payments', 'Transactions')?.access).toEqual([
      'View',
      'Edit',
      'Export',
      'Order Journey',
    ]);
    expect(service.can(MENU_PERMISSIONS.merchantConfig, 'View')).toBe(true);
    expect(service.can(MENU_PERMISSIONS.merchantConfig, 'Edit')).toBe(false);
    expect(service.can(MENU_PERMISSIONS.merchants, 'View')).toBe(false);

    signIn('admin', admin);
    expect(service.can(MENU_PERMISSIONS.merchantConfig, 'Edit')).toBe(true);
    expect(service.can(MENU_PERMISSIONS.acquirerConfig, 'View')).toBe(true);
    expect(service.can(MENU_PERMISSIONS.acquirerConfig, 'Edit')).toBe(false);
    expect(service.can(MENU_PERMISSIONS.users, 'Delete')).toBe(true);
    expect(service.can(MENU_PERMISSIONS.reportSettlements, 'Edit')).toBe(false);
  });

  it('getData emits the menu child (reference panel usage)', async () => {
    signIn('admin', admin);
    await firstValueFrom(service.loadUserAccess());
    const child = await firstValueFrom(service.getData('Masters', 'Activity Logs'));
    expect(child?.route).toBe('/activity-list');
    expect(child?.access).toEqual(['View']);
  });

  it('expands the parent of the active route and sets the connector flags', async () => {
    signIn('admin', admin);
    await firstValueFrom(service.loadUserAccess());
    service.updateMenuVisibilityByRoute('/activity-log?page=2');
    const parents = service.getCurrentUserAccess()?.componentAccess ?? [];
    expect(parents.filter((p) => p.expanded).map((p) => p.label)).toEqual(['Masters']);
    const masters = parents.find((p) => p.label === 'Masters');
    const flags = masters?.children.slice(0, 4).map((c) => [c.label, c.hideLine, c.hideArrow]);
    expect(flags).toEqual([
      ['Payment Methods', false, true],
      ['User Management', false, true],
      ['Activity Logs', true, false],
      ['Bin List', true, true],
    ]);
  });

  it('keeps the dashboard as a direct link without a submenu', async () => {
    signIn('admin', admin);
    await firstValueFrom(service.loadUserAccess());
    const dashboard = () => service.access()?.componentAccess[0];
    expect(dashboard()).toEqual({
      label: 'Dashboard',
      icon: 'dashboard',
      route: '/dashboard',
      expanded: false,
      children: [],
    });
    service.updateMenuVisibilityByRoute('/transactions');
    service.updateMenuVisibilityByRoute('/dashboard?currency=INR');
    expect(service.active()).toEqual({ parentLabel: 'Dashboard', childLabel: null });
    expect(service.access()?.componentAccess.some((p) => p.expanded)).toBe(false);
  });

  it('hides the dashboard link from a role that may not view it', async () => {
    signIn('admin', matrix(['transactions'], []));
    const tree = await firstValueFrom(service.loadUserAccess());
    expect(tree?.componentAccess.map((p) => p.label)).toEqual(['Payments']);
  });

  it('prefers the longest matching route', async () => {
    signIn('admin', admin);
    await firstValueFrom(service.loadUserAccess());
    service.updateMenuVisibilityByRoute('/reports/settlements');
    const parents = service.getCurrentUserAccess()?.componentAccess ?? [];
    expect(parents.filter((p) => p.expanded).map((p) => p.label)).toEqual(['Reports']);
    service.updateMenuVisibilityByRoute('/merchant-route/edit/mer_1');
    expect(
      service
        .getCurrentUserAccess()
        ?.componentAccess.filter((p) => p.expanded)
        .map((p) => p.label),
    ).toEqual(['Merchant Management']);
  });

  it('opens no group and marks nothing active on a page without a menu entry', async () => {
    signIn('admin', admin);
    // The test router sits on '/', which no menu child matches (like /profile).
    await firstValueFrom(service.loadUserAccess());
    expect(service.access()?.componentAccess.some((p) => p.expanded)).toBe(false);
    expect(service.active()).toBeNull();

    service.updateMenuVisibilityByRoute('/transactions');
    expect(service.active()).toEqual(MENU_PERMISSIONS.transactions);
    service.updateMenuVisibilityByRoute('/profile');
    expect(service.active()).toBeNull();
  });

  it('toggles and collapses parents', async () => {
    signIn('admin', admin);
    await firstValueFrom(service.loadUserAccess());
    service.toggleParent('Masters');
    expect(service.access()?.componentAccess.find((p) => p.label === 'Masters')?.expanded).toBe(
      true,
    );
    service.collapseAll();
    expect(service.access()?.componentAccess.some((p) => p.expanded)).toBe(false);
  });

  it('clears the tree on sign-out', async () => {
    signIn('admin', admin);
    await firstValueFrom(service.loadUserAccess());
    userService.clear();
    TestBed.tick();
    expect(service.getCurrentUserAccess()).toBeNull();
    expect(service.can(MENU_PERMISSIONS.transactions, 'View')).toBe(false);
  });
});
