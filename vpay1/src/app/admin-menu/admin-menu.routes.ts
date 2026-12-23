import { Routes } from '@angular/router';

/** /admin-menu - the parent route in app.routes.ts checks MENU_PERMISSIONS.adminMenu. */
export const ADMIN_MENU_ROUTES: Routes = [
  {
    path: '',
    title: 'Admin menu - PayFlow',
    loadComponent: () => import('./admin-menu.component').then((c) => c.AdminMenuComponent),
  },
];
