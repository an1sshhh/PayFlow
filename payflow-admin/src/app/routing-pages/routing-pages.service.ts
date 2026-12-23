import { Injectable, inject } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { Observable, map } from 'rxjs';

import { PfTableColumn } from '../shared/components';
import { ApiResponse, Pagination, SelectOption } from '../shared/models';
import { ApiService } from '../shared/services/api.service';
import {
  ROUTING_PAGES_MODEL,
  RoutingNode,
  RoutingPage,
  RoutingPageData,
  RoutingPageDeleteBody,
  RoutingPageFilterBody,
  RoutingPageFilters,
  RoutingPageFindBody,
  RoutingPageForm,
  RoutingPageList,
  RoutingPageRow,
  RoutingPageSaveBody,
  RoutingPanel,
} from './routing-pages.models';

const LIST_ENDPOINT = 'base/filter';
const FIND_ENDPOINT = 'base/find/data/byid';
const SAVE_ENDPOINT = 'base/create';
const DELETE_ENDPOINT = 'base/delete';

/** Planned endpoints: the page renders its own errors. */
const QUIET = { skipErrorToast: true } as const;

export const ROUTING_PAGE_SIZE = 10;
/** Every node of both panels is loaded once for the parent lookup. */
const ALL_NODES_PAGE_SIZE = 1000;

const RECORD_FIELDS = [
  'panel',
  'pageId',
  'parentId',
  'label',
  'route',
  'icon',
  'svg',
  'access',
  'order',
  'status',
];
const NODE_FIELDS = ['panel', 'pageId', 'parentId', 'label'];

export const PANEL_OPTIONS: SelectOption<RoutingPanel>[] = [
  { value: 'admin', label: 'Admin (Role Management)' },
  { value: 'merchant', label: 'Merchant (User Management)' },
];

export const STATUS_OPTIONS: SelectOption<'true' | 'false'>[] = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Suspended' },
];

/** Access names offered by the Permissions picker. */
export const PERMISSION_OPTIONS: SelectOption[] = [
  { value: 'View', label: 'View' },
  { value: 'Edit', label: 'Edit' },
  { value: 'Delete', label: 'Delete' },
  { value: 'Export', label: 'Export' },
  // Payments > Transactions only: shows the transaction popup's Order Journey.
  { value: 'Order Journey', label: 'Order journey' },
];

export const NO_PARENT_LABEL = 'None (top level)';

export const ROUTING_PAGE_COLUMNS: PfTableColumn<RoutingPageRow>[] = [
  { key: 'panelLabel', label: 'Panel' },
  { key: 'label', label: 'Label' },
  { key: 'route', label: 'Route', mono: true, hideOn: 'mobile' },
  { key: 'parentLabel', label: 'Parent', hideOn: 'tablet' },
  { key: 'accessText', label: 'Permissions', hideOn: 'tablet' },
  {
    key: 'status',
    label: 'Status',
    type: 'badge',
    badgeMapping: { Active: 'success', Suspended: 'warning' },
  },
];

@Injectable({ providedIn: 'root' })
export class RoutingPagesService {
  private readonly api = inject(ApiService);

  // ── List ────────────────────────────────────────────────────────────────

  list(
    filters: RoutingPageFilters,
    page: number,
    limit: number,
    parents: ReadonlyMap<string, string>,
  ): Observable<{ rows: RoutingPageRow[]; pagination: Pagination | null }> {
    return this.api
      .post<RoutingPageList>(LIST_ENDPOINT, this.listBody(filters, page, limit), QUIET)
      .pipe(
        map((response) => ({
          rows: (response.data?.items ?? []).map((item) => this.toRow(item, parents)),
          pagination: listPagination(response, page, limit),
        })),
      );
  }

  /** Panel is an exact match, label a "contains" match (`/value/`). */
  listBody(filters: RoutingPageFilters, page: number, limit: number): RoutingPageFilterBody {
    const query: Record<string, string> = {};
    if (filters.panel) {
      query['panel'] = filters.panel;
    }
    const label = filters.label.trim();
    if (label) {
      query['label'] = `/${escapeRegex(label)}/`;
    }
    return {
      model: ROUTING_PAGES_MODEL,
      filters: query,
      sortby: 'order',
      page,
      pagesize: limit,
      sortdirection: 1,
      fields: RECORD_FIELDS,
    };
  }

  /** Every node of both panels: the parent label lookup and the Parent Page options. */
  allNodes(): Observable<RoutingNode[]> {
    const body: RoutingPageFilterBody = {
      model: ROUTING_PAGES_MODEL,
      filters: {},
      sortby: 'order',
      page: 1,
      pagesize: ALL_NODES_PAGE_SIZE,
      sortdirection: 1,
      fields: NODE_FIELDS,
    };
    return this.api.post<RoutingPageList>(LIST_ENDPOINT, body, QUIET).pipe(
      map((response) =>
        (response.data?.items ?? []).map((item) => ({
          panel: item.panel ?? '',
          pageId: item.pageId ?? '',
          parentId: item.parentId ?? '',
          label: item.label ?? '',
        })),
      ),
    );
  }

  /** pageId -> label. */
  parentMap(nodes: readonly RoutingNode[]): Map<string, string> {
    return new Map(nodes.filter((node) => node.pageId).map((node) => [node.pageId, node.label]));
  }

