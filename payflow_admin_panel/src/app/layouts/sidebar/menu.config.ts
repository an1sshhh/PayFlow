import { PAGE_PERMISSIONS } from '../../app.permissions';
import { IconName } from '../../shared/components/ui-components/pf-icon/pf-icon.component';
import { RoutePermission } from '../../shared/models/auth.model';

export interface MenuItem {
  label: string;
  route: string;
  icon: IconName;
  permission: RoutePermission;
}

export interface MenuGroup {
  /** Section heading; empty for the top entry. */
  label: string;
  items: readonly MenuItem[];
}

/** The sidebar. Items the signed-in role may not view are hidden (see PAGE_PERMISSIONS). */
export const MENU: readonly MenuGroup[] = [
  {
    label: '',
    items: [
      {
        label: 'Dashboard',
        route: '/dashboard',
        icon: 'dashboard',
        permission: PAGE_PERMISSIONS.dashboard,
      },
    ],
  },
  {
    label: 'Payments',
    items: [
      {
        label: 'Transactions',
        route: '/transactions',
        icon: 'payments',
        permission: PAGE_PERMISSIONS.transactions,
      },
      { label: 'Refunds', route: '/refunds', icon: 'refund', permission: PAGE_PERMISSIONS.refunds },
      {
        label: 'Settlements',
        route: '/settlements',
        icon: 'settlement',
        permission: PAGE_PERMISSIONS.settlements,
      },
      {
        label: 'Reconciliation',
        route: '/reconciliation',
        icon: 'reconciliation',
        permission: PAGE_PERMISSIONS.reconciliation,
      },
      { label: 'Ledger', route: '/ledger', icon: 'ledger', permission: PAGE_PERMISSIONS.ledger },
    ],
  },
  {
    label: 'Routing',
    items: [
      {
        label: 'Gateway Configuration',
        route: '/gateway-config',
        icon: 'gateway',
        permission: PAGE_PERMISSIONS.gatewayConfig,
      },
      {
        label: 'Routing Rules',
        route: '/routing-rules',
        icon: 'routing',
        permission: PAGE_PERMISSIONS.routingRules,
      },
      {
        label: 'Routing Simulator',
        route: '/routing-simulator',
        icon: 'simulator',
        permission: PAGE_PERMISSIONS.routingSimulator,
      },
    ],
  },
  {
    label: 'Developers',
    items: [
      { label: 'API Keys', route: '/api-keys', icon: 'key', permission: PAGE_PERMISSIONS.apiKeys },
      {
        label: 'Webhooks',
        route: '/webhooks',
        icon: 'webhook',
        permission: PAGE_PERMISSIONS.webhooks,
      },
    ],
  },
  {
    label: 'Administration',
    items: [
      {
        label: 'Merchant List',
        route: '/merchant',
        icon: 'merchant',
        permission: PAGE_PERMISSIONS.merchants,
      },
      {
        label: 'User Management',
        route: '/user-management',
        icon: 'users',
        permission: PAGE_PERMISSIONS.users,
      },
      {
        label: 'Activity Log',
        route: '/activity-log',
        icon: 'activity',
        permission: PAGE_PERMISSIONS.activityLog,
      },
      {
        label: 'Settings',
        route: '/settings',
        icon: 'settings',
        permission: PAGE_PERMISSIONS.settings,
      },
    ],
  },
];
