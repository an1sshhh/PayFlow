import { RoutePermission } from './shared/models/auth.model';

/**
 * API permission entries: `{ parentLabel, childLabel }` pairs of the API's permission matrix
 * (`payflow_api/src/types/permissions.js`). `GET /core/auth/me` returns one `canView` /
 * `canWrite` flag per pair for the signed-in role.
 *
 * KEEP IN SYNC: every value here must equal, character for character, an entry of
 * `permissions.js`. When the API renames an entry, change it here in the same commit.
 * (docs/CONTRACT.md section 10 is not the source.)
 *
 * Used by the sidebar config (`SIDE_MENU` viewPermission / writePermission), by sub-routes that
 * need a secondary API entry (Test Payment, Webhooks / Deliveries) and by in-page checks:
 *   this.userService.canWritePage(PAGE_PERMISSIONS.testPayment)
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
  webhooks: { parentLabel: 'Webhooks', childLabel: 'Endpoints' },
  webhookDeliveries: { parentLabel: 'Webhooks', childLabel: 'Deliveries' },
  merchants: { parentLabel: 'Admin', childLabel: 'Merchants' },
  users: { parentLabel: 'Settings', childLabel: 'Users' },
  activityLog: { parentLabel: 'Admin', childLabel: 'Activity Log' },
  settings: { parentLabel: 'Settings', childLabel: 'Merchant Profile' },
  paymentConfiguration: { parentLabel: 'Settings', childLabel: 'Payment Configuration' },

  // Pages ported from the reference panel: the API entry carries the menu labels.
  registrationNewRequests: { parentLabel: 'Registrations', childLabel: 'New Requests' },
  registrationApprove: { parentLabel: 'Registrations', childLabel: 'Check/Approve Request' },
  panelConfig: { parentLabel: 'Configurations', childLabel: 'Panel Configuration' },
  schedulerConfig: { parentLabel: 'Configurations', childLabel: 'Scheduler Configuration' },
  kycConfig: { parentLabel: 'Configurations', childLabel: 'KYC Configuration' },
  smtpConfig: { parentLabel: 'Configurations', childLabel: 'SMTP Configuration' },
  emailTemplate: { parentLabel: 'Configurations', childLabel: 'Email Template Configuration' },
  emailAlert: { parentLabel: 'Configurations', childLabel: 'Email Alert Configuration' },
  configScheduler: { parentLabel: 'Configurations', childLabel: 'Scheduler' },
  statusCodes: { parentLabel: 'Status Codes', childLabel: 'Status Codes List' },
  paymentMethods: { parentLabel: 'Masters', childLabel: 'Payment Methods' },
  businessType: { parentLabel: 'Masters', childLabel: 'Business Type' },
  roleManagement: { parentLabel: 'Masters', childLabel: 'Role Management' },
  merchantOnboardingWorkflow: { parentLabel: 'Masters', childLabel: 'Merchant Onboarding Workflow' },
  binList: { parentLabel: 'Masters', childLabel: 'Bin List' },
  binConfig: { parentLabel: 'Masters', childLabel: 'BIN Configuration' },
  routingPages: { parentLabel: 'Masters', childLabel: 'Routing Pages' },
  merchantTemplates: { parentLabel: 'Masters', childLabel: 'Merchant SL Templates' },
  userAgentLogs: { parentLabel: 'Masters', childLabel: 'User-Agent Logs' },
  acquirerStatusResponses: { parentLabel: 'Masters', childLabel: 'Acquirer Status Responses' },
  adminMenu: { parentLabel: 'Masters', childLabel: 'Admin Menu' },
  merchantRoutes: { parentLabel: 'Masters', childLabel: 'Merchant Routes' },
  merchantRoles: { parentLabel: 'Masters', childLabel: 'Merchant Roles' },
  cardSchemaRegistry: { parentLabel: 'Masters', childLabel: 'Card Schema Registry' },
} as const satisfies Record<string, RoutePermission>;

export type PagePermissionKey = keyof typeof PAGE_PERMISSIONS;

/**
 * Menu permission entries: the sidebar's parent / child labels (the menu tree of
 * `layouts/sidebar/side-access.config.ts`). Routes carry them as `data.permission` and pages ask
 * for their access with them:
 *   this.simpleAccess.can(MENU_PERMISSIONS.transactions, 'Export')
 *   this.simpleAccess.getData('Payments', 'Transactions').subscribe((child) => ...)
 *
 * KEEP IN SYNC: every value must equal a parent / child label pair of `SIDE_MENU`, and the
 * route of that menu child in app.routes.ts must use the same value.
 */
