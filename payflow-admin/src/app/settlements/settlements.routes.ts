import { Routes } from '@angular/router';

/**
 * /settlements/... The parent route in app.routes.ts checks Payments / Settlements (staff view,
 * super admin write).
 */
export const SETTLEMENTS_ROUTES: Routes = [
  {
    path: '',
    title: 'Settlements - PayFlow',
    loadComponent: () => import('./settlements.component').then((c) => c.SettlementsComponent),
  },
  {
    path: ':settlementId',
    title: 'Settlement details - PayFlow',
    loadComponent: () =>
      import('./components/settlement-page/settlement-page.component').then(
        (c) => c.SettlementPageComponent,
      ),
  },
];
