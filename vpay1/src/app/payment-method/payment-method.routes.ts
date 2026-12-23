import { Routes } from '@angular/router';

/**
 * /payment-method - the parent route in app.routes.ts checks MENU_PERMISSIONS.paymentMethods.
 * One page; the six payment-method types are tabs (no sub-routes in the reference panel).
 */
export const PAYMENT_METHOD_ROUTES: Routes = [
  {
    path: '',
    title: 'Payment methods - PayFlow',
    loadComponent: () => import('./payment-method.component').then((c) => c.PaymentMethodComponent),
  },
];
