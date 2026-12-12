import { Injectable, computed, signal } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map, tap } from 'rxjs/operators';

import {
  AuthProfile,
  AuthSession,
  Permission,
  RoutePermission,
  SessionMerchant,
  User,
  UserRole,
} from '../models/auth.model';
import { SelectOption } from '../models/common.model';
import { Merchant } from '../models/merchant.model';
import { ApiService } from './api.service';
import { StorageKeys, StorageService } from './storage.service';

/**
 * Who is signed in and what they may do.
 *
 * - `user`, `role`, `merchant`, `permissions` come from the auth session.
 * - Merchant context: owners, developers and analysts always work inside their own merchant.
 *   A platform admin picks a merchant in the top bar (`selectMerchant`); `null` means
 *   "all merchants". AuthInterceptor sends the selection as `X-Merchant-Id`.
 * - Permissions: `canView(parent, child)` / `canWrite(parent, child)` with the labels used in
 *   the route data (`data.permission`). Hide write actions when `canWrite` is false.
 */
@Injectable({ providedIn: 'root' })
export class UserService {
  private readonly currentUser = signal<User | null>(null);
  private readonly ownMerchant = signal<SessionMerchant | null>(null);
  private readonly grantedPermissions = signal<Permission[]>([]);
  private readonly selectedMerchant = signal<string | null>(null);
  private readonly merchantList = signal<Merchant[]>([]);
  private readonly merchantsBusy = signal(false);

  readonly user = this.currentUser.asReadonly();
  readonly permissions = this.grantedPermissions.asReadonly();
  readonly role = computed<UserRole | null>(() => this.currentUser()?.role ?? null);
  readonly isAdmin = computed(() => this.currentUser()?.role === 'admin');
  readonly isLoggedIn = computed(() => this.currentUser() !== null);

  /** The signed-in user's own merchant (`null` for admins). */
  readonly merchant = this.ownMerchant.asReadonly();

  /** Admin only: the merchant picked in the top bar, `null` = all merchants. */
  readonly selectedMerchantId = this.selectedMerchant.asReadonly();

  /**
   * The merchant every request is scoped to: the user's own merchant, or the admin's
   * selection. `null` = an admin looking at all merchants.
   */
  readonly activeMerchantId = computed<string | null>(() =>
    this.isAdmin() ? this.selectedMerchant() : (this.currentUser()?.merchantId ?? null),
  );

  /** True when an admin has not picked a merchant: lists should show a merchant column. */
  readonly isAllMerchants = computed(() => this.isAdmin() && this.selectedMerchant() === null);

  /** Admin only: merchants for the top bar selector. */
  readonly merchants = this.merchantList.asReadonly();
  readonly merchantsLoading = this.merchantsBusy.asReadonly();
  readonly merchantOptions = computed<SelectOption[]>(() =>
    this.merchantList().map((merchant) => ({
      value: merchant.id,
      label: merchant.status === 'SUSPENDED' ? `${merchant.name} (suspended)` : merchant.name,
    })),
  );

  /** Display name of the active merchant context. */
  readonly activeMerchantName = computed(() => {
    if (!this.isAdmin()) {
      return this.ownMerchant()?.name ?? '';
    }
    const id = this.selectedMerchant();
    if (!id) {
      return 'All merchants';
    }
    return this.merchantList().find((merchant) => merchant.id === id)?.name ?? id;
  });

  constructor(
    private readonly storage: StorageService,
    private readonly api: ApiService,
  ) {}

  /** Called by AuthService after login, register, refresh and `GET /auth/me`. */
  setSession(session: AuthSession | AuthProfile): void {
    this.currentUser.set(session.user);
    this.ownMerchant.set(session.merchant);
    this.grantedPermissions.set(session.permissions ?? []);
    if (session.user.role === 'admin') {
      this.selectedMerchant.set(this.storage.get<string>(StorageKeys.SELECTED_MERCHANT));
    } else {
      this.selectedMerchant.set(null);
      this.storage.remove(StorageKeys.SELECTED_MERCHANT);
    }
  }

  /** Called on sign-out. */
  clear(): void {
    this.currentUser.set(null);
    this.ownMerchant.set(null);
    this.grantedPermissions.set([]);
    this.selectedMerchant.set(null);
    this.merchantList.set([]);
  }

  /** Admin only: switch the merchant context (`null` = all merchants). */
  selectMerchant(merchantId: string | null): void {
    if (!this.isAdmin()) {
      return;
    }
    const next = merchantId || null;
    this.selectedMerchant.set(next);
    if (next) {
      this.storage.set(StorageKeys.SELECTED_MERCHANT, next);
    } else {
      this.storage.remove(StorageKeys.SELECTED_MERCHANT);
    }
  }

  /** Admin only: loads the merchants offered by the top bar selector. */
  loadMerchants(): Observable<Merchant[]> {
    if (!this.isAdmin()) {
      return of([]);
    }
    this.merchantsBusy.set(true);
    return this.api
      .get<Merchant[]>(
        'merchants',
        { limit: 100, sort: 'name' },
        { skipMerchantScope: true, skipErrorToast: true },
      )
      .pipe(
        map((response) => response.data ?? []),
        tap((merchants) => {
          this.merchantList.set(merchants);
          const selected = this.selectedMerchant();
          if (selected && !merchants.some((merchant) => merchant.id === selected)) {
            // The remembered merchant no longer exists: fall back to "all merchants".
            this.selectMerchant(null);
          }
        }),
        catchError(() => of<Merchant[]>([])),
        finalize(() => this.merchantsBusy.set(false)),
      );
  }

  /** May the user open the page identified by these labels? */
  canView(parentLabel: string, childLabel: string): boolean {
    return this.find(parentLabel, childLabel)?.canView === true;
  }

  /** May the user use the page's mutating actions? */
  canWrite(parentLabel: string, childLabel: string): boolean {
    return this.find(parentLabel, childLabel)?.canWrite === true;
  }

  /** canView with a `{ parentLabel, childLabel }` entry (PAGE_PERMISSIONS in app.permissions.ts). */
  canViewPage(permission: RoutePermission): boolean {
    return this.canView(permission.parentLabel, permission.childLabel);
  }

  /** canWrite with a `{ parentLabel, childLabel }` entry (PAGE_PERMISSIONS in app.permissions.ts). */
  canWritePage(permission: RoutePermission): boolean {
    return this.canWrite(permission.parentLabel, permission.childLabel);
  }

  hasRole(...roles: UserRole[]): boolean {
    const role = this.role();
    return role !== null && roles.includes(role);
  }

  private find(parentLabel: string, childLabel: string): Permission | undefined {
    return this.grantedPermissions().find(
      (permission) =>
        permission.parentLabel === parentLabel && permission.childLabel === childLabel,
    );
  }
}
