// Helper function to create child menu items with common properties
const createMenuItem = (label, route, access) => ({
  label,
  hideLine: true,
  hideArrow: true,
  route,
  expanded: false,
  children: undefined,
  access
});

// Helper function to create parent menu items
const createParentItem = (label, icon, children) => ({
  label,
  icon,
  expanded: false,
  children
});

module.exports.side = () => [
  createParentItem("Dashboard", "/assets/vms_images/sidebar/dashboard.svg", [
    createMenuItem("Payin Dashboard", "/dashboard", ["View"]),
    createMenuItem("Payout Dashboard", "/payout-dashboard", ["View"])
  ]),
  createParentItem('Registrations', '/assets/vms_images/sidebar/report.svg', [
    createMenuItem("New Requests", "/registration/newreq", ["View", "Edit"]),
    createMenuItem("Check/Approve Request", "/registration/approve", ["View", "Edit"])
  ]),
  createParentItem('Merchant Management', '/assets/vms_images/sidebar/merchant.svg', [
    createMenuItem("Merchant List", "/merchant", ["View", "Edit", "Approve", "Change Acquirer", "TDR Changes", "Velocity Changes", "Change Rules"])
  ]),
  createParentItem('Payments', '/assets/vms_images/sidebar/coins.svg', [
    createMenuItem("Transactions", "/transactions", ["View", "Edit", "Order Journey"]),
    createMenuItem("Settlements", "/settlements", ["View", "Edit"]),
    createMenuItem("Reconcillation", "/reconcillation", ["View", "Edit"])
  ]),
  createParentItem('Reports', '/assets/vms_images/sidebar/report.svg', [
    createMenuItem('Transactions', '/reports/transactions', ["View", "Export"]),
    createMenuItem('Payout Transactions', '/reports/payout-transactions', ["View", "Export", "Edit"]),
    createMenuItem('Recon Transaction Report', '/reports/recon-transaction-report', ["View", "Export"]),
    createMenuItem('Recon Transaction Audit Logs', '/reports/recon-txn-audit-logs', ["View", "Export"]),
    createMenuItem('Recon Transaction Compare', '/reports/recon-txn-compare', ["View", "Export"]),
    createMenuItem('Settlements', '/reports/settlements', ["View", "Edit"]),
    createMenuItem('Profit and Loss', '/reports/profit-and-loss', ["View", "Export"]),
    createMenuItem('Sale Rate Report', '/reports/sale-rate-report', ["View", "Export"]),
    createMenuItem('Buy Rate Report', '/reports/buy-rate-report', ["View"]),
    createMenuItem('Scheduler', '/reports/scheduler', ["View", "Edit"]),
    createMenuItem('Subscriptions', '/reports/subscriptions', ["View", "Export"]),
    createMenuItem('SFTP Scheduler Logs', '/reports/sftp-scheduler-logs', ["View", "Export"]),
    createMenuItem('SFTP Scheduler Report', '/reports/sftp-scheduler-report', ["View", "Export"]),
    createMenuItem('ENBD EOD', '/reports/eod-report', ["View", "Export"]),
    createMenuItem('Order Transaction Report', '/reports/order-transaction-report', ["View", "Export"]),
    createMenuItem('Payment Transaction Report', '/reports/payment-transaction-report', ["View", "Export"]),
    createMenuItem('Funnel Report', '/reports/funnel-report', ["View", "Export"])
  ]),
  createParentItem('Reports Server', '/assets/vms_images/sidebar/report.svg', [
    createMenuItem('View Reports', '/reports-server/view', ["View", "Export"]),
    createMenuItem('Schedule Reports', '/reports-server/schedule', ["View", "Edit"]),
    createMenuItem('MIS Reports', '/reports-server/mis-reports', ["View", "Edit"]),
    createMenuItem('Report Config', '/reports-server/config', ["View", "Edit"])
  ]),
  createParentItem('Reseller Management', '/assets/vms_images/sidebar/members.svg', [
    createMenuItem("Reseller List", "/reseller", ["View", "Edit"])
  ]),
  createParentItem("Whitelabel", "/assets/vms_images/sidebar/voucher.svg", [
    createMenuItem("Whitelabel List", "/whitelabel", ["View", "Edit"])
  ]),
  createParentItem('Payouts', '/assets/vms_images/sidebar/coins.svg', [
    createMenuItem('Load Money', '/payloads', ["View", "Add"]),
    createMenuItem('Customer', '/payout_customer', ["View", "Add", "Edit"]),
    createMenuItem('Merchant Ledger', '/ledger_transactions', ["Export"]),
    createMenuItem('Self Ledger', '/self_ledger', ["View", "Add"]),
    createMenuItem('IP Whitelisting', '/ip_whitelisting', ["View", "Edit"]),
    createMenuItem('Transactions', '/payout_transactions', ["View"]),
    createMenuItem('Bulk Payout', '/bulk_payout', ["View", "Export"])
  ]),
  createParentItem('Configurations', '/assets/vms_images/sidebar/setting.svg', [
    createMenuItem('Acquirer Configuration', '/acquirer-config', ["View", "Edit"]),
    createMenuItem('Panel Configuration', '/panel-config', ["View", "Edit"]),
    createMenuItem('Scheduler Configuration', '/scheduler-config', ["View", "Edit"]),
    createMenuItem('KYC Configuration', '/kyc-configuration', ["View", "Edit"]),
    createMenuItem('SMTP Configuration', '/smtp-config', ["View", "Edit"]),
    createMenuItem('Email Template Configuration', '/email_template', ["View", "Edit"]),
    createMenuItem('Email Alert Configuration', '/email-alert', ["View", "Edit"]),
    createMenuItem('MIS Configuration', '/mis-config', ["View", "Edit"])
  ]),
  createParentItem("Automation", "/assets/vms_images/sidebar/rule.svg", [
    createMenuItem("Risk Score Settings", "/automation/risk-score-settings", ["View", "Edit"]),
    createMenuItem("Blocklists", "/automation/blocklists", ["View", "Edit"])
  ]),
  createParentItem("Status Codes", "/assets/vms_images/sidebar/siren.svg", [
    createMenuItem("Status Codes List", "/status/codes", ["View", "Edit"])
  ]),
  createParentItem("Merchant Acquirer Copy", "/assets/vms_images/sidebar/voucher.svg", [
    createMenuItem("Merchant Acquirer Copy", "/merchant-acquirer-copy", ["View", "Edit"])
  ]),
  createParentItem('Masters', '/assets/vms_images/sidebar/medal.svg', [
    createMenuItem('Payment Methods', '/payment-method', ["View", "Edit"]),
    createMenuItem('Business Type', '/business-type', ["View", "Edit"]),
    createMenuItem('User Management', '/user-management', ["View", "Edit", "Delete"]),
    createMenuItem('Role Management', '/role-management', ["View", "Edit"]),
    createMenuItem('Merchant Onboarding Workflow', '/merchant-onboarding-flow', ["View", "Edit"]),
    createMenuItem('Exchange Rates', '/exchange-rates', ["View", "Edit"]),
    createMenuItem('Offers', '/offers', ["View", "Edit"]),
    createMenuItem('Card Vaults', '/card-vault', ["View", "Edit"]),
    createMenuItem('Merchant Card Token', '/merchant-card-token', ["View", "Edit", "Export"]),
    createMenuItem('Card Token', '/card-token', ["View", "Edit", "Export"]),
    createMenuItem('Activity Logs', '/activity-list', ["View", "Edit"]),
    createMenuItem('Bin List', '/bin-list', ["View", "Edit"]),
    createMenuItem('BIN Configuration', '/bin-config', ["View", "Edit"]),
    createMenuItem('Web Analytics', '/web-analytics', ["View", "Edit", "Export"]),
    createMenuItem('Merchant User Management', '/merchant-user-management', ["View", "Edit", "Delete"]),
    createMenuItem('Routing Pages', '/routing-pages', ["View", "Edit"]),
    createMenuItem('Ga4 Pages', '/ga4-pages', ["View", "Edit"]),
    createMenuItem('Merchant SL Templates', '/merchant-templates', ["View", "Edit"]),
    createMenuItem('User-Agent Logs', '/txn-user-agent-logs', ["View", "Delete", "Export"]),
    createMenuItem('Acquirer Status Responses', '/acquirer-status-responses', ["View", "Delete", "Export"])

  ]),
  createParentItem('Tickets', '/assets/vms_images/sidebar/report.svg', [
    createMenuItem('Tickets', '/tickets', ["View", "Edit"])
  ])
]

