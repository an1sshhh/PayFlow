import { Routes } from '@angular/router';

/**
 * /reconcillation/... (the reference panel's spelling; app.routes.ts redirects /reconciliation
 * here). The parent route checks Payments / Reconcillation (staff view, super admin write).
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
      import('./components/reconciliation-report/reconciliation-report.component').then(
        (c) => c.ReconciliationReportComponent,
      ),
  },
];
