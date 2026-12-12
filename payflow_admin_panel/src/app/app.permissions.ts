import { RoutePermission } from './shared/models/auth.model';

/**
 * Page -> permission entry of the API's matrix (`src/types/permissions.js`, contract section 10).
 * Used by app.routes.ts (`data.permission`, enforced by adminPermissionGuard) and by the sidebar
 * menu, so a page is never shown in the menu while its route refuses the user.
 *
 * Inside a page, check write access with the same entry:
 *   this.userService.canWrite(PAGE_PERMISSIONS.routingRules.parentLabel, PAGE_PERMISSIONS.routingRules.childLabel)
 * or with `userService.canWritePage(PAGE_PERMISSIONS.routingRules)`.
 */
export const PAGE_PERMISSIONS = {
  dashboard: { parentLabel: 'Dashboard', childLabel: 'Overview' },
  transactions: { parentLabel: 'Payments', childLabel: 'Transactions' },
  testPayment: { parentLabel: 'Payments', childLabel: 'Test Payment' },
  refunds: { parentLabel: 'Payments', childLabel: 'Refunds' },
  settlements: { parentLabel: 'Reconciliation', childLabel: 'Settlements' },
  reconciliation: { parentLabel: 'Reconciliation', childLabel: 'Reports' },
  ledger: { parentLabel: 'Ledger', childLabel: 'Balances' },
  ledgerTransactions: { parentLabel: 'Ledger', childLabel: 'Transactions' },
  gatewayConfig: { parentLabel: 'Gateways', childLabel: 'Gateways' },
  gatewayPerformance: { parentLabel: 'Gateways', childLabel: 'Performance' },
  routingRules: { parentLabel: 'Routing', childLabel: 'Rules' },
  routingSimulator: { parentLabel: 'Routing', childLabel: 'Simulator' },
  apiKeys: { parentLabel: 'Settings', childLabel: 'API Keys' },
  webhooks: { parentLabel: 'Webhooks', childLabel: 'Endpoints' },
  webhookDeliveries: { parentLabel: 'Webhooks', childLabel: 'Deliveries' },
  merchants: { parentLabel: 'Admin', childLabel: 'Merchants' },
  users: { parentLabel: 'Settings', childLabel: 'Users' },
  activityLog: { parentLabel: 'Admin', childLabel: 'Activity Log' },
  settings: { parentLabel: 'Settings', childLabel: 'Merchant Profile' },
  paymentConfiguration: { parentLabel: 'Settings', childLabel: 'Payment Configuration' },
} as const satisfies Record<string, RoutePermission>;

export type PagePermissionKey = keyof typeof PAGE_PERMISSIONS;