// Helper for side1 menu items
const createSide1Item = (title, page, svg, roles, access, additionalProps = {}) => ({
  title,
  root: true,
  icon: 'flaticon2-expand',
  page,
  roles,
  svg,
  access,
  ...additionalProps
});

module.exports.side1 = () => [
  createSide1Item('Dashboard', '/dashboard', './assets/media/svg/icons/Design/Layers.svg',
    ["admin", "approver", "viewer", "reports"], ["View"],
    { icon: 'flaticon2-architecture-and-city', translate: 'MENU.DASHBOARD', bullet: 'dot' }),
  createSide1Item('Acquirer Management', '/acquirer', './assets/media/svg/icons/Communication/Adress-book2.svg',
    ["admin"], ["View", "Edit"]),
  createSide1Item('Merchant Management', '/merchant', './assets/media/svg/icons/Communication/Group.svg',
    ["admin", "approver"], ["View", "Edit", "Approve", "Change Acquirer", "TDR Changes", "Velocity Changes", "Change Rules"]),
  createSide1Item('Reseller Management', '/reseller', './assets/media/svg/icons/Communication/Group-chat.svg',
    ["admin", "approver"], ["View", "Edit"]),
  createSide1Item('Merchant-Acquirer Copy', '/acquirer_config', './assets/media/svg/icons/General/Settings-2.svg',
    ["admin", "approver"], ["View", "Edit"]),
  createSide1Item('Status Codes', '/status/codes', './assets/media/svg/icons/General/Thunder-move.svg',
    ["admin"], ["View", "Edit"]),
  createSide1Item('Whitelabel', '/whitelabel', './assets/media/svg/icons/General/Settings-1.svg',
    ["admin", "approver"], ["View", "Edit"]),
  {
    section: 'Configuration',
    roles: ["admin"],
    title: 'Whitelabel',
    access: ["View", "Edit"],
    svg: './assets/media/svg/icons/General/Settings-1.svg',
  },
  createSide1Item('Panel Configuration', '/panel/setup', './assets/media/svg/icons/General/Shield-check.svg',
    ["admin"], ["View", "Edit"]),
  createSide1Item('Scheduler Configuration', '/scheduler/setup', './assets/media/svg/icons/General/Notifications1.svg',
    ["admin"], ["View"]),
  createSide1Item('KYC Configuration', '/kyc-configuration', './assets/media/svg/icons/General/Shield-protected.svg',
    ["admin"], ["View", "Edit"]),
  createSide1Item('SMTP Configuration', '/smtp_configuration', './assets/media/svg/icons/General/Lock.svg',
    ["admin"], ["View", "Edit"]),
  createSide1Item('Email Template Configuration', '/email_template', './assets/media/svg/icons/Layout/Layout-grid.svg',
    ["admin"], ["View", "Edit"]),
  createSide1Item('MIS Configuration', '/mis-config', './assets/media/svg/icons/General/Settings-2.svg',
    ["admin"], ["View", "Edit"])
]

