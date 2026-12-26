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

export interface RoutePermission {
  routeId: string;
  access: {
    view?: boolean;
    create?: boolean;
    update?: boolean;
    delete?: boolean;
  };
}

export interface MerchantRole {
  _id?: string;
  name: string;
  desc?: string;
  status: boolean;
  permissions: RoutePermission[];
  createdAt?: string;
  updatedAt?: string;
}

export interface MerchantMenuItem {
  id: string;
  title: string;
  page: string;
  submenu?: MerchantMenuItem[];
}

export interface RouteFilterModel {
  model: string;
  filters: Record<string, unknown>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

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

export interface AdminMenuFilterModel {
  page?: number;
  pagesize?: number;
  status?: boolean;
  search?: string;
}
