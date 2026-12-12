import { Routes } from '@angular/router';

/**
 * /reconciliation/... - owned by FE-3. The parent route in app.routes.ts checks
 * Reconciliation / Reports (admin only).
 */
export const RECONCILIATION_ROUTES: Routes = [
  {
    path: '',
    title: 'Reconciliation - PayFlow',
    loadComponent: () =>
      import('./reconciliation.component').then((c) => c.ReconciliationComponent),
  },
  {
    path: 'reports/:reportId',
    title: 'Reconciliation report - PayFlow',
    loadComponent: () =>
      import('./reconciliation-report/reconciliation-report.component').then(
        (c) => c.ReconciliationReportComponent,
      ),
  },
];
