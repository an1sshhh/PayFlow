import { Routes } from '@angular/router';

/** /status/codes - the parent route in app.routes.ts checks MENU_PERMISSIONS.statusCodes. */
export const STATUS_CODES_ROUTES: Routes = [
  {
    path: '',
    title: 'Status codes - PayFlow',
    loadComponent: () => import('./status-codes.component').then((c) => c.StatusCodesComponent),
  },
];
