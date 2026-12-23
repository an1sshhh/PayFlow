import { Routes } from '@angular/router';

/** /role-management - the parent route in app.routes.ts checks MENU_PERMISSIONS.roleManagement. */
export const ROLE_MANAGEMENT_ROUTES: Routes = [
  {
    path: '',
    title: 'Role management - PayFlow',
    loadComponent: () => import('./role-management.component').then((c) => c.RoleManagementComponent),
  },
];
