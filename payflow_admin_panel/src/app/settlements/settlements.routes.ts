import { Routes } from '@angular/router';

/**
 * /settlements/... - owned by FE-3. The parent route in app.routes.ts checks
 * Reconciliation / Settlements (admin only).
 */
export const SETTLEMENTS_ROUTES: Routes = [
  {
    path: '',
    title: 'Settlements - PayFlow',
    loadComponent: () => import('./settlements.component').then((c) => c.SettlementsComponent),
  },
  {
    path: ':settlementId',
    title: 'Settlement - PayFlow',
    loadComponent: () =>
      import('./settlement-view/settlement-view.component').then((c) => c.SettlementViewComponent),
  },
];
