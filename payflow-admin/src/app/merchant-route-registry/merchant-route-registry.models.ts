/** Masters > Merchant Routes: the merchant panel's route registry. */

export type MerchantRouteStatusLabel = 'Active' | 'Inactive';

/** A merchant route registry entry as the API returns it. */
export interface MerchantRoute {
  _id?: string;
  routeId: string;
  title: string;
  page: string;
  order: number;
  status: boolean;
  parentRouteId: string | null;
  availablePermissions: string[];
  createdAt?: string;
  updatedAt?: string;
}

/** Body of the generic `POST base/filter` list call. */
export interface RouteFilterModel {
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

/** `data` of `POST base/filter`. */
export interface MerchantRouteListData {
  items?: MerchantRoute[];
  pagination?: RegistryListPagination;
}

/** A table row. */
export interface MerchantRouteRow {
  id: string;
  routeId: string;
  title: string;
  page: string;
  parentRouteId: string;
  order: number;
  status: MerchantRouteStatusLabel;
  record: MerchantRoute;
}

/** Body of `POST merchant-routes/create` and `PATCH merchant-routes/:id`. */
export interface MerchantRouteSaveRequest {
  routeId: string;
  title: string;
  page: string;
  order: number;
  status: boolean;
  parentRouteId: string | null;
  availablePermissions: string[];
}