  /** The top-level nodes of a panel are its possible parents. */
  parentOptions(nodes: readonly RoutingNode[], panel: RoutingPanel | null): SelectOption[] {
    return nodes
      .filter((node) => node.panel === panel && !node.parentId && node.pageId)
      .map((node) => ({ value: node.pageId, label: `${node.label} (${node.pageId})` }));
  }

  toRow(item: RoutingPage, parents: ReadonlyMap<string, string>): RoutingPageRow {
    const parentId = item.parentId ?? '';
    const access = Array.isArray(item.access) ? item.access : [];
    return {
      id: item._id,
      panel: item.panel ?? '',
      panelLabel: item.panel === 'admin' ? 'Admin' : 'Merchant',
      label: item.label ?? '',
      route: item.route ?? '',
      parentId,
      parentLabel: parentId ? (parents.get(parentId) ?? parentId) : '—',
      accessText: access.length ? access.join(', ') : '—',
      status: isActive(item.status) ? 'Active' : 'Suspended',
    };
  }

  /** Re-labels the Parent column once the parent lookup has loaded. */
  relabel(rows: readonly RoutingPageRow[], parents: ReadonlyMap<string, string>): RoutingPageRow[] {
    return rows.map((row) => ({
      ...row,
      parentLabel: row.parentId ? (parents.get(row.parentId) ?? row.parentId) : '—',
    }));
  }

  // ── Record ──────────────────────────────────────────────────────────────

  byId(id: string): Observable<RoutingPage | null> {
    const body: RoutingPageFindBody = { model: ROUTING_PAGES_MODEL, id, fields: RECORD_FIELDS };
    return this.api
      .post<RoutingPage | null>(FIND_ENDPOINT, body, QUIET)
      .pipe(map((response) => (response.data && response.data._id ? response.data : null)));
  }

  /** Create (no `_id`) and update (with `_id`) use the same endpoint. */
  save(data: RoutingPageData): Observable<ApiResponse<unknown>> {
    const body: RoutingPageSaveBody = { model: ROUTING_PAGES_MODEL, data };
    return this.api.post<unknown>(SAVE_ENDPOINT, body, QUIET);
  }

  remove(id: string): Observable<ApiResponse<unknown>> {
    const body: RoutingPageDeleteBody = { model: ROUTING_PAGES_MODEL, id };
    return this.api.post<unknown>(DELETE_ENDPOINT, body, QUIET);
  }

  // ── Form ────────────────────────────────────────────────────────────────

  form(): RoutingPageForm {
    return new FormGroup({
      panel: new FormControl<RoutingPanel | null>('admin', { validators: [Validators.required] }),
      parentId: new FormControl<string | null>(null),
      label: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(/\S/)],
      }),
      route: new FormControl('', { nonNullable: true }),
      pageId: new FormControl('', { nonNullable: true }),
      order: new FormControl<number | null>(0),
      access: new FormControl<(string | number)[]>([], { nonNullable: true }),
      icon: new FormControl('', { nonNullable: true }),
      svg: new FormControl('', { nonNullable: true }),
      status: new FormControl<'true' | 'false' | null>('true'),
    });
  }

  formValue(record: RoutingPage): ReturnType<RoutingPageForm['getRawValue']> {
    return {
      panel: record.panel === 'merchant' ? 'merchant' : 'admin',
      parentId: record.parentId || null,
      label: record.label ?? '',
      route: record.route ?? '',
      pageId: record.pageId ?? '',
      order: typeof record.order === 'number' ? record.order : 0,
      access: Array.isArray(record.access) ? [...record.access] : [],
      icon: record.icon ?? '',
      svg: record.svg ?? '',
      status: record.status === false || record.status === 'false' ? 'false' : 'true',
    };
  }

  /** Access names stored on a record that the picker does not list (kept on edit). */
  extraPermissionOptions(record: RoutingPage): SelectOption[] {
    const known = new Set(PERMISSION_OPTIONS.map((option) => option.value));
    return (Array.isArray(record.access) ? record.access : [])
      .filter((name) => !known.has(name))
      .map((name) => ({ value: name, label: name }));
  }

  toData(form: RoutingPageForm, id: string | null): RoutingPageData {
    const value = form.getRawValue();
    const route = value.route.trim();
    const label = value.label.trim();
    return {
      panel: value.panel ?? 'admin',
      // The page id is the access key granted to users; derived from route or label if blank.
      pageId: value.pageId.trim() || slug(route) || slug(label),
      parentId: value.parentId || null,
      label,
      route,
      icon: value.icon.trim(),
      svg: value.svg.trim(),
      access: value.access.map(String).filter(Boolean),
      order: Number(value.order) || 0,
      status: value.status !== 'false',
      ...(id ? { _id: id } : {}),
    };
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function listPagination(
  response: ApiResponse<RoutingPageList>,
  page: number,
  limit: number,
): Pagination | null {
  if (response.pagination) {
    return response.pagination;
  }
  const total = response.data?.pagination?.totalItems ?? response.data?.total;
  if (typeof total !== 'number') {
    return null;
  }
  return {
    currentPage: page,
    limit,
    totalItems: total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

function isActive(status: boolean | string | undefined): boolean {
  return status === true || status === 'true' || status === 'Active';
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * Underscores are kept: the page id is used verbatim as the access key, and menu ids commonly
 * use them (`/payin_dashboard` -> `payin_dashboard`).
 */
function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
