/** Masters > Merchant Roles: roles of merchant panel users with per-route access. */

export type MerchantRoleStatusLabel = 'Active' | 'Inactive';

/** The four actions a merchant role grants on one route. */
export type RouteAccessKey = 'view' | 'create' | 'update' | 'delete';

export const ROUTE_ACCESS_KEYS: readonly RouteAccessKey[] = ['view', 'create', 'update', 'delete'];

export const ROUTE_ACCESS_LABELS: Record<RouteAccessKey, string> = {
  view: 'View',
  create: 'Create',
  update: 'Update',
  delete: 'Delete',
};

export type RouteAccess = Record<RouteAccessKey, boolean>;

/** Access of a role on one merchant route. */
export interface RoutePermission {
  routeId: string;
  access: RouteAccess;
}

/** A merchant role as the API returns it. */
export interface MerchantRole {
  _id?: string;
  name: string;
  desc?: string;
  status: boolean;
  permissions: RoutePermission[];
  createdAt?: string;
  updatedAt?: string;
}

/** A merchant route offered in the permission matrix (`GET merchant-routes/list?status=true`). */
export interface MerchantRouteOption {
  _id?: string;
  routeId: string;
  title: string;
  page?: string;
  order?: number;
  status?: boolean;
}

/** Body of the generic `POST base/filter` list call. */
export interface RoleFilterModel {
  model: string;
  filters: Record<string, string | number | boolean | null>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

/** Body of `POST base/find/data/byid`. */
export interface FindByIdRequest {
  id: string;
  model: string;
  fields: string[];
}

/** Pagination block a list may carry inside `data`. */
export interface RegistryListPagination {
  page?: number;
  pagesize?: number;
  totalItems?: number;
  totalPages?: number;
}

/** `data` of a list call (`base/filter`, `merchant-routes/list`). */
export interface RegistryListData<T> {
  items?: T[];
  pagination?: RegistryListPagination;
}

/** Query of `GET merchant-routes/list`. */
export interface MerchantRouteListQuery {
  status: boolean;
  pagesize: number;
}

/** A table row. */
export interface MerchantRoleRow {
  id: string;
  name: string;
  desc: string;
  status: MerchantRoleStatusLabel;
  record: MerchantRole;
}

/** Body of `POST merchant-roles/create` and `PATCH merchant-roles/:id`. */
export interface MerchantRoleSaveRequest {
  name: string;
  desc: string;
  status: boolean;
  permissions: RoutePermission[];
}
