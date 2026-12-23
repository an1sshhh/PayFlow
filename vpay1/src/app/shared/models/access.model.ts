import type { IconName } from '../components/ui-components/pf-icon/pf-icon.registry';
import type { RoutePermission } from './auth.model';

/**
 * Menu access types (the panel's side menu and the per-page access derived from the API
 * permissions). Built by SimpleAccessService from SIDE_MENU and `GET /core/auth/me`.
 */

/**
 * What a user may do on a menu page (the reference panel's access names). 'View' and 'Export'
 * follow the API's view right; every other action needs the API's write right.
 */
export type AccessName =
  | 'View'
  | 'Edit'
  | 'Delete'
  | 'Export'
  | 'Add'
  | 'Approve'
  | 'Order Journey'
  | 'Change Acquirer'
  | 'Velocity Changes'
  | 'Change Rules';

/** Static menu child (`layouts/sidebar/side-access.config.ts`). */
export interface SideMenuChild {
  label: string;
  route: string;
  /** Extra URL prefixes that count as this child (old routes, sub-pages on another path). */
  activeMatch?: readonly string[];
  /** Actions the page offers; trimmed to the user's rights when the tree is built. */
  availableAccess: readonly AccessName[];
  /** API entry (PAGE_PERMISSIONS) that decides whether the child is shown ('View', 'Export'). */
  viewPermission: RoutePermission;
  /** API entry that grants 'Edit' / 'Delete'. Defaults to viewPermission. */
  writePermission?: RoutePermission;
}

/** Static menu parent. Array order is display order. */
export interface SideMenuParent {
  label: string;
  icon: IconName;
  children: readonly SideMenuChild[];
}

/** A menu child the signed-in user may open, with the actions they may use. */
export interface ComponentAccessChild {
  label: string;
  route: string;
  access: AccessName[];
  /** Sidebar connector: hide the vertical line through this row. */
  hideLine: boolean;
  /** Sidebar connector: hide the elbow pointing at this row. */
  hideArrow: boolean;
}

/** A menu parent with at least one visible child. */
export interface ComponentAccessParent {
  label: string;
  icon: IconName;
  expanded: boolean;
  children: ComponentAccessChild[];
}

/** The signed-in user's menu tree. */
export interface SimpleUserAccess {
  componentAccess: ComponentAccessParent[];
}
