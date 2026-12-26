import { Routes } from '@angular/router';
import { AuthGuard } from './shared/guards/auth.guard';
import { adminPermissionGuard } from './shared/guards/admin-permission.guard';

export const routes: Routes = [
  {
    path: '',
    redirectTo: '/auth/login',
    pathMatch: 'full'
  },
  {
    path: 'callback/confirmation/:id',
    loadComponent: () => import('./confirmation/confirmation.component').then(c => c.ConfirmationComponent)
  },
  {
    path: 'auth',
    children: [
      { path: 'login', loadComponent: () => import('./modules/auth/login/login.component').then(c => c.LoginComponent) },
      { path: 'forgot-password', loadComponent: () => import('./modules/auth/forgot-password/forgot-password.component').then(c => c.ForgotPasswordComponent) },
      { path: 'otp-verification', loadComponent: () => import('./modules/auth/otp-verification/otp-verification.component').then(c => c.OtpVerificationComponent) },
      { path: 'reset-password/:id', loadComponent: () => import('./modules/auth/reset-password/reset-password.component').then(c => c.ResetPasswordComponent) },
      { path: 'merchant-change-password/:id', loadComponent: () => import('./modules/auth/merchant-change-password/merchant-change-password.component').then(c => c.MerchantChangePasswordComponent) },
      { path: '', redirectTo: 'login', pathMatch: 'full' }
    ]
  },

  // Protected routes
  {
    path: '',
    canActivate: [AuthGuard],
    loadComponent: () => import('./shared/layout/layout.component').then(c => c.LayoutComponent),
    children: [

      // ── Utility routes (no data.permission → default-permissive) ─────────
      { path: 'dashboard',               canActivate: [AuthGuard, adminPermissionGuard], loadComponent: () => import('./modules/dashboard/dashboard.component').then(c => c.DashboardComponent) },
      { path: 'payout-dashboard',         canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Dashboard',            childLabel: 'Payout Dashboard' } },                   loadComponent: () => import('./modules/payout-dashboard/payout-dashboard.component').then(c => c.PayoutDashboardComponent) },
      { path: 'courses',                 canActivate: [AuthGuard, adminPermissionGuard], loadComponent: () => import('./modules/courses/courses.component').then(c => c.CoursesComponent) },
      { path: 'reports',                 canActivate: [AuthGuard, adminPermissionGuard], loadComponent: () => import('./modules/reports/reports.component').then(c => c.ReportsComponent) },
      { path: 'settings',                canActivate: [AuthGuard, adminPermissionGuard], loadComponent: () => import('./modules/settings/settings.component').then(c => c.SettingsComponent) },
      { path: 'profile',                 canActivate: [AuthGuard, adminPermissionGuard], loadComponent: () => import('./profile/profile.component').then(c => c.ProfileComponent) },
      { path: 'transactions/pageview/:id', canActivate: [AuthGuard, adminPermissionGuard], loadComponent: () => import('./transactions/transaction-view/transaction-view.component').then(c => c.TransactionViewComponent) },
      { path: 'acquirer-route',          canActivate: [AuthGuard, adminPermissionGuard], loadChildren: () => import('./acquirer-config/acquirer-config.routes').then(m => m.ACQUIRER_CONFIG_ROUTES) },
      { path: 'merchant-route',          canActivate: [AuthGuard, adminPermissionGuard], loadChildren: () => import('./merchant/merchant-routes').then(m => m.MERCHANTROUTE) },

      // ── Feature routes (with data.permission → enforced by guard) ─────────
      { path: 'transactions',             canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payments',            childLabel: 'Transactions' } },                      loadComponent: () => import('./transactions/transactions.component').then(c => c.TransactionsComponent) },
      { path: 'settlements',              canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payments',            childLabel: 'Settlements' } },                       loadComponent: () => import('./settlements/settlements.component').then(c => c.SettlementsComponent) },
      { path: 'reconcillation',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payments',            childLabel: 'Reconcillation' } },                    loadComponent: () => import('./reconcillation/reconcillation.component').then(c => c.ReconcillationComponent) },
      { path: 'merchant',                 canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Merchant Management', childLabel: 'Merchant List' } },                     loadComponent: () => import('./merchant/merchant.component').then(m => m.MerchantComponent) },
      { path: 'registration/newreq',      canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Registrations',       childLabel: 'New Requests' } },                      loadComponent: () => import('./registration/reg-newreq/reg-newreq.component').then(c => c.RegNewreqComponent) },
      { path: 'registration/approve',     canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Registrations',       childLabel: 'Check/Approve Request' } },             loadComponent: () => import('./registration/reg-approve/reg-approve.component').then(c => c.RegApproveComponent) },
      { path: 'reseller',                 canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reseller Management', childLabel: 'Reseller List' } },                     loadComponent: () => import('./reseller/reseller.component').then(c => c.ResellerComponent) },
      { path: 'whitelabel',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Whitelabel',           childLabel: 'Whitelabel List' } },                   loadChildren: () => import('./whitelabel/whitelabel.routes').then(m => m.WHITELABEL_ROUTES) },
      { path: 'acquirer-config',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'Acquirer Configuration' } },           loadComponent: () => import('./acquirer-config/acquirer-config.component').then(c => c.AcquirerConfigComponent) },
      { path: 'payment-method',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Payment Methods' } },                  loadComponent: () => import('./payment-method/payment-method.component').then(c => c.PaymentMethodComponent) },
      { path: 'status/codes',             canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Status Codes',         childLabel: 'Status Codes List' } },                loadChildren: () => import('./status-codes/status-codes.routes').then(c => c.STATUS_CODES_ROUTES) },
      { path: 'panel-config',             canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'Panel Configuration' } },              loadComponent: () => import('./panel-config/panel-config.component').then(c => c.PanelConfigComponent) },
      { path: 'merchant-acquirer-copy',   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Merchant Acquirer Copy', childLabel: 'Merchant Acquirer Copy' } },         loadComponent: () => import('./merchant-acquirer-copy/merchant-acquirer-copy.component').then(c => c.MerchantAcquirerCopyComponent) },
      { path: 'scheduler-config',         canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'Scheduler Configuration' } },          loadChildren: () => import('./scheduler-config/scheduler-config.routes').then(m => m.SCHEDULER_ROUTE) },
      { path: 'smtp-config',              canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'SMTP Configuration' } },               loadComponent: () => import('./smtp-configuration/smtp-configuration.component').then(c => c.SmtpConfigurationComponent) },
      { path: 'kyc-configuration',        canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'KYC Configuration' } },                loadComponent: () => import('./kyc-configuration/kyc-configuration.component').then(c => c.KycConfigurationComponent) },
      { path: 'automation/risk-score-settings', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Automation',     childLabel: 'Risk Score Settings' } },              loadChildren: () => import('./automation/risk-score-settings/risk-score-settings.routes').then(m => m.RISK_SCORE_SETTINGS_ROUTES) },
      { path: 'automation/blocklists',    canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Automation',           childLabel: 'Blocklists' } },                        loadChildren: () => import('./automation/blocklists/blocklists.routes').then(m => m.BLOCKLISTS_ROUTES) },
      { path: 'merchant-user-management', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Merchant User Management' } },         loadComponent: () => import('./merchant-user-management/merchant-user-management.component').then(c => c.MerchantUserManagementComponent) },
      { path: 'business-type',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Business Type' } },                    loadComponent: () => import('./business-type/business-type.component').then(c => c.BusinessTypeComponent) },
      { path: 'merchant-card-token',      canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Merchant Card Token' } },              loadComponent: () => import('./merchant-card-token/merchant-card-token.component').then(c => c.MerchantCardTokenComponent) },
      { path: 'role-management',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Role Management' } },                  loadComponent: () => import('./role-management/role-management.component').then(c => c.RoleManagementComponent) },
      { path: 'routing-pages',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Routing Pages' } },                    loadComponent: () => import('./routing-pages/routing-pages.component').then(c => c.RoutingPagesComponent) },
      { path: 'ga4-pages',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Ga4 Pages' } },                  loadComponent: () => import('./ga4-pages/ga4-pages.component').then(c => c.Ga4MastersComponent) },
      { path: 'card-schema-registry', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Card Schema Registry' } },       loadComponent: () => import('./card-schema-registry/card-schema-registry.component').then(c => c.CardSchemaRegistryComponent) },
      { path: 'email_template',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'Email Template Configuration' } },     loadComponent: () => import('./email-template/email-template.component').then(c => c.EmailComponent) },
      { path: 'email-alert',              canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'Email Alert Configuration' } },        loadComponent: () => import('./email-alert/email-alert.component').then(c => c.EmailAlertComponent) },
      { path: 'mis-config',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'MIS Configuration' } },                 loadChildren: () => import('./mis-config/mis-config.routes').then(c => c.MIS_CONFIG_ROUTES) },
      { path: 'card-token',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Card Token' } },                       loadComponent: () => import('./card-token/card-token.component').then(c => c.CardTokenComponent) },
      { path: 'offers',                   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Offers' } },                           loadComponent: () => import('./offers-management/offers-management.component').then(c => c.OffersManagementComponent) },
      { path: 'card-vault',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Card Vaults' } },                      loadComponent: () => import('./card-vault/card-vault.component').then(c => c.CardVaultComponent) },
      { path: 'bin-list',                 canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Bin List' } },                         loadComponent: () => import('./bin-list/bin-list.component').then(c => c.BinListComponent) },
      { path: 'bin-config',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'BIN Configuration' } },                loadComponent: () => import('./bin-config/bin-config.component').then(c => c.BinConfigComponent) },
      { path: 'activity-list',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Activity Logs' } },                    loadComponent: () => import('./activity-list/activity-list.component').then(c => c.ActivityListComponent) },
      { path: 'web-analytics',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Web Analytics' } },                    loadComponent: () => import('./web-analytics/web-analytics.component').then(c => c.WebAnalyticsComponent) },
      { path: 'merchant-onboarding-flow', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Merchant Onboarding Workflow' } },     loadComponent: () => import('./merchant-onboarding-workflow/merchant-onboarding-workflow.component').then(c => c.MerchantOnboardingWorkflowComponent) },
      { path: 'merchant-templates',       canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Merchant SL Templates' } },           loadComponent: () => import('./merchant-templates/merchant-templates.component').then(c => c.MerchantTemplatesComponent) },
      { path: 'txn-user-agent-logs',      canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'User-Agent Logs' } },     loadComponent: () => import('./txn-user-agent-logs/txn-user-agent-logs.component').then(c => c.TxnUserAgentLogsComponent) },
      { path: 'acquirer-status-responses', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Acquirer Status Responses' } }, loadComponent: () => import('./acquirer-status-responses/acquirer-status-responses.component').then(c => c.AcquirerStatusResponsesComponent) },
      { path: 'reports/transactions',     canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Transactions' } },                     loadComponent: () => import('./reports/transactions/transactions.component').then(c => c.TransactionsComponent) },
      { path: 'reports/payout-transactions',        canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',   childLabel: 'Payout Transactions' } },              loadComponent: () => import('./reports/payout-transaction/payout-transaction.component').then(c => c.PayoutTransactionComponent) },
      { path: 'reports/recon-transaction-report',   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',   childLabel: 'Recon Transaction Report' } },         loadComponent: () => import('./reports/recon-transaction-report/recon-transaction-report.component').then(c => c.ReconTransactionReportComponent) },
      { path: 'reports/recon-txn-audit-logs',       canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',   childLabel: 'Recon Transaction Audit Logs' } },     loadComponent: () => import('./reports/recon-txn-audit-logs/recon-txn-audit-logs.component').then(c => c.ReconTxnAuditLogsComponent) },
      { path: 'reports/recon-txn-compare',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',   childLabel: 'Recon Transaction Compare' } },        loadComponent: () => import('./reports/recon-txn-compare/recon-txn-compare.component').then(c => c.ReconTxnCompareComponent) },
      { path: 'reports/settlements',      canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Settlements' } },                      loadComponent: () => import('./reports/settlements/settlements.component').then(c => c.SettlementsComponent) },
      { path: 'reports/profit-and-loss',  canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Profit and Loss' } },                  loadComponent: () => import('./reports/profit-and-loss/profit-and-loss.component').then(c => c.ProfitAndLossComponent) },
      { path: 'reports/sale-rate-report', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Sale Rate Report' } },                 loadComponent: () => import('./reports/sales-rate-report/sales-rate-report.component').then(c => c.SalesRateReportComponent) },
      { path: 'reports/buy-rate-report',  canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Buy Rate Report' } },                  loadComponent: () => import('./reports/buy-rate-report/buy-rate-report.component').then(c => c.BuyRateReportComponent) },
      { path: 'reports/scheduler',        canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Scheduler' } },                        loadComponent: () => import('./reports/scheduler/scheduler.component').then(c => c.SchedulerComponent) },
      { path: 'configurations/scheduler',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Configurations',       childLabel: 'Scheduler' } },                     loadComponent: () => import('./scheduler/scheduler.component').then(c => c.SchedulerComponent) },
      { path: 'reports/subscriptions',    canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',              childLabel: 'Subscriptions' } },                    loadComponent: () => import('./reports/subscription/subscription.component').then(c => c.SubscriptionComponent) },
      { path: 'exchange-rates',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',              childLabel: 'Exchange Rates' } },                   loadComponent: () => import('./exchange-rates/exchange-rates.component').then(c => c.ExchangeRatesComponent) },
      { path: 'reports/sftp-scheduler-logs',   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',        childLabel: 'SFTP Scheduler Logs' } },              loadComponent: () => import('./sftp-scheduler/sftp-scheduler.component').then(c => c.SftpSchedulerComponent) },
      { path: 'reports/sftp-scheduler-report', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',        childLabel: 'SFTP Scheduler Report' } },            loadComponent: () => import('./sftp-scheduler-report/sftp-scheduler-report.component').then(c => c.SftpSchedulerReportComponent) },
      { path: 'reports/eod-report',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',        childLabel: 'ENBD EOD' } },                         loadComponent: () => import('./reports/eod-report/eod-report.component').then(c => c.EodReportComponent) },
      { path: 'reports/order-transaction-report', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',    childLabel: 'Order Transaction Report' } },          loadComponent: () => import('./reports/order-transaction-report/order-transaction-report.component').then(c => c.OrderTransactionReportComponent) },
      { path: 'reports/payment-transaction-report', canActivate: [AuthGuard, adminPermissionGuard], data: { templateReport: true, permission: { parentLabel: 'Reports', childLabel: 'Payment Transaction Report' } }, loadComponent: () => import('./transactions/transactions.component').then(c => c.TransactionsComponent) },
      { path: 'reports/funnel-report',     canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports',            childLabel: 'Funnel Report' } },                    loadComponent: () => import('./reports/funnel-report/funnel-report.component').then(c => c.FunnelReportComponent) },
      { path: 'user-management',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',            childLabel: 'User Management' } },                  loadComponent: () => import('./user-management/user-management.component').then(m => m.UserManagementComponent) },
      { path: 'payloads',                  canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'Load Money' } },                       loadComponent: () => import('./payouts/load-money/load-money.component').then(c => c.LoadMoneyComponent) },
      { path: 'payout_customer',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'Customer' } },                         loadComponent: () => import('./payouts/customers/customers.component').then(c => c.CustomersComponent) },
      { path: 'ledger_transactions',       canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'Merchant Ledger' } },                  loadComponent: () => import('./payouts/merchant-ledger/merchant-ledger.component').then(c => c.MerchantLedgerComponent) },
      { path: 'self_ledger',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'Self Ledger' } },                      loadComponent: () => import('./payouts/self-ledger/self-ledger.component').then(c => c.SelfLedgerComponent) },
      { path: 'ip_whitelisting',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'IP Whitelisting' } },                  loadComponent: () => import('./payouts/ip-whitelisting/ip-whitelisting.component').then(c => c.IpWhitelistingComponent) },
      { path: 'payout_transactions',       canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'Transactions' } },                     loadComponent: () => import('./payouts/transactions/transactions.component').then(c => c.PayoutTransactionsComponent) },
      { path: 'bulk_payout',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Payouts',            childLabel: 'Bulk Payout' } },                      loadComponent: () => import('./payouts/bulk-payout/bulk-payout.component').then(c => c.BulkPayoutComponent) },
      { path: 'tickets',                   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Tickets',            childLabel: 'Tickets' } },                          loadComponent: () => import('./tickets/tickets.component').then(c => c.TicketsComponent) },
      { path: 'admin-menu',                canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',            childLabel: 'Admin Menu' } },                       loadComponent: () => import('./admin-menu/admin-menu.component').then(c => c.AdminMenuComponent) },
      { path: 'merchant-route-registry',   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',            childLabel: 'Merchant Routes' } },                  loadComponent: () => import('./merchant-route-registry/merchant-route-registry.component').then(c => c.MerchantRouteRegistryComponent) },
      { path: 'merchant-roles',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Masters',            childLabel: 'Merchant Roles' } },                   loadComponent: () => import('./merchant-roles/merchant-roles.component').then(c => c.MerchantRolesComponent) },
      // Compatibility for older saved role links that used the shorter path.
      { path: 'mis-reports',               canActivate: [AuthGuard, adminPermissionGuard], data: { permission: { parentLabel: 'Reports Server', childLabel: 'MIS Reports' } }, loadComponent: () => import('./reports-server/mis-reports/mis-reports.component').then(c => c.MisReportsComponent) },
      {
        path: 'reports-server',
        canActivate: [AuthGuard],
        loadComponent: () => import('./reports-server/reports-server.component').then(c => c.ReportsServerComponent),
        children: [
          {
            path: 'view',
            canActivate: [adminPermissionGuard],
            data: { permission: { parentLabel: 'Reports Server', childLabel: 'View Reports' } },
            loadComponent: () => import('./reports-server/view/view.component').then(c => c.ReportsServerViewComponent),
            children: [
              { path: 'funnel',              loadComponent: () => import('./reports-server/reports/funnel-report/funnel-report.component').then(c => c.FunnelReportComponent) },
              { path: 'transactions',        loadComponent: () => import('./reports-server/reports/transaction-report/transaction-report.component').then(c => c.TransactionReportComponent) },
              { path: 'payment-transactions', data: { templateReport: true }, loadComponent: () => import('./transactions/transactions.component').then(c => c.TransactionsComponent) },
              { path: 'recon-transaction',   loadComponent: () => import('./reports-server/reports/recon-transaction/recon-transaction.component').then(c => c.ReconTransactionComponent) },
              { path: 'order-transaction',   loadComponent: () => import('./reports-server/reports/order-transaction-report/order-transaction-report.component').then(c => c.OrderTransactionReportComponent) },
              { path: 'enbd-eod',            loadComponent: () => import('./reports-server/reports/enbd-eod/enbd-eod.component').then(c => c.EnbdEodComponent) },
              { path: 'sftp-scheduler-logs', loadComponent: () => import('./reports-server/reports/sftp-scheduler-logs/sftp-scheduler-logs.component').then(c => c.SftpSchedulerLogsComponent) },
              { path: 'recon-txn-audit-logs',loadComponent: () => import('./reports-server/reports/recon-txn-audit-logs/recon-txn-audit-logs.component').then(c => c.ReconTxnAuditLogsComponentWrapper) },
              { path: 'recon-txn-compare',   loadComponent: () => import('./reports-server/reports/recon-txn-compare/recon-txn-compare.component').then(c => c.ReconTxnCompareViewComponent) },
              { path: 'summary',             loadComponent: () => import('./reports-server/reports/summary-report/summary-report.component').then(c => c.SummaryReportComponent) },
              { path: '', redirectTo: 'funnel', pathMatch: 'full' }
            ]
          },
          {
            path: 'schedule',
            canActivate: [adminPermissionGuard],
            data: { permission: { parentLabel: 'Reports Server', childLabel: 'Schedule Reports' } },
            loadComponent: () => import('./reports-server/schedule/schedule.component').then(c => c.ReportsServerScheduleComponent),
            children: [
              { path: 'all',               loadComponent: () => import('./reports-server/schedule/all-schedules/all-schedules.component').then(c => c.AllSchedulesComponent) },
              { path: 'funnel',            loadComponent: () => import('./reports-server/reports/funnel-report/schedule/funnel-report-schedule.component').then(c => c.FunnelReportScheduleComponent) },
              { path: 'transactions',      loadComponent: () => import('./reports-server/reports/transaction-report/schedule/transaction-schedule.component').then(c => c.TransactionScheduleComponent) },
              { path: 'payment-transactions', loadComponent: () => import('./reports-server/reports/payment-transaction-report/schedule/payment-transaction-schedule.component').then(c => c.PaymentTransactionScheduleComponent) },
              { path: 'summary',      loadComponent: () => import('./reports-server/reports/summary-report/schedule/summary-report-schedule.component').then(c => c.SummaryReportScheduleComponent) },
              { path: 'order-transaction', loadComponent: () => import('./reports-server/reports/order-transaction-report/schedule/order-transaction-schedule.component').then(c => c.OrderTransactionScheduleComponent) },
              { path: 'recon-transaction', loadComponent: () => import('./reports-server/reports/recon-transaction/schedule/recon-transaction-schedule.component').then(c => c.ReconTransactionScheduleComponent) },
              { path: 'enbd-eod',          loadComponent: () => import('./reports-server/reports/enbd-eod/schedule/enbd-eod-schedule.component').then(c => c.EnbdEodScheduleComponent) },
              { path: 'recon-txn-compare', loadComponent: () => import('./reports-server/reports/recon-txn-compare/schedule/recon-txn-compare-schedule.component').then(c => c.ReconTxnCompareScheduleComponent) },
              { path: '', redirectTo: 'funnel', pathMatch: 'full' }
            ]
          },
          {
            path: 'mis-reports',
            canActivate: [adminPermissionGuard],
            data: { permission: { parentLabel: 'Reports Server', childLabel: 'MIS Reports' } },
            loadComponent: () => import('./reports-server/mis-reports/mis-reports.component').then(c => c.MisReportsComponent)
          },
          {
            path: 'config',
            canActivate: [adminPermissionGuard],
            data: { permission: { parentLabel: 'Reports Server', childLabel: 'Report Config' } },
            loadComponent: () => import('./reports-server/report-config/report-config.component').then(c => c.ReportConfigComponent)
          },
          { path: '', redirectTo: 'view', pathMatch: 'full' }
        ]
      },
    ]
  },

  // Wildcard
  {
    path: '**',
    redirectTo: '/dashboard'
  }
];
