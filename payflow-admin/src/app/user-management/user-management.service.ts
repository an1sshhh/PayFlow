import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import {
  ApiResponse,
  CreateUserRequest,
  IdOnly,
  MERCHANT_ROLES,
  ROLE_LABELS,
  STAFF_ROLES,
  SelectOption,
  USER_STATUS_LABELS,
  UpdateUserRequest,
  User,
  UserListQuery,
  UserRole,
  UserStatus,
} from '../shared/models';
import { ApiService, toData } from '../shared/services';
import {
  BulkDeleteResult,
  STAFF_PASSWORD_RULES,
  UserListFilters,
  buildUserListParams,
  generatePassword,
  runSequentialDeletes,
} from '../shared/utils';
import {
  DeletedUser,
  DeletedUserFilterBody,
  DeletedUserListFilters,
  RestoreUsersBody,
  StaffExtrasBody,
  USER_STATUS_FILTER_OPTIONS,
  UserCollection,
  UserExtras,
  UserStatusFilter,
} from './user-management.models';

/** Planned endpoints (reference paths); every call skips the toast and the merchant scope. */
const PLANNED = { skipErrorToast: true, skipMerchantScope: true } as const;

/** Deleted-users list body (planned `POST base/filter`). */
export function buildDeletedUserBody(
  model: UserCollection,
  roles: readonly UserRole[],
  filters: DeletedUserListFilters,
): DeletedUserFilterBody {
  const body: DeletedUserFilterBody = {
    model,
    filters: { isDeleted: true, role: roles },
    page: filters.page,
    limit: filters.limit,
    sort: '-deletedAt',
  };
  const search = filters.search.trim();
  if (search) {
    body.filters.q = search.slice(0, 100);
  }
  if (filters.merchantId) {
    body.filters.merchantId = filters.merchantId;
  }
  return body;
}

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  super_admin:
    'Runs the whole platform: every merchant, acquirers, reconciliation and staff users.',
  admin: 'Works across every merchant: payments, routing, merchants and merchant users.',
  merchant: 'Works inside one merchant: payments, refunds, webhooks and ledger.',
};

/**
 * Users of the panel (CONTRACT 13.3). Every call skips the top-bar merchant scope: the pages
 * name the merchant themselves, and a merchant-scoped request cannot reach a staff user.
 */
@Injectable({ providedIn: 'root' })
export class UserManagementService {
  private readonly api = inject(ApiService);

  list(params: UserListQuery): Observable<ApiResponse<User[]>> {
    return this.api.get<User[]>('users', params, { skipMerchantScope: true });
  }

  /** Staff list: Super Admins and Admins, newest first. */
  listStaff(filters: UserListFilters): Observable<ApiResponse<User[]>> {
    return this.list(buildUserListParams({ ...filters, merchantId: null }, STAFF_ROLES));
  }

  get(id: string): Observable<User> {
    return this.api
      .get<User>(`users/${encodeURIComponent(id)}`, null, { skipMerchantScope: true })
      .pipe(toData());
  }

  create(body: CreateUserRequest): Observable<ApiResponse<User>> {
    return this.api.post<User>('users', body, { skipErrorToast: true, skipMerchantScope: true });
  }

  update(id: string, body: UpdateUserRequest): Observable<ApiResponse<User>> {
    return this.api.patch<User>(`users/${encodeURIComponent(id)}`, body, {
      skipErrorToast: true,
      skipMerchantScope: true,
    });
  }

  resetPassword(id: string, newPassword: string): Observable<ApiResponse<User>> {
    return this.api.post<User>(
      `users/${encodeURIComponent(id)}/reset-password`,
      { newPassword },
      { skipErrorToast: true, skipMerchantScope: true },
    );
  }

  remove(id: string): Observable<ApiResponse<IdOnly>> {
    return this.api.delete<IdOnly>(`users/${encodeURIComponent(id)}`, null, {
      skipErrorToast: true,
      skipMerchantScope: true,
    });
  }

  /** Sequential DELETEs (no bulk endpoint); deleteOutcome() turns the result into a toast. */
  removeMany(ids: readonly string[]): Observable<BulkDeleteResult> {
    return runSequentialDeletes(ids, (id) => this.remove(id));
  }

  /** Soft-deleted staff users (planned: `POST base/filter`, model `user_management`). */
  listDeleted(filters: DeletedUserListFilters): Observable<ApiResponse<DeletedUser[]>> {
    return this.api.post<DeletedUser[]>(
      'base/filter',
      buildDeletedUserBody('user_management', STAFF_ROLES, filters),
      PLANNED,
    );
  }

  /** Restores soft-deleted staff users (planned: `POST base/admin-user/restore`). */
  restoreMany(ids: readonly string[]): Observable<ApiResponse<unknown>> {
    const body: RestoreUsersBody = { ids: [...ids] };
    return this.api.post<unknown>('base/admin-user/restore', body, PLANNED);
  }

  /** Phone number and account lock of a staff user (planned: `POST user_management/create`). */
  saveExtras(id: string, extras: UserExtras): Observable<ApiResponse<unknown>> {
    const body: StaffExtrasBody = {
      model: 'user_management',
      data: { _id: id, phone_no: extras.phoneNo.trim() || null, isLocked: extras.locked },
    };
    return this.api.post<unknown>('user_management/create', body, PLANNED);
  }

  /** Status filter of the list: Active, Suspended, Deleted. */
  statusFilterOptions(): SelectOption<UserStatusFilter>[] {
    return [...USER_STATUS_FILTER_OPTIONS];
  }

  /** Roles the signed-in user may assign: the Super Admin can assign admin and merchant, others only merchant users. */
  roleOptions(allRoles: boolean): SelectOption<UserRole>[] {
    const roles: readonly UserRole[] = allRoles ? ['admin', 'merchant'] : MERCHANT_ROLES;
    return roles.map((role) => ({
      value: role,
      label: ROLE_LABELS[role],
      description: ROLE_DESCRIPTIONS[role],
    }));
  }

  /** Only the server provisions the Super Admin. */
  staffRoleOptions(): SelectOption<UserRole>[] {
    return [{ value: 'admin', label: ROLE_LABELS.admin }];
  }

  statusOptions(): SelectOption<UserStatus>[] {
    return [
      { value: 'ACTIVE', label: USER_STATUS_LABELS.ACTIVE },
      { value: 'DISABLED', label: USER_STATUS_LABELS.DISABLED },
    ];
  }

  /**
   * Strong password from the browser's CSPRNG. It satisfies the API rule and every rule of the
   * staff checklist (specials limited to @$!%*?&, no runs, no common words).
   */
  generatePassword(length = 16): string {
    return generatePassword(length, STAFF_PASSWORD_RULES);
  }
}
