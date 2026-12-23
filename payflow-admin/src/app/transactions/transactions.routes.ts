import { Routes } from '@angular/router';

import { PAGE_PERMISSIONS } from '../app.permissions';
import { adminPermissionGuard } from '../shared/guards/admin-permission.guard';

/**
 * /transactions/... - the parent route in app.routes.ts already checks
 * MENU_PERMISSIONS.transactions; `new` additionally needs the API entry Payments / Test Payment.
 */
export const TRANSACTIONS_ROUTES: Routes = [
  {
    path: '',
    title: 'Transactions - PayFlow',
    loadComponent: () => import('./transactions.component').then((c) => c.TransactionsComponent),
  },
  {
    path: 'new',
    canActivate: [adminPermissionGuard],
    data: { permission: PAGE_PERMISSIONS.testPayment },
    title: 'New test payment - PayFlow',
    loadComponent: () =>
      import('./components/new-test-payment/new-test-payment.component').then(
        (c) => c.NewTestPaymentComponent,
      ),
  },
  {
    path: 'pageview/:paymentId',
    title: 'View transaction - PayFlow',
    loadComponent: () =>
      import('./components/transaction-view-page/transaction-view-page.component').then(
        (c) => c.TransactionViewPageComponent,
      ),
  },
  // Old detail URL (/transactions/:id) -> /transactions/pageview/:id.
  { path: ':paymentId', redirectTo: 'pageview/:paymentId' },
];
