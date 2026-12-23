import { SelectOption, User } from '../shared/models';

/**
 * Merchant-user fields beyond CONTRACT 13.3 (phone number, merchant-panel role, terminals,
 * account lock and the merchant-panel access permissions). Their endpoints are planned; the form
 * shows `<pf-api-pending-banner />` for these parts until the API serves them.
 */

/** Role inside the merchant panel. */
export type MerchantPanelRole = 'ADMIN' | 'USER';

export const MERCHANT_PANEL_ROLE_OPTIONS: readonly SelectOption<MerchantPanelRole>[] = [
  { value: 'ADMIN', label: 'Admin' },
  { value: 'USER', label: 'User' },
];

/** One page of the merchant panel menu (planned `GET auth/get/merchantAccess/list`). */
export interface MerchantAccessMenu {
  id: string;
  title: string;
  page?: string;
  icon?: string;
  order?: number;
  submenu?: MerchantAccessMenu[];
}

/** A row of the Access Permissions table: a menu, or one of its sub-menus. */
export interface AccessPermissionRow {
  id: string;
  permission: string;
  parentId: string | null;
  isMainMenu: boolean;
}

/** Hierarchical access the merchant panel builds its sidebar from. */
export interface AccessHierarchyNode {
  enabled: boolean;
  label: string;
  route: string;
  icon: string;
  order: number;
  children?: Record<string, AccessHierarchyNode>;
}

/** A terminal of a merchant (planned `POST base/filter`, model `terminals`). */
export interface MerchantTerminal {
  id: string;
  name: string;
}

/** Body of the planned terminals list. */
export interface TerminalFilterBody {
  model: 'terminals';
  filters: { merchantId: string };
  page: number;
  limit: number;
  sort: string;
}

/** Values of the merchant-user extras section. */
export interface MerchantUserExtras {
  phoneNo: string;
  role: MerchantPanelRole;
  terminalIds: string[];
  locked: boolean;
  /** Enabled permission ids (menus and sub-menus). */
  access: string[];
}

/** Body of the planned `POST base/usercreate` for the merchant-user extras. */
export interface MerchantUserExtrasBody {
  model: 'merchant_login';
  data: {
    _id: string;
    phone_no: string | null;
    role: MerchantPanelRole;
    terminal: { _id: string; name: string }[];
    locked: boolean;
    access: Record<string, boolean>;
    access_hierarchy: Record<string, AccessHierarchyNode>;
  };
}

/** 10 digits starting with 6-9 (the reference mobile number rule); optional. */
export const MERCHANT_PHONE_PATTERN = /^[6-9]\d{9}$/;

export const MERCHANT_PHONE_ERRORS: Record<string, string> = {
  pattern: 'Phone number must be exactly 10 digits and start with 6, 7, 8 or 9',
};

/** Reads the optional extras from a user record (absent -> defaults). */
export function readMerchantUserExtras(user: User): MerchantUserExtras {
  const record = user as unknown as Record<string, unknown>;
  const phone = record['phoneNo'] ?? record['phone_no'];
  const role = record['panelRole'] ?? record['merchantRole'];
  const locked = record['isLocked'] ?? record['locked'];
  return {
    phoneNo: typeof phone === 'string' ? phone : '',
    role: role === 'ADMIN' ? 'ADMIN' : 'USER',
    terminalIds: readIds(record['terminalIds'] ?? record['terminal']),
    locked: locked === true,
    access: readAccess(record['access']),
  };
}

function readIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      ids.push(item);
    } else if (item !== null && typeof item === 'object') {
      const entry = item as Record<string, unknown>;
      const id = entry['id'] ?? entry['_id'];
      if (typeof id === 'string') {
        ids.push(id);
      }
    }
  }
  return ids;
}

function readAccess(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, enabled]) => enabled === true)
      .map(([key]) => key);
  }
  return [];
}

/** Menus -> table rows: each menu, then "Menu > Sub-menu" for its sub-menus. */
export function buildAccessRows(menus: readonly MerchantAccessMenu[]): AccessPermissionRow[] {
  const rows: AccessPermissionRow[] = [];
  for (const menu of menus) {
    rows.push({ id: menu.id, permission: menu.title, parentId: null, isMainMenu: true });
    for (const sub of menu.submenu ?? []) {
      rows.push({
        id: sub.id,
        permission: `${menu.title} > ${sub.title}`,
        parentId: menu.id,
        isMainMenu: false,
      });
    }
  }
  return rows;
}

/** Flat `{ id: enabled }` map and the hierarchy the merchant panel sidebar is built from. */
export function buildAccessPayload(
  menus: readonly MerchantAccessMenu[],
  enabled: ReadonlySet<string>,
): { access: Record<string, boolean>; hierarchy: Record<string, AccessHierarchyNode> } {
  const access: Record<string, boolean> = {};
  const hierarchy: Record<string, AccessHierarchyNode> = {};
  menus.forEach((menu, parentIndex) => {
    access[menu.id] = enabled.has(menu.id);
    const children: Record<string, AccessHierarchyNode> = {};
    (menu.submenu ?? []).forEach((sub, childIndex) => {
      access[sub.id] = enabled.has(sub.id);
      children[sub.id] = {
        enabled: enabled.has(sub.id),
        label: sub.title,
        route: sub.page ?? '',
        icon: sub.icon ?? '',
        order: sub.order ?? childIndex,
      };
    });
    hierarchy[menu.id] = {
      enabled: enabled.has(menu.id),
      label: menu.title,
      route: menu.page ?? '',
      icon: menu.icon ?? '',
      order: menu.order ?? parentIndex,
      children,
    };
  });
  return { access, hierarchy };
}
