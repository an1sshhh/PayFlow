import { Routes } from '@angular/router';

import { PAGE_PERMISSIONS } from './app.permissions';
import { adminPermissionGuard } from './shared/guards/admin-permission.guard';
import { AuthGuard } from './shared/guards/auth.guard';

export const routes: Routes = [
  // ── Public: sign in, merchant registration ───────────────────────────────
  {
    path: 'auth',
    loadChildren: () => import('./modules/auth/auth.routes').then((m) => m.AUTH_ROUTES),
  },

  // ── Protected: every page inside the application frame ──────────────────
  {
    path: '',
    canActivate: [AuthGuard],
    loadComponent: () => import('./shared/layout/layout.component').then((c) => c.LayoutComponent),
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },

      // Dashboard
      { path: 'dashboard',         canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.dashboard },        title: 'Dashboard - PayFlow',             loadComponent: () => import('./modules/dashboard/dashboard.component').then((c) => c.DashboardComponent) },

      // Payments
      { path: 'transactions',      canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.transactions },     loadChildren: () => import('./transactions/transactions.routes').then((m) => m.TRANSACTIONS_ROUTES) },
      { path: 'refunds',           canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.refunds },          title: 'Refunds - PayFlow',               loadComponent: () => import('./refunds/refunds.component').then((c) => c.RefundsComponent) },
      { path: 'settlements',       canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.settlements },      loadChildren: () => import('./settlements/settlements.routes').then((m) => m.SETTLEMENTS_ROUTES) },
      { path: 'reconciliation',    canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.reconciliation },   loadChildren: () => import('./reconciliation/reconciliation.routes').then((m) => m.RECONCILIATION_ROUTES) },
      { path: 'ledger',            canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.ledger },           title: 'Ledger - PayFlow',                loadComponent: () => import('./ledger/ledger.component').then((c) => c.LedgerComponent) },

      // Routing
      { path: 'gateway-config',    canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.gatewayConfig },    title: 'Gateway Configuration - PayFlow', loadComponent: () => import('./gateway-config/gateway-config.component').then((c) => c.GatewayConfigComponent) },
      { path: 'routing-rules',     canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.routingRules },     title: 'Routing Rules - PayFlow',         loadComponent: () => import('./routing-rules/routing-rules.component').then((c) => c.RoutingRulesComponent) },
      { path: 'routing-simulator', canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.routingSimulator }, title: 'Routing Simulator - PayFlow',     loadComponent: () => import('./routing-simulator/routing-simulator.component').then((c) => c.RoutingSimulatorComponent) },

      // Developers
      { path: 'api-keys',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.apiKeys },          title: 'API Keys - PayFlow',              loadComponent: () => import('./api-keys/api-keys.component').then((c) => c.ApiKeysComponent) },
      { path: 'webhooks',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.webhooks },         loadChildren: () => import('./webhooks/webhooks.routes').then((m) => m.WEBHOOKS_ROUTES) },

      // Administration
      { path: 'merchant',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.merchants },        title: 'Merchants - PayFlow',             loadComponent: () => import('./merchant/merchant.component').then((c) => c.MerchantComponent) },
      { path: 'user-management',   canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.users },            title: 'User Management - PayFlow',       loadComponent: () => import('./user-management/user-management.component').then((c) => c.UserManagementComponent) },
      { path: 'activity-log',      canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.activityLog },      title: 'Activity Log - PayFlow',          loadComponent: () => import('./activity-list/activity-list.component').then((c) => c.ActivityListComponent) },
      { path: 'settings',          canActivate: [AuthGuard, adminPermissionGuard], data: { permission: PAGE_PERMISSIONS.settings },         title: 'Settings - PayFlow',              loadComponent: () => import('./settings/settings.component').then((c) => c.SettingsComponent) },
    ],
  },

  { path: '**', redirectTo: '' },
];
