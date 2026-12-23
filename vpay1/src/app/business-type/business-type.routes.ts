import { Routes } from '@angular/router';

/** /business-type - the parent route in app.routes.ts checks MENU_PERMISSIONS.businessType. */
export const BUSINESS_TYPE_ROUTES: Routes = [
  {
    path: '',
    title: 'Business type - PayFlow',
    loadComponent: () => import('./business-type.component').then((c) => c.BusinessTypeComponent),
  },
];
