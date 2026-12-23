import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import {
  MERCHANT_ROLES,
  USER_STATUS_LABELS,
  ApiResponse,
  IdOnly,
  Merchant,
  SelectOption,
  User,
  UserStatus,
} from '../shared/models';
import { ApiService, toData } from '../shared/services';
import {
  buildUserListParams,
  BulkDeleteResult,
  runSequentialDeletes,
  UserListFilters,
} from '../shared/utils';
import {
  DeletedUser,
  DeletedUserListFilters,
  RestoreUsersBody,
  USER_STATUS_FILTER_OPTIONS,
  UserStatusFilter,
} from '../user-management/user-management.models';
import { buildDeletedUserBody } from '../user-management/user-management.service';
import {
  MerchantAccessMenu,
  MerchantTerminal,
  MerchantUserExtras,
  MerchantUserExtrasBody,
  TerminalFilterBody,
  buildAccessPayload,
} from './merchant-user-management.models';

/** Planned endpoints (reference paths): the page reports their errors itself. */
const PLANNED = { skipErrorToast: true, skipMerchantScope: true } as const;

/** Body of `POST /core/users` for a merchant user. */
export interface CreateMerchantUserBody {
  name: string;
  email: string;
  password: string;
  merchantId: string;
}

/** Body of `PATCH /core/users/:id` from this screen (email and merchant never change). */
export interface UpdateMerchantUserBody {
  name?: string;
  status?: UserStatus;
}

export interface PersonName {
  firstName: string;
  lastName: string;
}

/** "Asha Rao Iyer" -> { firstName: 'Asha', lastName: 'Rao Iyer' } (split on the first space). */
export function splitName(name: string | null | undefined): PersonName {
  const trimmed = (name ?? '').trim().replace(/\s+/g, ' ');
  const space = trimmed.indexOf(' ');
  if (space === -1) {
    return { firstName: trimmed, lastName: '' };
  }
  return { firstName: trimmed.slice(0, space), lastName: trimmed.slice(space + 1) };
}

export function joinName(firstName: string, lastName: string): string {
  return [firstName, lastName]
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join(' ');
}

/** Merchant select options; suspended merchants cannot receive new users. */
export function merchantSelectOptions(
  merchants: readonly Merchant[],
  disableSuspended: boolean,
): SelectOption[] {
  return merchants.map((merchant) => ({
    value: merchant.id,
    label: merchant.status === 'SUSPENDED' ? `${merchant.name} (suspended)` : merchant.name,
    disabled: disableSuspended && merchant.status === 'SUSPENDED',
  }));
}

/**
 * Masters > Merchant User Management: users with the `merchant` role (CONTRACT 13.3). The
 * merchant filter travels as `?merchantId=`; the top-bar scope is skipped so the page decides.
 */
@Injectable({ providedIn: 'root' })
export class MerchantUserManagementService {
  private readonly api = inject(ApiService);

  list(filters: UserListFilters): Observable<ApiResponse<User[]>> {
    return this.api.get<User[]>('users', buildUserListParams(filters, MERCHANT_ROLES), {
      skipMerchantScope: true,
    });
  }

  get(id: string): Observable<User> {
    return this.api
      .get<User>(`users/${encodeURIComponent(id)}`, null, { skipMerchantScope: true })
      .pipe(toData());
  }

  create(body: CreateMerchantUserBody): Observable<ApiResponse<User>> {
    return this.api.post<User>(
      'users',
      { ...body, role: 'merchant' },
      { skipErrorToast: true, skipMerchantScope: true },
    );
  }

  update(id: string, body: UpdateMerchantUserBody): Observable<ApiResponse<User>> {
    return this.api.patch<User>(`users/${encodeURIComponent(id)}`, body, {
      skipErrorToast: true,
      skipMerchantScope: true,
    });
  }

  remove(id: string): Observable<ApiResponse<IdOnly>> {
    return this.api.delete<IdOnly>(`users/${encodeURIComponent(id)}`, null, {
      skipErrorToast: true,
      skipMerchantScope: true,
    });
  }

  removeMany(ids: readonly string[]): Observable<BulkDeleteResult> {
    return runSequentialDeletes(ids, (id) => this.remove(id));
  }

  /** Soft-deleted merchant users (planned: `POST base/filter`, model `merchant_login`). */
  listDeleted(filters: DeletedUserListFilters): Observable<ApiResponse<DeletedUser[]>> {
    return this.api.post<DeletedUser[]>(
      'base/filter',
      buildDeletedUserBody('merchant_login', MERCHANT_ROLES, filters),
      PLANNED,
    );
  }

  /** Restores soft-deleted merchant users (planned: `POST base/merchant-user/restore`). */
  restoreMany(ids: readonly string[]): Observable<ApiResponse<unknown>> {
    const body: RestoreUsersBody = { ids: [...ids] };
    return this.api.post<unknown>('base/merchant-user/restore', body, PLANNED);
  }

  /** Pages of the merchant panel menu (planned: `GET auth/get/merchantAccess/list`). */
  accessMenus(): Observable<MerchantAccessMenu[]> {
    return this.api
      .get<MerchantAccessMenu[]>('auth/get/merchantAccess/list', null, PLANNED)
      .pipe(map((response) => response.data ?? []));
  }

  /** Terminals of one merchant (planned: `POST base/filter`, model `terminals`). */
  terminals(merchantId: string): Observable<SelectOption[]> {
    const body: TerminalFilterBody = {
      model: 'terminals',
      filters: { merchantId },
      page: 1,
      limit: 100,
      sort: '-createdAt',
    };
    return this.api
      .post<MerchantTerminal[]>('base/filter', body, PLANNED)
      .pipe(
        map((response) =>
          (response.data ?? []).map((terminal) => ({ value: terminal.id, label: terminal.name })),
        ),
      );
  }

  /** Phone, panel role, terminals, lock and access of a merchant user (planned: `POST base/usercreate`). */
  saveExtras(
    id: string,
    extras: MerchantUserExtras,
    menus: readonly MerchantAccessMenu[],
    terminalOptions: readonly SelectOption[],
  ): Observable<ApiResponse<unknown>> {
    const { access, hierarchy } = buildAccessPayload(menus, new Set(extras.access));
    const body: MerchantUserExtrasBody = {
      model: 'merchant_login',
      data: {
        _id: id,
        phone_no: extras.phoneNo.trim() || null,
        role: extras.role,
        terminal: extras.terminalIds.map((terminalId) => ({
          _id: terminalId,
          name: terminalOptions.find((option) => option.value === terminalId)?.label ?? terminalId,
        })),
        locked: extras.locked,
        access,
        access_hierarchy: hierarchy,
      },
    };
    return this.api.post<unknown>('base/usercreate', body, PLANNED);
  }

  /** Status filter of the list: Active, Suspended, Deleted. */
  statusFilterOptions(): SelectOption<UserStatusFilter>[] {
    return [...USER_STATUS_FILTER_OPTIONS];
  }

  statusOptions(): SelectOption<UserStatus>[] {
    return [
      { value: 'ACTIVE', label: USER_STATUS_LABELS.ACTIVE },
      { value: 'DISABLED', label: USER_STATUS_LABELS.DISABLED },
    ];
  }

  merchantName(merchantId: string | null, merchants: readonly Merchant[]): string {
    if (!merchantId) {
      return '-';
    }
    return merchants.find((merchant) => merchant.id === merchantId)?.name ?? merchantId;
  }
}
