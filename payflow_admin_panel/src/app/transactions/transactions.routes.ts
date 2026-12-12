import { Routes } from '@angular/router';

import { PAGE_PERMISSIONS } from '../app.permissions';
import { adminPermissionGuard } from '../shared/guards/admin-permission.guard';

/**
 * /transactions/... - owned by FE-1. The parent route in app.routes.ts already checks
 * Payments / Transactions; `new` additionally needs Payments / Test Payment.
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
      import('./new-test-payment/new-test-payment.component').then(
        (c) => c.NewTestPaymentComponent,
      ),
  },
  {
    path: ':paymentId',
    title: 'Payment - PayFlow',
    loadComponent: () =>
      import('./transaction-view/transaction-view.component').then(
        (c) => c.TransactionViewComponent,
      ),
  },
];
