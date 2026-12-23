import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  AdminMenuItem,
  AdminMenuListData,
  AdminMenuListQuery,
  AdminMenuRow,
  AdminMenuSaveRequest,
} from './admin-menu.models';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

export const ADMIN_MENU_PAGE_SIZE = 10;
/** Entries loaded for the "Parent Menu" picker (the API caps a page at 100). */
const PARENT_OPTIONS_PAGE_SIZE = 100;
/** Permission every new entry starts with. */
export const ADMIN_MENU_DEFAULT_PERMISSIONS: readonly string[] = ['View'];

export const ADMIN_MENU_COLUMNS: PfTableColumn<AdminMenuRow>[] = [
  { key: 'label', label: 'Label', subKey: 'menuId' },
  { key: 'route', label: 'Route', mono: true, emptyText: '-' },
  { key: 'parentMenuId', label: 'Parent', emptyText: '-', hideOn: 'mobile' },
  { key: 'icon', label: 'Icon', emptyText: '-', hideOn: 'tablet' },
  { key: 'order', label: 'Order', type: 'number', align: 'right', hideOn: 'mobile' },
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: { Active: 'success', Inactive: 'neutral' } },
];

export const ADMIN_MENU_ACTIONS_COLUMN: PfTableColumn<AdminMenuRow> = {
  key: 'actions',
  label: '',
  type: 'action',
  align: 'right',
};

/** "Menu ID already exists": the API answers a duplicate create with 400 or an "already exists" message. */
export function isDuplicateMenuId(status: number, message: string): boolean {
  return status === 400 || message.toLowerCase().includes('already exists');
}

/** Masters > Admin Menu: `admin-menu/*` endpoints and row mapping. */
@Injectable({ providedIn: 'root' })
export class AdminMenuService {
  private readonly api = inject(ApiService);

  list(page: number, limit: number): Observable<{ rows: AdminMenuRow[]; pagination: Pagination | null }> {
    const query: AdminMenuListQuery = { page, pagesize: limit };
    return this.api.get<AdminMenuListData>('admin-menu/list', query, QUIET).pipe(
      map((response) => {
        const items = response.data?.items ?? [];
        const block = response.data?.pagination;
        const totalItems = block?.totalItems ?? response.pagination?.totalItems ?? items.length;
        const pagination: Pagination | null = totalItems
          ? {
              currentPage: block?.page ?? page,
              limit: block?.pageSize ?? limit,
              totalItems,
              totalPages: block?.totalPages ?? Math.max(1, Math.ceil(totalItems / limit)),
            }
          : null;
        return { rows: items.map((item) => this.toRow(item)), pagination };
      }),
    );
  }

  /** Top-level entries (no parent) for the "Parent Menu" picker. */
  parentOptions(): Observable<SelectOption[]> {
    const query: AdminMenuListQuery = { pagesize: PARENT_OPTIONS_PAGE_SIZE };
    return this.api.get<AdminMenuListData>('admin-menu/list', query, QUIET).pipe(
      map((response) =>
        (response.data?.items ?? [])
          .filter((item) => !item.parentMenuId)
          .map((item) => ({ value: item.menuId, label: item.label || item.menuId })),
      ),
    );
  }

  create(body: AdminMenuSaveRequest): Observable<ApiResponse<AdminMenuItem>> {
    return this.api.post<AdminMenuItem>('admin-menu/create', body, QUIET);
  }

  update(id: string, body: AdminMenuSaveRequest): Observable<ApiResponse<AdminMenuItem>> {
    return this.api.patch<AdminMenuItem>(`admin-menu/${encodeURIComponent(id)}`, body, QUIET);
  }

  toRow(item: AdminMenuItem): AdminMenuRow {
    return {
      id: item._id ?? item.menuId,
      menuId: item.menuId ?? '',
      label: item.label ?? '',
      route: item.route ?? '',
      parentMenuId: item.parentMenuId ?? '',
      icon: item.icon ?? '',
      order: Number(item.order ?? 0),
      status: item.status === true ? 'Active' : 'Inactive',
      record: item,
    };
  }
}
