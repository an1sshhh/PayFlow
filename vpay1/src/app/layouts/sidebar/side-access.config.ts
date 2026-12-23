import { PAGE_PERMISSIONS } from '../../app.permissions';
import { SideMenuParent } from '../../shared/models/access.model';

/**
 * The panel's side menu: the reference panel's sidebar (parents, children, order and access
 * names; Reports / Reports Server / Payouts, card tokenization and analytics pages left out), plus the PayFlow-only pages at the end of their parent. Array order is display order.
 * SimpleAccessService keeps a child only when the signed-in role may view its `viewPermission`
 * (API entry from `GET /core/auth/me`) and trims `availableAccess`: 'View' and 'Export' when
 * viewable, every other action only with write access on `writePermission ?? viewPermission`.
 *
 * KEEP IN SYNC: every parent / child label pair must equal a MENU_PERMISSIONS value
 * (app.permissions.ts), and the route of the child must use that value as `data.permission`.
 * The labels are permission keys, not display text: the sidebar shows menuDisplayLabel(label).
 */
export const SIDE_MENU: readonly SideMenuParent[] = [
  {
    label: 'Dashboard',
    icon: 'dashboard',
    children: [
      {
        label: 'Payin Dashboard',
        route: '/dashboard',
        availableAccess: ['View'],
        viewPermission: PAGE_PERMISSIONS.dashboard,
      },
    ],
  },
  {
    label: 'Registrations',
    icon: 'inbox',
    children: [
      {
        label: 'New Requests',
        route: '/registration/newreq',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.registrationNewRequests,
      },
      {
        label: 'Check/Approve Request',
        route: '/registration/approve',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.registrationApprove,
      },
    ],
  },
  {
    label: 'Merchant Management',
    icon: 'merchant',
    children: [
      {
        label: 'Merchant List',
        route: '/merchant',
        activeMatch: ['/merchant-route'],
        availableAccess: ['View', 'Edit', 'Approve', 'Change Acquirer', 'Velocity Changes', 'Change Rules'],
        viewPermission: PAGE_PERMISSIONS.merchants,
      },
    ],
  },
  {
    label: 'Payments',
    icon: 'payments',
    children: [
      {
        label: 'Transactions',
        route: '/transactions',
        availableAccess: ['View', 'Edit', 'Export', 'Order Journey'],
        viewPermission: PAGE_PERMISSIONS.transactions,
      },
      {
        label: 'Settlements',
        route: '/settlements',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.settlements,
      },
      {
        label: 'Reconcillation',
        route: '/reconcillation',
        activeMatch: ['/reconciliation'],
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.reconciliation,
      },
      {
        label: 'Refunds',
        route: '/refunds',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.refunds,
      },
      {
        label: 'Ledger',
        route: '/ledger',
        availableAccess: ['View'],
        viewPermission: PAGE_PERMISSIONS.ledger,
      },
    ],
  },
  {
    label: 'Reports',
    icon: 'file-text',
    children: [
      {
        label: 'Settlements',
        route: '/reports/settlements',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.settlements,
      },
      {
        label: 'Profit and Loss',
        route: '/reports/profit-and-loss',
        availableAccess: ['View', 'Export'],
        viewPermission: PAGE_PERMISSIONS.reconciliation,
      },
    ],
  },
  {
    label: 'Configurations',
    icon: 'settings',
    children: [
      {
        label: 'Acquirer Configuration',
        route: '/acquirer-config',
        activeMatch: ['/gateway-config', '/acquirer-route'],
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.gatewayConfig,
      },
      {
        label: 'Panel Configuration',
        route: '/panel-config',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.panelConfig,
      },
      {
        label: 'Scheduler Configuration',
        route: '/scheduler-config',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.schedulerConfig,
      },
      {
        label: 'KYC Configuration',
        route: '/kyc-configuration',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.kycConfig,
      },
      {
        label: 'SMTP Configuration',
        route: '/smtp-config',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.smtpConfig,
      },
      {
        label: 'Email Template Configuration',
        route: '/email_template',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.emailTemplate,
      },
      {
        label: 'Email Alert Configuration',
        route: '/email-alert',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.emailAlert,
      },
      {
        label: 'Scheduler',
        route: '/configurations/scheduler',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.configScheduler,
      },
      {
        label: 'Routing Rules',
        route: '/routing-rules',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.routingRules,
      },
      {
        label: 'Routing Simulator',
        route: '/routing-simulator',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.routingSimulator,
      },
      {
        label: 'Webhook Configuration',
        route: '/webhooks',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.webhooks,
      },
      {
        label: 'Merchant Configuration',
        route: '/settings',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.settings,
        writePermission: PAGE_PERMISSIONS.paymentConfiguration,
      },
    ],
  },
  {
    label: 'Status Codes',
    icon: 'alert-circle',
    children: [
      {
        label: 'Status Codes List',
        route: '/status/codes',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.statusCodes,
      },
    ],
  },
  {
    label: 'Masters',
    icon: 'users',
    children: [
      {
        label: 'Payment Methods',
        route: '/payment-method',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.paymentMethods,
      },
      {
        label: 'Business Type',
        route: '/business-type',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.businessType,
      },
      {
        label: 'User Management',
        route: '/user-management',
        availableAccess: ['View', 'Edit', 'Delete'],
        viewPermission: PAGE_PERMISSIONS.users,
      },
      {
        label: 'Role Management',
        route: '/role-management',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.roleManagement,
      },
      {
        label: 'Merchant Onboarding Workflow',
        route: '/merchant-onboarding-flow',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.merchantOnboardingWorkflow,
      },
      {
        label: 'Activity Logs',
        route: '/activity-list',
        activeMatch: ['/activity-log'],
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.activityLog,
      },
      {
        label: 'Bin List',
        route: '/bin-list',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.binList,
      },
      {
        label: 'BIN Configuration',
        route: '/bin-config',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.binConfig,
      },
      {
        label: 'Merchant User Management',
        route: '/merchant-user-management',
        availableAccess: ['View', 'Edit', 'Delete'],
        viewPermission: PAGE_PERMISSIONS.users,
      },
      {
        label: 'Routing Pages',
        route: '/routing-pages',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.routingPages,
      },
      {
        label: 'Merchant SL Templates',
        route: '/merchant-templates',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.merchantTemplates,
      },
      {
        label: 'User-Agent Logs',
        route: '/txn-user-agent-logs',
        availableAccess: ['View', 'Delete', 'Export'],
        viewPermission: PAGE_PERMISSIONS.userAgentLogs,
      },
      {
        label: 'Acquirer Status Responses',
        route: '/acquirer-status-responses',
        availableAccess: ['View', 'Delete', 'Export'],
        viewPermission: PAGE_PERMISSIONS.acquirerStatusResponses,
      },
      {
        label: 'Admin Menu',
        route: '/admin-menu',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.adminMenu,
      },
      {
        label: 'Merchant Routes',
        route: '/merchant-route-registry',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.merchantRoutes,
      },
      {
        label: 'Merchant Roles',
        route: '/merchant-roles',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.merchantRoles,
      },
      {
        label: 'Card Schema Registry',
        route: '/card-schema-registry',
        availableAccess: ['View', 'Edit'],
        viewPermission: PAGE_PERMISSIONS.cardSchemaRegistry,
      },
    ],
  },
];

