// Page manifest: the reference panel's sidebar (server/middleware/acccess.js side() + DB-registered
// Masters extras) mapped onto the PayFlow panel. Array order = menu order.
// existing: page already in the PayFlow panel (route block kept verbatim from app.routes.ts).
// pf: PayFlow-only page kept at the end of its parent.

const P = (parent, icon, children) => ({ parent, icon, children });

const menu = [
  P('Dashboard', 'dashboard', [
    { key: 'dashboard', child: 'Payin Dashboard', existing: true, url: 'dashboard', access: ['View'], view: 'dashboard' },
    { key: 'payoutDashboard', child: 'Payout Dashboard', url: 'payout-dashboard', folder: 'modules/payout-dashboard', base: 'payout-dashboard', access: ['View'], ref: ['modules/payout-dashboard'], batch: 'payout-dashboard-registration' },
  ]),
  P('Registrations', 'inbox', [
    { key: 'registrationNewRequests', child: 'New Requests', url: 'registration/newreq', folder: 'registration/reg-newreq', base: 'reg-newreq', access: ['View', 'Edit'], ref: ['registration/reg-newreq'], batch: 'payout-dashboard-registration' },
    { key: 'registrationApprove', child: 'Check/Approve Request', url: 'registration/approve', folder: 'registration/reg-approve', base: 'reg-approve', access: ['View', 'Edit'], ref: ['registration/reg-approve'], batch: 'payout-dashboard-registration' },
  ]),
  P('Merchant Management', 'merchant', [
    { key: 'merchants', child: 'Merchant List', existing: true, url: 'merchant', activeMatch: ['/merchant-route'], access: ['View', 'Edit', 'Approve', 'Change Acquirer', 'TDR Changes', 'Velocity Changes', 'Change Rules'], view: 'merchants' },
  ]),
  P('Payments', 'payments', [
    { key: 'transactions', child: 'Transactions', existing: true, url: 'transactions', access: ['View', 'Edit', 'Export', 'Order Journey'], view: 'transactions' },
    { key: 'settlements', child: 'Settlements', existing: true, url: 'settlements', access: ['View', 'Edit'], view: 'settlements' },
    { key: 'reconciliation', child: 'Reconcillation', existing: true, url: 'reconcillation', activeMatch: ['/reconciliation'], access: ['View', 'Edit'], view: 'reconciliation' },
    { key: 'refunds', child: 'Refunds', existing: true, pf: true, url: 'refunds', access: ['View', 'Edit'], view: 'refunds' },
    { key: 'ledger', child: 'Ledger', existing: true, pf: true, url: 'ledger', access: ['View'], view: 'ledger' },
  ]),
  P('Reports', 'file-text', [
    { key: 'reportTransactions', child: 'Transactions', url: 'reports/transactions', folder: 'reports/transactions', base: 'report-transactions', access: ['View', 'Export'], ref: ['reports/transactions'], batch: 'reports-transactions' },
    { key: 'reportPayoutTransactions', child: 'Payout Transactions', url: 'reports/payout-transactions', folder: 'reports/payout-transaction', base: 'payout-transaction', access: ['View', 'Export', 'Edit'], ref: ['reports/payout-transaction'], batch: 'reports-transactions' },
    { key: 'reconTransactionReport', child: 'Recon Transaction Report', url: 'reports/recon-transaction-report', folder: 'reports/recon-transaction-report', base: 'recon-transaction-report', access: ['View', 'Export'], ref: ['reports/recon-transaction-report'], batch: 'reports-transactions' },
    { key: 'reconTxnAuditLogs', child: 'Recon Transaction Audit Logs', url: 'reports/recon-txn-audit-logs', folder: 'reports/recon-txn-audit-logs', base: 'recon-txn-audit-logs', access: ['View', 'Export'], ref: ['reports/recon-txn-audit-logs'], batch: 'reports-transactions' },
    { key: 'reconTxnCompare', child: 'Recon Transaction Compare', url: 'reports/recon-txn-compare', folder: 'reports/recon-txn-compare', base: 'recon-txn-compare', access: ['View', 'Export'], ref: ['reports/recon-txn-compare'], batch: 'reports-recon-compare-subscription' },
    { key: 'reportSettlements', child: 'Settlements', existing: true, url: 'reports/settlements', access: ['View', 'Edit'], view: 'settlements' },
    { key: 'profitAndLoss', child: 'Profit and Loss', existing: true, url: 'reports/profit-and-loss', access: ['View', 'Export'], view: 'reconciliation' },
    { key: 'saleRateReport', child: 'Sale Rate Report', url: 'reports/sale-rate-report', folder: 'reports/sales-rate-report', base: 'sales-rate-report', access: ['View', 'Export'], ref: ['reports/sales-rate-report'], batch: 'reports-rates-funnel' },
    { key: 'buyRateReport', child: 'Buy Rate Report', url: 'reports/buy-rate-report', folder: 'reports/buy-rate-report', base: 'buy-rate-report', access: ['View'], ref: ['reports/buy-rate-report'], batch: 'reports-rates-funnel' },
    { key: 'reportScheduler', child: 'Scheduler', url: 'reports/scheduler', folder: 'reports/scheduler', base: 'report-scheduler', access: ['View', 'Edit'], ref: ['reports/scheduler'], batch: 'reports-scheduler' },
    { key: 'subscriptions', child: 'Subscriptions', url: 'reports/subscriptions', folder: 'reports/subscription', base: 'subscription', access: ['View', 'Export'], ref: ['reports/subscription'], batch: 'reports-recon-compare-subscription' },
    { key: 'sftpSchedulerLogs', child: 'SFTP Scheduler Logs', url: 'reports/sftp-scheduler-logs', folder: 'sftp-scheduler', base: 'sftp-scheduler', access: ['View', 'Export'], ref: ['sftp-scheduler'], batch: 'sftp-and-config-scheduler' },
    { key: 'sftpSchedulerReport', child: 'SFTP Scheduler Report', url: 'reports/sftp-scheduler-report', folder: 'sftp-scheduler-report', base: 'sftp-scheduler-report', access: ['View', 'Export'], ref: ['sftp-scheduler-report'], batch: 'sftp-and-config-scheduler' },
    // 'ENBD EOD' intentionally dropped (user decision).
    { key: 'orderTransactionReport', child: 'Order Transaction Report', url: 'reports/order-transaction-report', folder: 'reports/order-transaction-report', base: 'order-transaction-report', access: ['View', 'Export'], ref: ['reports/order-transaction-report'], batch: 'reports-transactions' },
    { key: 'paymentTransactionReport', child: 'Payment Transaction Report', special: 'payment-transaction-report', url: 'reports/payment-transaction-report', access: ['View', 'Export'] },
    { key: 'funnelReport', child: 'Funnel Report', url: 'reports/funnel-report', folder: 'reports/funnel-report', base: 'funnel-report', access: ['View', 'Export'], ref: ['reports/funnel-report'], batch: 'reports-rates-funnel' },
  ]),
  P('Reports Server', 'file-text', [
    { key: 'reportsServerView', child: 'View Reports', group: 'reports-server', sub: 'view', url: 'reports-server/view', folder: 'reports-server/view', base: 'view', cls: 'ReportsServerViewComponent', access: ['View', 'Export'], ref: ['reports-server'], batch: 'reports-server' },
    { key: 'reportsServerSchedule', child: 'Schedule Reports', group: 'reports-server', sub: 'schedule', url: 'reports-server/schedule', folder: 'reports-server/schedule', base: 'schedule', cls: 'ReportsServerScheduleComponent', access: ['View', 'Edit'], ref: ['reports-server'], batch: 'reports-server' },
    { key: 'reportsServerMisReports', child: 'MIS Reports', group: 'reports-server', sub: 'mis-reports', url: 'reports-server/mis-reports', folder: 'reports-server/mis-reports', base: 'mis-reports', cls: 'MisReportsComponent', access: ['View', 'Edit'], ref: ['reports-server'], batch: 'reports-server' },
    { key: 'reportsServerConfig', child: 'Report Config', group: 'reports-server', sub: 'config', url: 'reports-server/config', folder: 'reports-server/report-config', base: 'report-config', cls: 'ReportConfigComponent', access: ['View', 'Edit'], ref: ['reports-server'], batch: 'reports-server' },
  ]),
  P('Reseller Management', 'users', [
    { key: 'reseller', child: 'Reseller List', url: 'reseller', folder: 'reseller', base: 'reseller', access: ['View', 'Edit'], ref: ['reseller'], batch: 'reseller-whitelabel' },
  ]),
  P('Whitelabel', 'shield', [
    { key: 'whitelabel', child: 'Whitelabel List', url: 'whitelabel', folder: 'whitelabel', base: 'whitelabel', access: ['View', 'Edit'], ref: ['whitelabel'], batch: 'reseller-whitelabel' },
  ]),
  P('Payouts', 'wallet', [
    { key: 'loadMoney', child: 'Load Money', url: 'payloads', folder: 'payouts/load-money', base: 'load-money', access: ['View', 'Add'], ref: ['payouts/load-money'], batch: 'payouts-a' },
    { key: 'payoutCustomer', child: 'Customer', url: 'payout_customer', folder: 'payouts/customers', base: 'customers', access: ['View', 'Add', 'Edit'], ref: ['payouts/customers'], batch: 'payouts-a' },
    { key: 'merchantLedger', child: 'Merchant Ledger', url: 'ledger_transactions', folder: 'payouts/merchant-ledger', base: 'merchant-ledger', access: ['View', 'Export'], ref: ['payouts/merchant-ledger'], batch: 'payouts-b' },
    { key: 'selfLedger', child: 'Self Ledger', url: 'self_ledger', folder: 'payouts/self-ledger', base: 'self-ledger', access: ['View', 'Add'], ref: ['payouts/self-ledger'], batch: 'payouts-b' },
    { key: 'ipWhitelisting', child: 'IP Whitelisting', url: 'ip_whitelisting', folder: 'payouts/ip-whitelisting', base: 'ip-whitelisting', access: ['View', 'Edit'], ref: ['payouts/ip-whitelisting'], batch: 'payouts-b' },
    { key: 'payoutTransactions', child: 'Transactions', url: 'payout_transactions', folder: 'payouts/transactions', base: 'payout-transactions', access: ['View'], ref: ['payouts/transactions'], batch: 'payouts-b' },
    { key: 'bulkPayout', child: 'Bulk Payout', url: 'bulk_payout', folder: 'payouts/bulk-payout', base: 'bulk-payout', access: ['View', 'Export'], ref: ['payouts/bulk-payout'], batch: 'payouts-a' },
  ]),
  P('Configurations', 'settings', [
    { key: 'acquirerConfig', child: 'Acquirer Configuration', existing: true, url: 'acquirer-config', activeMatch: ['/gateway-config', '/acquirer-route'], access: ['View', 'Edit'], view: 'gatewayConfig' },
    { key: 'panelConfig', child: 'Panel Configuration', url: 'panel-config', folder: 'panel-config', base: 'panel-config', access: ['View', 'Edit'], ref: ['panel-config'], batch: 'config-small', superWrite: true },
    { key: 'schedulerConfig', child: 'Scheduler Configuration', url: 'scheduler-config', folder: 'scheduler-config', base: 'scheduler-config', access: ['View', 'Edit'], ref: ['scheduler-config'], batch: 'config-small' },
    { key: 'kycConfig', child: 'KYC Configuration', url: 'kyc-configuration', folder: 'kyc-configuration', base: 'kyc-configuration', access: ['View', 'Edit'], ref: ['kyc-configuration'], batch: 'config-small' },
    { key: 'smtpConfig', child: 'SMTP Configuration', url: 'smtp-config', folder: 'smtp-configuration', base: 'smtp-configuration', access: ['View', 'Edit'], ref: ['smtp-configuration'], batch: 'config-small', superWrite: true },
    { key: 'emailTemplate', child: 'Email Template Configuration', url: 'email_template', folder: 'email-template', base: 'email-template', access: ['View', 'Edit'], ref: ['email-template'], batch: 'config-small' },
    { key: 'emailAlert', child: 'Email Alert Configuration', url: 'email-alert', folder: 'email-alert', base: 'email-alert', access: ['View', 'Edit'], ref: ['email-alert'], batch: 'config-email-alert-mis' },
    { key: 'misConfig', child: 'MIS Configuration', url: 'mis-config', folder: 'mis-config', base: 'mis-config', access: ['View', 'Edit'], ref: ['mis-config'], batch: 'config-email-alert-mis' },
    { key: 'mcpConfig', child: 'MCP Configuration', url: 'mcp-config', folder: 'mcp-configuration', base: 'mcp-configuration', access: ['View', 'Edit'], ref: ['mcp-configuration'], batch: 'config-small', superWrite: true },
    { key: 'configScheduler', child: 'Scheduler', url: 'configurations/scheduler', folder: 'scheduler', base: 'scheduler', access: ['View', 'Edit'], ref: ['scheduler'], batch: 'sftp-and-config-scheduler' },
    { key: 'routingRules', child: 'Routing Rules', existing: true, pf: true, url: 'routing-rules', access: ['View', 'Edit'], view: 'routingRules' },
    { key: 'routingSimulator', child: 'Routing Simulator', existing: true, pf: true, url: 'routing-simulator', access: ['View', 'Edit'], view: 'routingSimulator' },
    { key: 'webhooks', child: 'Webhook Configuration', existing: true, pf: true, url: 'webhooks', access: ['View', 'Edit'], view: 'webhooks' },
    { key: 'merchantConfig', child: 'Merchant Configuration', existing: true, pf: true, url: 'settings', access: ['View', 'Edit'], view: 'settings', write: 'paymentConfiguration' },
  ]),
  P('Automation', 'zap', [
    { key: 'riskScoreSettings', child: 'Risk Score Settings', url: 'automation/risk-score-settings', folder: 'automation/risk-score-settings', base: 'risk-score-settings', access: ['View', 'Edit'], ref: ['automation/risk-score-settings'], batch: 'automation-status-copy' },
    { key: 'blocklists', child: 'Blocklists', url: 'automation/blocklists', folder: 'automation/blocklists', base: 'blocklists', access: ['View', 'Edit'], ref: ['automation/blocklists'], batch: 'automation-status-copy' },
  ]),
  P('Status Codes', 'alert-circle', [
    { key: 'statusCodes', child: 'Status Codes List', url: 'status/codes', folder: 'status-codes', base: 'status-codes', access: ['View', 'Edit'], ref: ['status-codes'], batch: 'automation-status-copy' },
  ]),
  P('Merchant Acquirer Copy', 'copy', [
    { key: 'merchantAcquirerCopy', child: 'Merchant Acquirer Copy', url: 'merchant-acquirer-copy', folder: 'merchant-acquirer-copy', base: 'merchant-acquirer-copy', access: ['View', 'Edit'], ref: ['merchant-acquirer-copy'], batch: 'automation-status-copy' },
  ]),
  P('Masters', 'users', [
    { key: 'paymentMethods', child: 'Payment Methods', url: 'payment-method', folder: 'payment-method', base: 'payment-method', access: ['View', 'Edit'], ref: ['payment-method'], batch: 'masters-payment-method' },
    { key: 'businessType', child: 'Business Type', url: 'business-type', folder: 'business-type', base: 'business-type', access: ['View', 'Edit'], ref: ['business-type'], batch: 'masters-a' },
    { key: 'users', child: 'User Management', existing: true, url: 'user-management', access: ['View', 'Edit', 'Delete'], view: 'users' },
    { key: 'roleManagement', child: 'Role Management', url: 'role-management', folder: 'role-management', base: 'role-management', access: ['View', 'Edit'], ref: ['role-management'], batch: 'masters-a', superWrite: true },
    { key: 'merchantOnboardingWorkflow', child: 'Merchant Onboarding Workflow', url: 'merchant-onboarding-flow', folder: 'merchant-onboarding-workflow', base: 'merchant-onboarding-workflow', access: ['View', 'Edit'], ref: ['merchant-onboarding-workflow'], batch: 'masters-a' },
    { key: 'exchangeRates', child: 'Exchange Rates', url: 'exchange-rates', folder: 'exchange-rates', base: 'exchange-rates', access: ['View', 'Edit'], ref: ['exchange-rates'], batch: 'masters-a' },
    { key: 'offers', child: 'Offers', url: 'offers', folder: 'offers-management', base: 'offers-management', access: ['View', 'Edit'], ref: ['offers-management'], batch: 'masters-a' },
    { key: 'cardVaults', child: 'Card Vaults', url: 'card-vault', folder: 'card-vault', base: 'card-vault', access: ['View', 'Edit'], ref: ['card-vault'], batch: 'masters-cards' },
    { key: 'merchantCardToken', child: 'Merchant Card Token', url: 'merchant-card-token', folder: 'merchant-card-token', base: 'merchant-card-token', access: ['View', 'Edit', 'Export'], ref: ['merchant-card-token'], batch: 'masters-cards' },
    { key: 'cardToken', child: 'Card Token', url: 'card-token', folder: 'card-token', base: 'card-token', access: ['View', 'Edit', 'Export'], ref: ['card-token'], batch: 'masters-cards' },
    { key: 'activityLog', child: 'Activity Logs', existing: true, url: 'activity-list', activeMatch: ['/activity-log'], access: ['View', 'Edit'], view: 'activityLog' },
    { key: 'binList', child: 'Bin List', url: 'bin-list', folder: 'bin-list', base: 'bin-list', access: ['View', 'Edit'], ref: ['bin-list'], batch: 'masters-cards' },
    { key: 'binConfig', child: 'BIN Configuration', url: 'bin-config', folder: 'bin-config', base: 'bin-config', access: ['View', 'Edit'], ref: ['bin-config'], batch: 'masters-bin-config-analytics' },
    { key: 'webAnalytics', child: 'Web Analytics', url: 'web-analytics', folder: 'web-analytics', base: 'web-analytics', access: ['View', 'Edit', 'Export'], ref: ['web-analytics'], batch: 'masters-bin-config-analytics' },
    { key: 'merchantUsers', child: 'Merchant User Management', existing: true, url: 'merchant-user-management', access: ['View', 'Edit', 'Delete'], view: 'users' },
    { key: 'routingPages', child: 'Routing Pages', url: 'routing-pages', folder: 'routing-pages', base: 'routing-pages', access: ['View', 'Edit'], ref: ['routing-pages'], batch: 'masters-pages-logs' },
    { key: 'ga4Pages', child: 'Ga4 Pages', url: 'ga4-pages', folder: 'ga4-pages', base: 'ga4-pages', access: ['View', 'Edit'], ref: ['ga4-pages'], batch: 'masters-pages-logs' },
    { key: 'merchantTemplates', child: 'Merchant SL Templates', url: 'merchant-templates', folder: 'merchant-templates', base: 'merchant-templates', access: ['View', 'Edit'], ref: ['merchant-templates'], batch: 'masters-pages-logs' },
    { key: 'userAgentLogs', child: 'User-Agent Logs', url: 'txn-user-agent-logs', folder: 'txn-user-agent-logs', base: 'txn-user-agent-logs', access: ['View', 'Delete', 'Export'], ref: ['txn-user-agent-logs'], batch: 'masters-pages-logs' },
    { key: 'acquirerStatusResponses', child: 'Acquirer Status Responses', url: 'acquirer-status-responses', folder: 'acquirer-status-responses', base: 'acquirer-status-responses', access: ['View', 'Delete', 'Export'], ref: ['acquirer-status-responses'], batch: 'masters-pages-logs' },
    { key: 'adminMenu', child: 'Admin Menu', url: 'admin-menu', folder: 'admin-menu', base: 'admin-menu', access: ['View', 'Edit'], ref: ['admin-menu'], batch: 'masters-registry-tickets', superWrite: true },
    { key: 'merchantRoutes', child: 'Merchant Routes', url: 'merchant-route-registry', folder: 'merchant-route-registry', base: 'merchant-route-registry', access: ['View', 'Edit'], ref: ['merchant-route-registry'], batch: 'masters-registry-tickets' },
    { key: 'merchantRoles', child: 'Merchant Roles', url: 'merchant-roles', folder: 'merchant-roles', base: 'merchant-roles', access: ['View', 'Edit'], ref: ['merchant-roles'], batch: 'masters-registry-tickets', superWrite: true },
    { key: 'cardSchemaRegistry', child: 'Card Schema Registry', url: 'card-schema-registry', folder: 'card-schema-registry', base: 'card-schema-registry', access: ['View', 'Edit'], ref: ['card-schema-registry'], batch: 'masters-registry-tickets' },
  ]),
  P('Tickets', 'inbox', [
    { key: 'tickets', child: 'Tickets', url: 'tickets', folder: 'tickets', base: 'tickets', access: ['View', 'Edit'], ref: ['tickets'], batch: 'masters-registry-tickets' },
  ]),
];

module.exports = { menu };