// Helper for header menu items with submenu
const createHeaderItem = (title, roles, access, submenu, additionalProps = {}) => ({
  title,
  bullet: 'dot',
  icon: 'flaticon-interface-7',
  roles,
  access,
  submenu,
  ...additionalProps
});

// Helper for header submenu items
const createSubmenuItem = (title, page, svg, roles, access, additionalProps = {}) => ({
  title,
  root: additionalProps.root !== undefined ? additionalProps.root : true,
  icon: 'flaticon2-expand',
  page,
  alignment: 'left',
  roles,
  svg,
  access,
  ...additionalProps
});

// Common roles arrays
const ALL_REPORTS_ROLES = ["admin", "approver", "viewer", "reports"];
const ALL_TICKET_ROLES = ["admin", "approver", "viewer", "reports", "ticketsadmin", "ticketsviewer"];
const ADMIN_APPROVER_ROLES = ["admin", "approver"];
const INCOMING_BOX_SVG = './assets/media/svg/icons/Communication/Incoming-box.svg';
const CREDIT_CARD_SVG = './assets/media/svg/icons/Shopping/Credit-card.svg';
const CALCULATOR_SVG = './assets/media/svg/icons/Shopping/Calculator.svg';

module.exports.header = () => [
  {
    title: 'Dashboard',
    root: true,
    alignment: 'left',
    page: '/dashboard',
    translate: 'MENU.DASHBOARD',
    roles: ALL_REPORTS_ROLES,
    access: ["View"]
  },
  createHeaderItem('Payments', ALL_TICKET_ROLES, ["View"], [
    createSubmenuItem('Transactions', '/transactions', INCOMING_BOX_SVG, ALL_TICKET_ROLES, ["View", "Manage", "Approve"], { root: false }),
    createSubmenuItem('Settlements', '/settlements', INCOMING_BOX_SVG, ALL_TICKET_ROLES, ["View", "Manage"]),
    createSubmenuItem('Reconciliation', '/reconcilation', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Manage"])
  ]),
  createHeaderItem('Payouts', ALL_REPORTS_ROLES, ["View"], [
    createSubmenuItem('Load Money', '/payloads', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Manage", "Approve"], { root: false }),
    createSubmenuItem('Customer', '/payout_customer', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Manage"], { root: false }),
    createSubmenuItem('Merchant Ledger', '/ledger_transactions', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Manage", "Approve"], { root: false }),
    createSubmenuItem('Self Ledger', '/self_ledger', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Manage"], { root: false }),
    createSubmenuItem('IP Whitelisting', '/ip_whitelisting', INCOMING_BOX_SVG, ["admin"], ["View", "Manage"], { root: false }),
    createSubmenuItem('Transactions', '/payout_transactions', INCOMING_BOX_SVG, ALL_TICKET_ROLES, ["View"], { root: false }),
    createSubmenuItem('Bulk Payout', '/bulk_payout', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Manage"], { root: false })
  ]),
  {
    title: 'Tickets',
    root: true,
    icon: 'flaticon2-expand',
    page: '/tickets',
    roles: ["admin", "ticketsadmin", "ticketsviewer"],
    svg: './assets/media/svg/icons/Shopping/Ticket.svg',
    access: ["View", "Assign", "Change Severity", "Change Status"]
  },
  createHeaderItem('Masters', ["admin"], ["View"], [
    createSubmenuItem('Payment Methods', '/payment/methods', CREDIT_CARD_SVG, ["admin"], ["View", "Edit"]),
    createSubmenuItem('Business Type', '/business/type', CALCULATOR_SVG, ["admin"], ["View", "Edit"]),
    createSubmenuItem('User Management', '/user-management', './assets/media/svg/icons/General/User.svg', ["admin"], ["View", "Edit", "Delete"]),
    createSubmenuItem('Role Management', '/role/management', './assets/media/svg/icons/General/User.svg', undefined, ["View", "Edit"]),
    createSubmenuItem('Merchant Onboarding Workflow', '/merchant/approval/management', './assets/media/svg/icons/General/Clip.svg', undefined, ["View", "Edit"]),
    createSubmenuItem('Exchange Rates', '/exchange_rates', './assets/media/svg/icons/General/User.svg', ["admin"], ["View", "Edit", "Approve"]),
    createSubmenuItem('Offers', '/offers', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit"]),
    createSubmenuItem('Card Vaults', '/card_valut', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View"]),
    createSubmenuItem('Merchant Card Token', '/merchant_card_token', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit"]),
    createSubmenuItem('Card Token', '/master_card_token_details', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit"]),
    createSubmenuItem('Bin List', '/binlist', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit"]),
    createSubmenuItem('Activity Logs', '/activitylist', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit"]),
    createSubmenuItem('Web Analytics', '/webanalystics', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit"]),
    createSubmenuItem('Merchant User Management', '/merchant-user-management', INCOMING_BOX_SVG, ADMIN_APPROVER_ROLES, ["View", "Edit", "Delete"])
  ], { page: '/material' }),
  createHeaderItem('Automations', ALL_REPORTS_ROLES, ["View"], [
    createSubmenuItem('Risk Score Settings', '/automation/risk_setting', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Edit"]),
    createSubmenuItem('Blocklists', '/automation/blocklists', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Edit"])
  ]),
  createHeaderItem('Reports', ALL_REPORTS_ROLES, ["View"], [
    createSubmenuItem('Transactions', '/reports/transations', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Payout Transactions', '/reports/payout_transations_report', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Recon Transaction Report', '/reports/recon-transaction-report', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Settlements', '/reports/settlements', CALCULATOR_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Profit and Loss', '/reports/profit_and_loss', CALCULATOR_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Sale Rate Report', '/reports/salesrate', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Buy Rate Report', '/reports/buyrate', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Scheduler', '/reports/scheduler', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Subscriptions', '/reports/subscription', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
    createSubmenuItem('Order Transaction Report', '/reports/order-transaction-report', CREDIT_CARD_SVG, ALL_REPORTS_ROLES, ["View", "Export"]),
  ]),
  createHeaderItem('Registrations', ["admin"], ["View"], [
    createSubmenuItem('New Requests', '/new/requests', CREDIT_CARD_SVG, ["admin"], ["View", "Edit"]),
    createSubmenuItem('Check/Approve Requests', '/approve/requests', CREDIT_CARD_SVG, ["admin"], ["View", "Edit"])
  ], { page: '/material' })
]