/**
 * Text shown in the menu for a SIDE_MENU label (sentence case, acronyms kept). Display only:
 * the labels themselves are permission keys (MENU_PERMISSIONS, matched by SimpleAccessService
 * and adminPermissionGuard), so they never change here. A label without an entry shows as is.
 */
export const MENU_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  // Parents
  'Merchant Management': 'Merchant management',
  'Status Codes': 'Status codes',
  // Children
  'Payin Dashboard': 'Payin dashboard',
  'New Requests': 'New registration requests',
  'Check/Approve Request': 'Approve registrations',
  'Merchant List': 'Merchant list',
  Reconcillation: 'Reconciliation',
  'Profit and Loss': 'Profit and loss report',
  'Acquirer Configuration': 'Acquirer configuration',
  'Panel Configuration': 'Panel configuration',
  'Scheduler Configuration': 'Scheduler configuration',
  'KYC Configuration': 'KYC configuration',
  'SMTP Configuration': 'SMTP configuration',
  'Email Template Configuration': 'Email template configuration',
  'Email Alert Configuration': 'Email alert configuration',
  'Routing Rules': 'Routing rules',
  'Routing Simulator': 'Routing simulator',
  'Webhook Configuration': 'Webhook configuration',
  'Merchant Configuration': 'Merchant configuration',
  'Status Codes List': 'Status codes',
  'Payment Methods': 'Payment methods',
  'Business Type': 'Business type',
  'User Management': 'User management',
  'Role Management': 'Role management',
  'Merchant Onboarding Workflow': 'Merchant onboarding workflow',
  'Activity Logs': 'Activity logs',
  'Bin List': 'BIN list',
  'BIN Configuration': 'BIN configuration',
  'Merchant User Management': 'Merchant user management',
  'Routing Pages': 'Routing pages',
  'Merchant SL Templates': 'Merchant SL templates',
  'User-Agent Logs': 'User-agent logs',
  'Acquirer Status Responses': 'Acquirer status responses',
  'Admin Menu': 'Admin menu',
  'Merchant Routes': 'Merchant routes',
  'Merchant Roles': 'Merchant roles',
  'Card Schema Registry': 'Card schema registry',
};

/**
 * Display text of a child whose label is shared with a child of another parent, keyed
 * `'<parent label> > <child label>'` (both permission keys). Wins over MENU_DISPLAY_LABELS.
 */
export const MENU_CHILD_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  'Reports > Settlements': 'Settlements report',
};

/**
 * Display text of a SIDE_MENU parent or child label (see MENU_DISPLAY_LABELS). Pass the parent
 * label for a child so a label shared by two parents can show different text.
 */
export function menuDisplayLabel(label: string, parentLabel?: string): string {
  const scoped = parentLabel ? MENU_CHILD_DISPLAY_LABELS[`${parentLabel} > ${label}`] : undefined;
  return scoped ?? MENU_DISPLAY_LABELS[label] ?? label;
}
