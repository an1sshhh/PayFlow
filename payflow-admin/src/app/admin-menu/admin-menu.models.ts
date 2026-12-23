/** Masters > Admin Menu: entries of the admin panel's menu registry. */

export type AdminMenuStatusLabel = 'Active' | 'Inactive';

/** An admin menu registry entry as the API returns it. */
export interface AdminMenuItem {
  _id?: string;
  menuId: string;
  label: string;
  route: string;
  icon?: string;
  parentMenuId: string | null;
  order: number;
  availablePermissions: string[];
  status: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** Pagination block of `GET admin-menu/list`. */
export interface AdminMenuListPagination {
  page?: number;
  pageSize?: number;
  totalItems?: number;
  totalPages?: number;
}

/** `data` of `GET admin-menu/list`. */
export interface AdminMenuListData {
  items?: AdminMenuItem[];
  pagination?: AdminMenuListPagination;
}

/** Query of `GET admin-menu/list`. */
export interface AdminMenuListQuery {
  page?: number;
  pagesize: number;
  status?: boolean;
  search?: string;
}

/** A table row. */
export interface AdminMenuRow {
  id: string;
  menuId: string;
  label: string;
  route: string;
  parentMenuId: string;
  icon: string;
  order: number;
  status: AdminMenuStatusLabel;
  record: AdminMenuItem;
}

/** Body of `POST admin-menu/create` and `PATCH admin-menu/:id`. */
export interface AdminMenuSaveRequest {
  menuId: string;
  label: string;
  route: string;
  icon: string;
  parentMenuId: string | null;
  order: number;
  availablePermissions: string[];
  status: boolean;
}
