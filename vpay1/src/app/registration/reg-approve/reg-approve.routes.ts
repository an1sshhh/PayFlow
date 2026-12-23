import { Routes } from '@angular/router';

/** /registration/approve - the parent route in app.routes.ts checks MENU_PERMISSIONS.registrationApprove. */
export const REG_APPROVE_ROUTES: Routes = [
  {
    path: '',
    title: 'Approve registrations - PayFlow',
    loadComponent: () => import('./reg-approve.component').then((c) => c.RegApproveComponent),
  },
];
