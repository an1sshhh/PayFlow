import { Routes } from '@angular/router';

/** /merchant-roles - the parent route in app.routes.ts checks MENU_PERMISSIONS.merchantRoles. */
export const MERCHANT_ROLES_ROUTES: Routes = [
  {
    path: '',
    title: 'Merchant roles - PayFlow',
    loadComponent: () => import('./merchant-roles.component').then((c) => c.MerchantRolesComponent),
  },
];