export const MENU_PERMISSIONS = {
  dashboard: { parentLabel: 'Dashboard', childLabel: 'Payin Dashboard' },
  registrationNewRequests: { parentLabel: 'Registrations', childLabel: 'New Requests' },
  registrationApprove: { parentLabel: 'Registrations', childLabel: 'Check/Approve Request' },
  merchants: { parentLabel: 'Merchant Management', childLabel: 'Merchant List' },
  transactions: { parentLabel: 'Payments', childLabel: 'Transactions' },
  settlements: { parentLabel: 'Payments', childLabel: 'Settlements' },
  reconciliation: { parentLabel: 'Payments', childLabel: 'Reconcillation' },
  refunds: { parentLabel: 'Payments', childLabel: 'Refunds' },
  ledger: { parentLabel: 'Payments', childLabel: 'Ledger' },
  reportSettlements: { parentLabel: 'Reports', childLabel: 'Settlements' },
  profitAndLoss: { parentLabel: 'Reports', childLabel: 'Profit and Loss' },
  acquirerConfig: { parentLabel: 'Configurations', childLabel: 'Acquirer Configuration' },
  panelConfig: { parentLabel: 'Configurations', childLabel: 'Panel Configuration' },
  schedulerConfig: { parentLabel: 'Configurations', childLabel: 'Scheduler Configuration' },
  kycConfig: { parentLabel: 'Configurations', childLabel: 'KYC Configuration' },
  smtpConfig: { parentLabel: 'Configurations', childLabel: 'SMTP Configuration' },
  emailTemplate: { parentLabel: 'Configurations', childLabel: 'Email Template Configuration' },
  emailAlert: { parentLabel: 'Configurations', childLabel: 'Email Alert Configuration' },
  configScheduler: { parentLabel: 'Configurations', childLabel: 'Scheduler' },
  routingRules: { parentLabel: 'Configurations', childLabel: 'Routing Rules' },
  routingSimulator: { parentLabel: 'Configurations', childLabel: 'Routing Simulator' },
  webhooks: { parentLabel: 'Configurations', childLabel: 'Webhook Configuration' },
  merchantConfig: { parentLabel: 'Configurations', childLabel: 'Merchant Configuration' },
  statusCodes: { parentLabel: 'Status Codes', childLabel: 'Status Codes List' },
  paymentMethods: { parentLabel: 'Masters', childLabel: 'Payment Methods' },
  businessType: { parentLabel: 'Masters', childLabel: 'Business Type' },
  users: { parentLabel: 'Masters', childLabel: 'User Management' },
  roleManagement: { parentLabel: 'Masters', childLabel: 'Role Management' },
  merchantOnboardingWorkflow: { parentLabel: 'Masters', childLabel: 'Merchant Onboarding Workflow' },
  activityLog: { parentLabel: 'Masters', childLabel: 'Activity Logs' },
  binList: { parentLabel: 'Masters', childLabel: 'Bin List' },
  binConfig: { parentLabel: 'Masters', childLabel: 'BIN Configuration' },
  merchantUsers: { parentLabel: 'Masters', childLabel: 'Merchant User Management' },
  routingPages: { parentLabel: 'Masters', childLabel: 'Routing Pages' },
  merchantTemplates: { parentLabel: 'Masters', childLabel: 'Merchant SL Templates' },
  userAgentLogs: { parentLabel: 'Masters', childLabel: 'User-Agent Logs' },
  acquirerStatusResponses: { parentLabel: 'Masters', childLabel: 'Acquirer Status Responses' },
  adminMenu: { parentLabel: 'Masters', childLabel: 'Admin Menu' },
  merchantRoutes: { parentLabel: 'Masters', childLabel: 'Merchant Routes' },
  merchantRoles: { parentLabel: 'Masters', childLabel: 'Merchant Roles' },
  cardSchemaRegistry: { parentLabel: 'Masters', childLabel: 'Card Schema Registry' },
} as const satisfies Record<string, RoutePermission>;

export type MenuPermissionKey = keyof typeof MENU_PERMISSIONS;
