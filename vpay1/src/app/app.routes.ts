import { Routes } from '@angular/router';

import { MENU_PERMISSIONS } from './app.permissions';
import { adminPermissionGuard } from './shared/guards/admin-permission.guard';
import { AuthGuard } from './shared/guards/auth.guard';

/**
 * Every page of the panel. Page routes use `canActivate: [AuthGuard, adminPermissionGuard]`
 * and `data.permission = MENU_PERMISSIONS.<key>` (the sidebar labels, see app.permissions.ts and
 * layouts/sidebar/side-access.config.ts); the title is '<menu display label> - PayFlow'
 * (menuDisplayLabel: sentence case).
 * Old URLs redirect to the current ones.
 */
export const routes: Routes = [
  // ── Public: sign in ─────────────────────────────────────────────────────
  {
    path: 'auth',
    loadChildren: () => import('./modules/auth/auth.routes').then((m) => m.AUTH_ROUTES),
  },

  // ── Public: payment callback ─────────────────────────────────────────────
  {
    path: 'callback/confirmation/:id',
    title: 'Payment confirmation - PayFlow',
    loadComponent: () =>
      import('./confirmation/confirmation.component').then((c) => c.ConfirmationComponent),
  },

  // ── Protected: every page inside the application frame ──────────────────
  {
    path: '',
    canActivate: [AuthGuard],
    loadComponent: () => import('./shared/layout/layout.component').then((c) => c.LayoutComponent),
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },

      // Dashboard (open to every signed-in user, like the reference panel)
      {
        path: 'dashboard',
        canActivate: [AuthGuard, adminPermissionGuard],
        title: 'Payin dashboard - PayFlow',
        loadComponent: () =>
          import('./modules/dashboard/dashboard.component').then((c) => c.DashboardComponent),
      },

      // Merchant Management
      {
        path: 'merchant',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchants },
        title: 'Merchant list - PayFlow',
        loadComponent: () => import('./merchant/merchant.component').then((c) => c.MerchantComponent),
      },
      {
        path: 'merchant-route',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchants },
        title: 'Merchant list - PayFlow',
        loadChildren: () => import('./merchant/merchant-routes').then((m) => m.MERCHANT_ROUTES),
      },

      // Payments
      {
        path: 'transactions',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.transactions },
        title: 'Transactions - PayFlow',
        loadChildren: () =>
          import('./transactions/transactions.routes').then((m) => m.TRANSACTIONS_ROUTES),
      },
      {
        path: 'refunds',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.refunds },
        title: 'Refunds - PayFlow',
        loadComponent: () => import('./refunds/refunds.component').then((c) => c.RefundsComponent),
      },
      {
        path: 'settlements',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.settlements },
        title: 'Settlements - PayFlow',
        loadChildren: () =>
          import('./settlements/settlements.routes').then((m) => m.SETTLEMENTS_ROUTES),
      },
      {
        path: 'reconcillation',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.reconciliation },
        title: 'Reconciliation - PayFlow',
        loadChildren: () =>
          import('./reconciliation/reconciliation.routes').then((m) => m.RECONCILIATION_ROUTES),
      },
      { path: 'reconciliation', redirectTo: 'reconcillation', pathMatch: 'full' },
      {
        path: 'reconciliation/reports/:reportId',
        redirectTo: 'reconcillation/reports/:reportId',
      },
      {
        path: 'ledger',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.ledger },
        title: 'Ledger - PayFlow',
        loadComponent: () => import('./ledger/ledger.component').then((c) => c.LedgerComponent),
      },

      // Reports
      {
        path: 'reports/settlements',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.reportSettlements },
        title: 'Settlements report - PayFlow',
        loadComponent: () =>
          import('./reports/settlements/report-settlements.component').then(
            (c) => c.ReportSettlementsComponent,
          ),
      },
      {
        path: 'reports/profit-and-loss',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.profitAndLoss },
        title: 'Profit and loss report - PayFlow',
        loadComponent: () =>
          import('./reports/profit-and-loss/profit-and-loss.component').then(
            (c) => c.ProfitAndLossComponent,
          ),
      },

      // Configurations
      {
        path: 'acquirer-config',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.acquirerConfig },
        title: 'Acquirer configuration - PayFlow',
        loadChildren: () =>
          import('./acquirer-config/acquirer-config.routes').then((m) => m.ACQUIRER_CONFIG_ROUTES),
      },
      { path: 'gateway-config', redirectTo: 'acquirer-config', pathMatch: 'full' },
      // Reference panel alias for the acquirer list.
      { path: 'acquirer-route', redirectTo: 'acquirer-config', pathMatch: 'full' },
      {
        path: 'routing-rules',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.routingRules },
        title: 'Routing rules - PayFlow',
        loadComponent: () =>
          import('./routing-rules/routing-rules.component').then((c) => c.RoutingRulesComponent),
      },
      {
        path: 'routing-simulator',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.routingSimulator },
        title: 'Routing simulator - PayFlow',
        loadComponent: () =>
          import('./routing-simulator/routing-simulator.component').then(
            (c) => c.RoutingSimulatorComponent,
          ),
      },
      {
        path: 'webhooks',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.webhooks },
        title: 'Webhook configuration - PayFlow',
        loadChildren: () => import('./webhooks/webhooks.routes').then((m) => m.WEBHOOKS_ROUTES),
      },
      {
        path: 'settings',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchantConfig },
        title: 'Merchant configuration - PayFlow',
        loadComponent: () =>
          import('./settings/settings.component').then((c) => c.SettingsComponent),
      },

      // Masters
      {
        path: 'user-management',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.users },
        title: 'User management - PayFlow',
        loadComponent: () =>
          import('./user-management/user-management.component').then(
            (c) => c.UserManagementComponent,
          ),
      },
      {
        path: 'merchant-user-management',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchantUsers },
        title: 'Merchant user management - PayFlow',
        loadComponent: () =>
          import('./merchant-user-management/merchant-user-management.component').then(
            (c) => c.MerchantUserManagementComponent,
          ),
      },
      {
        path: 'activity-list',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.activityLog },
        title: 'Activity logs - PayFlow',
        loadComponent: () =>
          import('./activity-list/activity-list.component').then((c) => c.ActivityListComponent),
      },
      { path: 'activity-log', redirectTo: 'activity-list', pathMatch: 'full' },

      // ── Pages ported from the reference panel (menu order) ──────────────
      {
        path: 'registration/newreq',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.registrationNewRequests },
        title: 'New registration requests - PayFlow',
        loadChildren: () =>
          import('./registration/reg-newreq/reg-newreq.routes').then((m) => m.REG_NEWREQ_ROUTES),
      },
      {
        path: 'registration/approve',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.registrationApprove },
        title: 'Approve registrations - PayFlow',
        loadChildren: () =>
          import('./registration/reg-approve/reg-approve.routes').then((m) => m.REG_APPROVE_ROUTES),
      },
      {
        path: 'panel-config',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.panelConfig },
        title: 'Panel configuration - PayFlow',
        loadChildren: () =>
          import('./panel-config/panel-config.routes').then((m) => m.PANEL_CONFIG_ROUTES),
      },
      {
        path: 'scheduler-config',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.schedulerConfig },
        title: 'Scheduler configuration - PayFlow',
        loadChildren: () =>
          import('./scheduler-config/scheduler-config.routes').then((m) => m.SCHEDULER_CONFIG_ROUTES),
      },
      {
        path: 'kyc-configuration',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.kycConfig },
        title: 'KYC configuration - PayFlow',
        loadChildren: () =>
          import('./kyc-configuration/kyc-configuration.routes').then((m) => m.KYC_CONFIGURATION_ROUTES),
      },
      {
        path: 'smtp-config',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.smtpConfig },
        title: 'SMTP configuration - PayFlow',
        loadChildren: () =>
          import('./smtp-configuration/smtp-configuration.routes').then((m) => m.SMTP_CONFIGURATION_ROUTES),
      },
      {
        path: 'email_template',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.emailTemplate },
        title: 'Email template configuration - PayFlow',
        loadChildren: () =>
          import('./email-template/email-template.routes').then((m) => m.EMAIL_TEMPLATE_ROUTES),
      },
      {
        path: 'email-alert',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.emailAlert },
        title: 'Email alert configuration - PayFlow',
        loadChildren: () =>
          import('./email-alert/email-alert.routes').then((m) => m.EMAIL_ALERT_ROUTES),
      },
      {
        path: 'configurations/scheduler',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.configScheduler },
        title: 'Scheduler - PayFlow',
        loadChildren: () =>
          import('./scheduler/scheduler.routes').then((m) => m.SCHEDULER_ROUTES),
      },
      {
        path: 'status/codes',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.statusCodes },
        title: 'Status codes - PayFlow',
        loadChildren: () =>
          import('./status-codes/status-codes.routes').then((m) => m.STATUS_CODES_ROUTES),
      },
      {
        path: 'payment-method',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.paymentMethods },
        title: 'Payment methods - PayFlow',
        loadChildren: () =>
          import('./payment-method/payment-method.routes').then((m) => m.PAYMENT_METHOD_ROUTES),
      },
      {
        path: 'business-type',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.businessType },
        title: 'Business type - PayFlow',
        loadChildren: () =>
          import('./business-type/business-type.routes').then((m) => m.BUSINESS_TYPE_ROUTES),
      },
      {
        path: 'role-management',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.roleManagement },
        title: 'Role management - PayFlow',
        loadChildren: () =>
          import('./role-management/role-management.routes').then((m) => m.ROLE_MANAGEMENT_ROUTES),
      },
      {
        path: 'merchant-onboarding-flow',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchantOnboardingWorkflow },
        title: 'Merchant onboarding workflow - PayFlow',
        loadChildren: () =>
          import('./merchant-onboarding-workflow/merchant-onboarding-workflow.routes').then((m) => m.MERCHANT_ONBOARDING_WORKFLOW_ROUTES),
      },
      {
        path: 'bin-list',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.binList },
        title: 'BIN list - PayFlow',
        loadChildren: () =>
          import('./bin-list/bin-list.routes').then((m) => m.BIN_LIST_ROUTES),
      },
      {
        path: 'bin-config',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.binConfig },
        title: 'BIN configuration - PayFlow',
        loadChildren: () =>
          import('./bin-config/bin-config.routes').then((m) => m.BIN_CONFIG_ROUTES),
      },
      {
        path: 'routing-pages',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.routingPages },
        title: 'Routing pages - PayFlow',
        loadChildren: () =>
          import('./routing-pages/routing-pages.routes').then((m) => m.ROUTING_PAGES_ROUTES),
      },
      {
        path: 'merchant-templates',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchantTemplates },
        title: 'Merchant SL templates - PayFlow',
        loadChildren: () =>
          import('./merchant-templates/merchant-templates.routes').then((m) => m.MERCHANT_TEMPLATES_ROUTES),
      },
      {
        path: 'txn-user-agent-logs',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.userAgentLogs },
        title: 'User-agent logs - PayFlow',
        loadChildren: () =>
          import('./txn-user-agent-logs/txn-user-agent-logs.routes').then((m) => m.TXN_USER_AGENT_LOGS_ROUTES),
      },
      {
        path: 'acquirer-status-responses',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.acquirerStatusResponses },
        title: 'Acquirer status responses - PayFlow',
        loadChildren: () =>
          import('./acquirer-status-responses/acquirer-status-responses.routes').then((m) => m.ACQUIRER_STATUS_RESPONSES_ROUTES),
      },
      {
        path: 'admin-menu',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.adminMenu },
        title: 'Admin menu - PayFlow',
        loadChildren: () =>
          import('./admin-menu/admin-menu.routes').then((m) => m.ADMIN_MENU_ROUTES),
      },
      {
        path: 'merchant-route-registry',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchantRoutes },
        title: 'Merchant routes - PayFlow',
        loadChildren: () =>
          import('./merchant-route-registry/merchant-route-registry.routes').then((m) => m.MERCHANT_ROUTE_REGISTRY_ROUTES),
      },
      {
        path: 'merchant-roles',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.merchantRoles },
        title: 'Merchant roles - PayFlow',
        loadChildren: () =>
          import('./merchant-roles/merchant-roles.routes').then((m) => m.MERCHANT_ROLES_ROUTES),
      },
      {
        path: 'card-schema-registry',
        canActivate: [AuthGuard, adminPermissionGuard],
        data: { permission: MENU_PERMISSIONS.cardSchemaRegistry },
        title: 'Card schema registry - PayFlow',
        loadChildren: () =>
          import('./card-schema-registry/card-schema-registry.routes').then((m) => m.CARD_SCHEMA_REGISTRY_ROUTES),
      },

      // Profile (every signed-in user)
      {
        path: 'profile',
        canActivate: [AuthGuard, adminPermissionGuard],
        title: 'Profile settings - PayFlow',
        loadComponent: () =>
          import('./profile/profile-page.component').then((c) => c.ProfilePageComponent),
      },
    ],
  },

  { path: '**', redirectTo: 'dashboard' },
];
