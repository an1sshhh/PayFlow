import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  FindByIdRequest,
  MerchantRole,
  MerchantRoleRow,
  MerchantRoleSaveRequest,
  MerchantRouteListQuery,
  MerchantRouteOption,
  RegistryListData,
  RoleFilterModel,
  RouteAccess,
  RoutePermission,
} from './merchant-roles.models';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

const MODEL = 'merchant_role';
const ROLE_FIELDS = ['name', 'desc', 'status', 'permissions'];
/** Active routes shown in the permission matrix. */
const ACTIVE_ROUTES_PAGE_SIZE = 100;

export const MERCHANT_ROLE_PAGE_SIZE = 10;

export const MERCHANT_ROLE_COLUMNS: PfTableColumn<MerchantRoleRow>[] = [
  { key: 'name', label: 'Name' },
  { key: 'desc', label: 'Description', emptyText: '-', hideOn: 'mobile' },
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: { Active: 'success', Inactive: 'neutral' } },
];

export const MERCHANT_ROLE_ACTIONS_COLUMN: PfTableColumn<MerchantRoleRow> = {
  key: 'actions',
  label: '',
  type: 'action',
  align: 'right',
};

export function emptyAccess(): RouteAccess {
  return { view: false, create: false, update: false, delete: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMerchantRole(value: unknown): value is MerchantRole {
  return isRecord(value) && typeof value['name'] === 'string';
}

/** `count` of `GET merchant-roles/:id/in-use` (top level or inside `data`). */
function usageCount(response: unknown): number {
  if (!isRecord(response)) {
    return 0;
  }
  const data = response['data'];
  const raw = isRecord(data) && 'count' in data ? data['count'] : response['count'];
  const count = Number(raw ?? 0);
  return Number.isFinite(count) ? count : 0;
}

/** Masters > Merchant Roles: list through `base/filter`, routes and saves through `merchant-*`. */
@Injectable({ providedIn: 'root' })
export class MerchantRolesService {
  private readonly api = inject(ApiService);

  list(page: number, limit: number): Observable<{ rows: MerchantRoleRow[]; pagination: Pagination | null }> {
    const body: RoleFilterModel = {
      model: MODEL,
      filters: {},
      sortby: 'createdAt',
      page,
      pagesize: limit,
      sortdirection: -1,
      fields: ROLE_FIELDS,
    };
    return this.api.post<RegistryListData<MerchantRole>>('base/filter', body, QUIET).pipe(
      map((response) => {
        const items = response.data?.items ?? [];
        const block = response.data?.pagination;
        const totalItems = response.pagination?.totalItems ?? block?.totalItems ?? items.length;
        const pagination: Pagination | null = totalItems
          ? {
              currentPage: response.pagination?.currentPage ?? block?.page ?? page,
              limit: response.pagination?.limit ?? block?.pagesize ?? limit,
              totalItems,
              totalPages: Math.max(1, Math.ceil(totalItems / limit)),
            }
          : null;
        return { rows: items.map((item) => this.toRow(item)), pagination };
      }),
    );
  }

  /** Active merchant routes, the rows of the permission matrix. */
  activeRoutes(): Observable<MerchantRouteOption[]> {
    const query: MerchantRouteListQuery = { status: true, pagesize: ACTIVE_ROUTES_PAGE_SIZE };
    return this.api
      .get<RegistryListData<MerchantRouteOption>>('merchant-routes/list', query, QUIET)
      .pipe(map((response) => response.data?.items ?? []));
  }

  /** Full role record; falls back to the list row when the API sends nothing usable. */
  findById(row: MerchantRoleRow): Observable<MerchantRole> {
    const body: FindByIdRequest = { id: row.id, model: MODEL, fields: ROLE_FIELDS };
    return this.api
      .post<unknown>('base/find/data/byid', body, QUIET)
      .pipe(map((response) => (isMerchantRole(response.data) ? { ...row.record, ...response.data } : row.record)));
  }

  create(body: MerchantRoleSaveRequest): Observable<ApiResponse<MerchantRole>> {
    return this.api.post<MerchantRole>('merchant-roles/create', body, QUIET);
  }

  update(id: string, body: MerchantRoleSaveRequest): Observable<ApiResponse<MerchantRole>> {
    return this.api.patch<MerchantRole>(`merchant-roles/${encodeURIComponent(id)}`, body, QUIET);
  }

  /** Number of merchant users holding the role (a role in use cannot be deleted). */
  usage(id: string): Observable<number> {
    return this.api
      .get<unknown>(`merchant-roles/${encodeURIComponent(id)}/in-use`, null, QUIET)
      .pipe(map((response) => usageCount(response)));
  }

  delete(id: string): Observable<ApiResponse<unknown>> {
    return this.api.delete<unknown>(`merchant-roles/${encodeURIComponent(id)}`, null, QUIET);
  }

  /**
   * One permission per active route: the role's saved access where it has one, otherwise
   * nothing granted. Saved permissions of routes no longer active are kept as they are.
   */
  mergePermissions(routes: readonly MerchantRouteOption[], saved: readonly RoutePermission[]): RoutePermission[] {
    const merged: RoutePermission[] = routes.map((route) => {
      const existing = saved.find((permission) => permission.routeId === route.routeId);
      return { routeId: route.routeId, access: { ...emptyAccess(), ...(existing?.access ?? {}) } };
    });
    const extra = saved.filter((permission) => !routes.some((route) => route.routeId === permission.routeId));
    return [...merged, ...extra];
  }

  toRow(item: MerchantRole): MerchantRoleRow {
    return {
      id: item._id ?? item.name,
      name: item.name ?? '',
      desc: item.desc ?? '',
      status: item.status === true ? 'Active' : 'Inactive',
      record: { ...item, permissions: item.permissions ?? [] },
    };
  }
}
