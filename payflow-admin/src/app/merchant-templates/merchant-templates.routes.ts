import { Routes } from '@angular/router';

/** /merchant-templates - the parent route in app.routes.ts checks MENU_PERMISSIONS.merchantTemplates. */
export const MERCHANT_TEMPLATES_ROUTES: Routes = [
  {
    path: '',
    title: 'Merchant SL templates - PayFlow',
    loadComponent: () => import('./merchant-templates.component').then((c) => c.MerchantTemplatesComponent),
  },
];
