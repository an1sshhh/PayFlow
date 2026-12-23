import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  FindByIdRequest,
  MerchantRoute,
  MerchantRouteListData,
  MerchantRouteRow,
  MerchantRouteSaveRequest,
  RouteFilterModel,
} from './merchant-route-registry.models';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

const MODEL = 'merchant_route_registry';
const LIST_FIELDS = ['routeId', 'title', 'page', 'parentRouteId', 'order', 'status', 'availablePermissions'];
const EDIT_FIELDS = ['routeId', 'title', 'page', 'order', 'status', 'parentRouteId', 'availablePermissions'];
const TOP_LEVEL_PAGE_SIZE = 1000;

export const MERCHANT_ROUTE_PAGE_SIZE = 10;
/** Permission every new route starts with. */
export const MERCHANT_ROUTE_DEFAULT_PERMISSIONS: readonly string[] = ['view'];
export const DUPLICATE_ROUTE_ID = 'Route ID already exists';

export const MERCHANT_ROUTE_COLUMNS: PfTableColumn<MerchantRouteRow>[] = [
  { key: 'title', label: 'Title', subKey: 'routeId' },
  { key: 'page', label: 'Route path', mono: true },
  { key: 'parentRouteId', label: 'Parent', emptyText: '-', hideOn: 'mobile' },
  { key: 'order', label: 'Order', type: 'number', align: 'right', hideOn: 'mobile' },
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: { Active: 'success', Inactive: 'neutral' } },
];

export const MERCHANT_ROUTE_ACTIONS_COLUMN: PfTableColumn<MerchantRouteRow> = {
  key: 'actions',
  label: '',
  type: 'action',
  align: 'right',
};

function isMerchantRoute(value: unknown): value is MerchantRoute {
  return typeof value === 'object' && value !== null && typeof (value as { routeId?: unknown }).routeId === 'string';
}

/** Masters > Merchant Routes: list through `base/filter`, save through `merchant-routes/*`. */
@Injectable({ providedIn: 'root' })
export class MerchantRouteRegistryService {
  private readonly api = inject(ApiService);

  list(page: number, limit: number): Observable<{ rows: MerchantRouteRow[]; pagination: Pagination | null }> {
    const body: RouteFilterModel = {
      model: MODEL,
      filters: {},
      sortby: 'order',
      page,
      pagesize: limit,
      sortdirection: 1,
      fields: LIST_FIELDS,
    };
    return this.api.post<MerchantRouteListData>('base/filter', body, QUIET).pipe(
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

  /** Routes without a parent, for the "Parent Route" picker. */
  topLevelOptions(): Observable<SelectOption[]> {
    const body: RouteFilterModel = {
      model: MODEL,
      filters: { parentRouteId: null },
      sortby: 'order',
      page: 1,
      pagesize: TOP_LEVEL_PAGE_SIZE,
      sortdirection: 1,
      fields: ['routeId', 'title', 'order'],
    };
    return this.api.post<MerchantRouteListData>('base/filter', body, QUIET).pipe(
      map((response) =>
        (response.data?.items ?? []).map((item) => ({ value: item.routeId, label: item.title || item.routeId })),
      ),
    );
  }

  /** The full record of one route (falls back to the list row when the API sends nothing usable). */
  findById(row: MerchantRouteRow): Observable<MerchantRoute> {
    const body: FindByIdRequest = { id: row.id, model: MODEL, fields: EDIT_FIELDS };
    return this.api
      .post<unknown>('base/find/data/byid', body, QUIET)
      .pipe(map((response) => (isMerchantRoute(response.data) ? { ...row.record, ...response.data } : row.record)));
  }

  create(body: MerchantRouteSaveRequest): Observable<ApiResponse<MerchantRoute>> {
    return this.api.post<MerchantRoute>('merchant-routes/create', body, QUIET);
  }

  update(id: string, body: MerchantRouteSaveRequest): Observable<ApiResponse<MerchantRoute>> {
    return this.api.patch<MerchantRoute>(`merchant-routes/${encodeURIComponent(id)}`, body, QUIET);
  }

  /** Same check as the list: a new Route ID must not match a loaded row. */
  isDuplicateRouteId(rows: readonly MerchantRouteRow[], routeId: string): boolean {
    return rows.some((row) => row.routeId === routeId);
  }

  toRow(item: MerchantRoute): MerchantRouteRow {
    const permissions = item.availablePermissions ?? [];
    return {
      id: item._id ?? item.routeId,
      routeId: item.routeId ?? '',
      title: item.title ?? '',
      page: item.page ?? '',
      parentRouteId: item.parentRouteId ?? '',
      order: Number(item.order ?? 0),
      status: item.status === true ? 'Active' : 'Inactive',
      record: { ...item, availablePermissions: permissions },
    };
  }
}
